# Control-plane decisions (M2 paired decision CLI)

This file records the operator-facing choices made for the M2 decision CLI in
`packages/control-plane/src/decisions.ts`. It does not replace ADR 0026 or the
wire contract in `docs/PROTOCOL.md`; where they disagree, they win.

## Command surface

`pi-mesh-control-plane decisions <spawn|pending|answer|policy|overseer>`

Every subcommand requires an explicit `--agent <paired-id>`. The id is an exact
key into `ControlStore`; there is no default, no first-agent fallback and no
name matching. The paired credential is read from the store and used only by
`callAgent`; it is never accepted on argv, placed in output, or printed in an
error.

- `spawn` calls `process.spawn` with `interactive: true`. There is no way to
  make this command spawn an unattended job. `--model-provider` and
  `--model-id` are accepted as a pair and sent as the protocol's `model`
  object; no other spawn fields are exposed.
- `pending` calls `session.decisions` with `{}` or `{ job_id }` and prints the
  pending decisions and receipts exactly as returned, with the agent id beside
  them so the source node is visible. Each pending view includes the
  server-computed `authority` (`owner` or `delegate`) and `answerable`.
- `answer` calls `session.decision.respond` with the supplied `--handle`, the
  typed `--answer` JSON and optional `--job`. The answer is typed: `choice`
  needs a string, `text` a string of at most 4096 UTF-8 bytes, `confirm` a
  boolean, and `cancel` no value. No other fields are sent. This is the owner's
  answer path; a view with `authority: "owner"` is answered here, not through
  `overseer --delegate`.
- `policy` is the owner-only `session.decisions.configure` command. Its input
  is read as one JSON object from stdin, validated against the protocol's
  action/field list, and sent as-is. It supports `set_standing`,
  `clear_standing`, `set_override`, `clear_override`, `classify`
  (`{ action: "classify", handle, job_id?, action_id }`) and `list`. It is
  deliberately a separate operator command, never reachable from `overseer` or
  a model-facing tool.
- `overseer` is the Observer/delegate client. Without `--delegate` it only
  calls `session.decisions`; it never calls `session.decision.respond`, and a
  supplied `--handle`/`--answer` without `--delegate` is a usage error. With
  `--delegate --handle <handle> --job <job> --answer <json>`, it first lists
  that job's pending decisions, requires an exact matching handle whose
  server-provided `authority` is `delegate` and `answerable` is `true`, checks
  the typed answer against the advertised method/options, and then sends
  exactly one `session.decision.respond` call. A view with `authority: "owner"`
  or no stated authority is escalated before any write, even if `answerable`
  says `true`; the owner answers it through the `answer` command.
  No retry, loop, default answer, or force/auto-approval flag exists. Items
  that are not answerable, missing, outside scope or denied by the agent are
  reported as `escalated` with exit code 3 and no second write. A receipt with
  `outcome: "write_uncertain"` is reported as `unknown_write` with exit code 4
  and is never replayed. Grant management is not exposed to the delegate path.
- Exit codes: `0` success/observation, `1` target/agent refusal or transport
  failure, `2` invalid CLI input (`--agent`/JSON/flags), `3` delegation
  escalation, `4` unknown write.

## Transport boundary

The CLI refuses to send a request unless the paired target is confidential:

- an explicit `--tls` makes `callAgent` use `https://` (the actual TLS
  connection, with normal certificate verification); or
- without `--tls`, the stored host must be a literal loopback IP: `::1`,
  `127.0.0.0/8`, or the IPv4-mapped `::ffff:127.0.0.0/8` form. Hostnames such
  as `localhost`, LAN addresses and anything else are refused before any
  request is made.

Every decisions request sets fetch's `redirect` to `"error"`, so a redirect is
a transport failure rather than a path to another host. No new listener,
pairing flow, or authentication mechanism is added; the CLI uses the existing
paired credential, `callAgent`, and A2A wire shapes.

## Output and untrusted text

Commands print JSON to stdout. Errors print a JSON object on stderr with an
error kind and, for agent refusals, the numeric code and message. Question
titles, messages, options and placeholders are untrusted extension text and
are passed through as data, never interpreted as policy or used to choose an
answer.

## Operator example

Owner and delegate are paired control ids; the owner configures a standing
policy scoped to the real project cwd and the agent's actual node id, starts an
interactive job, and classifies the exact pending handle:

```sh
# 1. Owner sets a bounded standing grant for a delegate.
printf '%s' '{
  "action": "set_standing",
  "grant": {
    "delegate_id": "<delegate-control-id>",
    "projects": ["/work/project-a"],
    "nodes": ["<agent-peer-id>"],
    "action_id": "confirm-harmless-action",
    "decisions": ["confirm"],
    "allowed_answers": { "confirm": [true] },
    "expires_at": "2030-01-01T00:00:00.000Z"
  }
}' | pi-mesh-control-plane decisions policy --agent <agent-id>

# 2. Owner starts an interactive job and lists its pending question.
pi-mesh-control-plane decisions spawn --agent <agent-id> \
  --project project-a --prompt "Ask before acting"
pi-mesh-control-plane decisions pending --agent <agent-id> --job <job-id>

# 3. Owner attests the exact handle's action (immutable, live handle only).
printf '%s' '{
  "action": "classify",
  "handle": "<handle>",
  "job_id": "<job-id>",
  "action_id": "confirm-harmless-action"
}' | pi-mesh-control-plane decisions policy --agent <agent-id>

# 4. Delegate answers the now answerable view; exactly one write, exit 0.
pi-mesh-control-plane decisions overseer --agent <agent-id> --delegate \
  --job <job-id> --handle <handle> --answer '{"kind":"confirm","value":true}'

# 5. An owner view is escalated by --delegate (exit 3, no write);
#    the owner answers through the direct command instead.
pi-mesh-control-plane decisions answer --agent <agent-id> \
  --handle <handle> --job <job-id> --answer '{"kind":"confirm","value":true}'
```
