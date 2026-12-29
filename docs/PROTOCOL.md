# Protocol

pi-mesh uses the [A2A protocol](https://a2a-protocol.org) as its wire
format. This document specifies only the pi-mesh extensions and
conventions.

The targeted A2A revision is **1.0**, pinned to a commit rather than to the
specification site's moving `/latest` page: `a2aproject/A2A` tag `v1.0.1`,
commit `3303592588e388e62e0f69f701af531d2f4e3991`. The normative file is
vendored verbatim at `packages/protocol/spec/a2a.proto` with its provenance
recorded alongside, and the conformance test derives expected field names from
that file rather than from our own declarations. A change of revision is a
protocol change.

## mDNS service types

| Service | Advertised by | TXT keys |
|---|---|---|
| `_pi-mesh-control._tcp` | Control plane | `id`, `name`, `version`, `api_version`, `port` |
| `_pi-mesh._tcp` | Agent (only when swarm key present) | `id`, `name`, `version`, `agent_version`, `port`, `caps` |

`caps` is a comma-separated list of skill names the agent serves, and it MUST
list exactly the remotely reachable skills the listener actually answers. Local-only
skills (`session.presence`, `intercom.claim`, and `intercom.ack`) are deliberately omitted from
`caps` and the agent card: they are answered only on the local loopback
connection by the local swarm identity. Advertising a skill that would be refused
is worse than omitting it.

There is no `fp` key. M0 advertised a constant `"unpaired"`, which looks like
data and verifies nothing; the key returns when it has verification semantics
(ADR 0006).

`caps` is **chunked** when it is long: one mDNS TXT string is limited to 255
bytes (its length prefix is a single byte), so a list that does not fit arrives as
`caps`, `caps1`, `caps2`, … concatenated in numeric order. The chunks carry
their own commas, so the concatenation is the original value byte for byte. A
reader that knows only `caps` sees a prefix rather than nothing, and a writer MUST
NOT emit a TXT value longer than 255 bytes - macOS's mDNSResponder drops the whole
response when it does, and the machine appears to answer nobody while its agent
logs a completed announce (docs/GOTCHAS.md).

mDNS TXT attributes are unordered `key=value` strings with no separate value
concept, so an entry whose value is empty reaches the wire as a bare `key=` and
parsers disagree about the result. A key whose value would be empty MUST be
omitted instead; a reader treats a missing key as an empty value.

## Agent card

Every agent serves `GET /.well-known/agent-card.json` on its listening
port. The card declares only the skills that listener serves.

Each skill also declares its **exposure**:

| Skill | Exposure | Input | Output |
|---|---|---|---|
| `mesh.peers` | peer | `{}` | `{ peers: PeerSummary[] }` |
| `session.list` | peer | `{}` | `{ sessions: SessionSummary[] }` |
| `session.read` | peer | `{ id, since? }` | `{ entries: Event[] }` |
| `session.stream` | peer | `{ id }` | SSE stream of `Event` |
| `mesh.watch` | peer | `{}` | SSE stream of inventory `WatchFrame` (never transcript entries) |
| `session.models` | peer (ungated; read) | `{ job_id? }` | `{ models: Model[] }` |
| `session.set_model` | **gated on the spawn policy** | `{ job_id, provider, model_id }` | Pi `set_model` model data; for a remote known job the session lease must be active, otherwise refused with `-32100` unless the caller is the job's verified paired-control origin with the current grant |
| `session.commands` | peer (ungated; read, job manager required) | `{ job_id }` | `{ commands: [{ name, description?, source }] }` from `get_commands` (absolute resource paths are dropped) |
| `session.status` | peer (ungated; read, job manager required) | `{ job_id }` | `{ model?, thinkingLevel?, tokens?, cost?, contextUsage? }` from `get_state` + `get_session_stats` |
| `process.list` | peer (ungated; job manager required) | `{}` | `{ jobs: [{ job_id, session_id (nullable), pid (nullable), project, cwd, state, started_at, exit? }] }`. Remote agent peers see only jobs whose `session_id` has an active `session.presence` lease; a paired control origin keeps visibility of jobs whose recorded `originKind` is `control` and stored `peerId` exactly equals its authenticated control id (ADR 0024). A matching label with peer origin kind is never promoted. `session.abort`/`process.stop` are not filtered |
| `session.steer` | **gated on the spawn policy** | `{ job_id (mesh id, not PID), message (≤4096 UTF-8 bytes) }` | Pi RPC response; refused with `-32102` when closed; for a remote known job whose Pi session lease is inactive/unregistered/expired, refused with `-32100` unless the caller is the job's verified paired-control origin with the current grant (active leases retain collaboration) |
| `session.queue` | **gated**, confidential, paired job owner only | `{ job_id }` | `{ busy: boolean, steering: string[], followUp: string[], revision: number }` |
| `session.enqueue` | **gated**, confidential, paired job owner only | `{ job_id, mode: "steer" \| "followUp", message }` | `{ disposition: "queued" \| "started" \| "handled" }` |
| `session.resume` | **gated on the spawn policy** | `{ session_id, acknowledge_concurrent_writers: true, interactive? }` | `{ job_id, pid, session_id }`; refused with `-32102` when closed. `interactive: true` additionally requires a paired control, confidential transport and explicit workspace (ADR 0029) |
| `session.abort` | peer (ungated) | `{ job_id (mesh id, not PID) }` | Pi RPC response |
| `workspace.list` | **gated**, paired control, confidential transport, explicit workspace | `{}` or `{ path }` | `{ directories: [{ name, path }] }` (configured roots or immediate child directories) |
| `workspace.create` | **gated**, paired control, confidential transport, explicit workspace | `{ parent, name }` | `{ directory: { name, path } }`; creates one new directory, never starts Pi |
| `process.spawn` | **gated on the spawn policy** | `{ project, cwd?, prompt?, model?, interactive? }` | `{ job_id, pid, session_id }`; `interactive: true` is the explicit M2 opt-in for pending Pi dialogs, accepted only for a paired control origin (`-32100` for a swarm peer origin); omitted/false keeps immediate cancellation. Only the confidential interactive workspace start below may omit `prompt` |
| `process.stop` | peer (ungated) | `{ job_id (mesh id, not PID) }` | `{ job_id, state, pid }` |
| `mesh.handoff` | **gated on the spawn policy** | `HandoffPayload` | `{ task_id, session_id, job_id }` on acceptance; `{ task: Task }` when rejected; refused with `-32102` when closed |
| `run.list` | peer (ungated; read, recognised run layout required) | `{}` | `{ runs: [RunEntry], coverage, evaluated_at }` |
| `run.findings` | peer (ungated; read, recognised run layout required) | `{}` | `{ findings: [Finding], config, coverage, evaluated_at }` |
| `run.stop` | **gated on the spawn policy** (recognised run layout required) | `{ run_id }` | `{ run_id, request_id: string\|null, requested: boolean, observed_state: RunState }`; terminal run answers `requested:false, request_id:null` and writes nothing; refused with `-32102` when closed, `-32108` for an unknown run, `-32109` for `RUN_CONTROL_UNAVAILABLE`, `-32004` when no recognised layout exists at all |
| `run.steer` | **gated on the spawn policy** (recognised run layout required) | `{ run_id, message (non-blank, ≤128 KiB UTF-8) }` | `{ run_id, request_id: string\|null, requested: boolean, observed_state: RunState }`; `request_id` is the committed filename without `.json` (no filesystem path is exposed); a terminal run is `-32109` naming the observed state; refused with `-32102` when closed, `-32004` when no recognised layout exists at all |
| `intercom.list` | peer (ungated; read, live local broker required) | `{}` | `{ sessions: [{ id, name?, cwd, model, pid, started_at, last_activity }] }` - which Pi sessions are **live right now** on this machine, not which transcript files exist; refused with `-32004` (naming the broker) when absent. Remote (mesh) calls return only broker sessions whose exact broker `id` has an active `session.presence` lease: unregistered/legacy, withdrawn and expired sessions are hidden (ADR 0023 amendment). The broker's `endpointEpoch` is retained internally for send pinning and never returned. |
| `intercom.send` | **gated on the spawn policy** (live local broker required) | `{ to, message }` or exact `{ target_id, message }` | `{ delivery: delivered \| queued \| unknown \| failed \| accepted, code?, reason?, injected, note? }`; refused with `-32102` when closed, `-32004` when the broker is absent, `-32101` when a remote `to` does not resolve uniquely to an active-lease broker session (unknown/ambiguous/hidden indistinguishable, nothing delivered). The resolved broker id AND its broker `endpointEpoch` are both pinned from the current list (a listing without an epoch is refused); the listing and lease are rechecked before connecting, and the lease is rechecked synchronously after connect/register immediately before the send frame is written. The broker's exact target (both `targetId` and `targetEpoch`) refuses a rebound endpoint with `E_TARGET_REBOUND`. Refusals happen before submission: once the send frame is written the broker owns delivery, the agent cannot recall or cancel it, and broker-side queued delivery to a disconnected session can outlive a later withdraw/expiry. Malformed principal metadata on a filtered skill is `-32602`, never an unfiltered local call. |
| `session.presence` | **local-only** (actual loopback + authenticated local swarm identity; not advertised) | `{ action: "register" \| "renew" \| "withdraw", session_id, instance_id, broker?: "secondary", roam? }` | `{ active: boolean }`; refused with `-32100` outside the local boundary, `-32602` on malformed input |
| `intercom.claim` | **local-only** (actual loopback + authenticated local swarm identity; not advertised) | `{ notice_id, endpoint_id, instance_id, want_ack?: boolean }` | `{ session_id, text, sender: { kind: "peer" \| "control", id }, ack_token? }` once on admission; otherwise no data (ADRs 0037, 0043) |
| `intercom.ack` | **local-only** (actual loopback + authenticated local swarm identity; not advertised) | `{ notice_id, endpoint_id, instance_id, ack_token }` | `{ accepted: true }` once for a current claimed Roam admission; no work is submitted (ADR 0043) |
| `session.decisions` | **gated on the spawn policy** (job manager required; confidential transport required) | `{}` or `{ job_id? }` | `{ decisions: [PendingDecision], receipts: [DecisionReceipt] }`; owner (paired control origin) sees its own jobs; a paired control delegate named by an applicable owner grant may observe pending items with server-computed `authority` (`owner` or `delegate`) and `answerable`; receipts are visible to the owner and to a paired delegate whose applicable grant covers that receipt's owner, delegate, node, canonical cwd, job, handle and expiry; refused with `-32110` on a non-confidential transport |
| `session.decision.respond` | **gated on the spawn policy** (job manager required; confidential transport required) | `{ handle, answer, job_id? }` | `{ receipt: DecisionReceipt }`; `answer` is `{ kind: "choice", value }` for `select` (exact advertised option), `{ kind: "text", value }` for `input` (≤4096 UTF-8 bytes), `{ kind: "confirm", value: boolean }` for `confirm`, or `{ kind: "cancel" }`; refused with `-32110` non-confidential, `-32111` unknown/expired/retired/wrong-job, `-32112` already resolved (race/duplicate), `-32100` unauthorized owner/delegate, `-32602` wrong answer type/value |
| `session.decisions.configure` | **gated on the spawn policy** (job manager required; confidential transport required; owner paired control only) | `{ action: "set_standing", grant }` \| `{ action: "clear_standing", grant_id }` \| `{ action: "set_override", job_id, override }` \| `{ action: "clear_override", job_id }` \| `{ action: "classify", handle, job_id?, action_id }` \| `{ action: "list" }` | `{ standing: Grant[], overrides: [{ job_id, override }], classified?: { handle, job_id, action_id } }`; refused with `-32110` non-confidential, `-32100` for a swarm peer or non-owner, `-32103` for an unknown job, `-32111` for an unknown/mismatched classify handle, `-32602` malformed grant/override/classify |

A peer exposure means the skill is reachable by any swarm member, and never
means unauthenticated: every request carries a proof (below).

**Gated** means reachable only from a peer the machine has explicitly allowed
to execute, and refused with `-32102` otherwise; see ADR 0008. Start enables the
local grant with `--allow-execution` (or, for a service manager, the lower-
precedence `PI_MESH_ALLOW_SPAWN` fallback). Some details of the shapes above
are load-bearing:

- `session.resume` accepts a session UUID, never a path, and requires `acknowledge_concurrent_writers: true` (omitted/false: `-32602`) so direct mesh callers explicitly acknowledge the corruption risk before any spawn. The agent resolves exactly one saved file, validates it under its configured sessions root and validates the header cwd inside its workspace, then starts a managed RPC process with Pi's `--session <file>` option. It sends no prompt. A known running/starting job and concurrent resume request for that session are refused. The acknowledgement cannot detect a separately launched Pi TUI or prove it exited; see ADR 0019's required operator warning.
- `process.spawn` normally requires a non-blank `prompt` that starts the first
turn. The sole exception is the empty interactive start below. It takes **no `argv`**. The server constructs the command line; a remote
caller chooses a project, not a program. Peer-chosen argv could change the
session directory or which extensions load. Model selection is the bounded
exception: `process.spawn`'s optional `model: { provider, model_id }` and
`session.set_model` name an exact provider and model id from the agent's fresh
Pi catalog; the agent compares both fields for equality before placing any argv
or forwarding, so remote callers cannot use Pi's fuzzy matching.
- `session.commands` names a running job (required `job_id`: a `stopping` or
`exited` job is `-32107`, an unknown one `-32103`) and wraps Pi's `get_commands`.
It is an **advisory read** - the names are what that Pi process reports, not a
promise that a name will act. The dashboard offers them as completion and still
sends the box's text unchanged through `session.steer`. Built-in TUI commands
are absent from `get_commands` by Pi's design:

  | Entered as | Reaches Pi as | Supported |
  |---|---|---|
  | plain prose | a user turn | yes |
  | `/skill:<name>` (an enabled skill) | expanded by Pi before the turn | yes |
  | `/<template>` prompt template | expanded by Pi | yes |
  | an extension command | executed immediately, even while streaming | yes |
  | `/model`, `/settings`, `/compact`, `/hotkeys` and other TUI built-ins | nothing - Pi rejects them outside interactive mode | **no** |
- `session.status` is a read-only snapshot of a running job: Pi's reported `model`
and `thinkingLevel` from `get_state`, and `tokens`, `cost` and `contextUsage` from
`get_session_stats`. The agent computes none of it. `contextUsage` is omitted when
Pi has no model or window, and its `tokens`/`percent` are `null` right after
compaction; the dashboard shows that as unknown rather than as 0% or a full bar.
The status path never sends `set_model`.
- `process.spawn`'s `cwd` must resolve inside an authorized workspace. The
  ordinary agent defaults to home; named workspaces below require an explicit
  absolute `cwd`. The realpath check is an accident guard and project selector,
  not a sandbox: the spawned agent can leave that directory at will.
- The child inherits the parent's environment except for every `PI_MESH_*`
  variable. This keeps mesh secrets out of the child without pretending to
  provide process isolation; Pi is not a sandbox.
- `process.stop` takes a **mesh job id**, never a bare PID. The agent stops only
  jobs it started and still tracks, so a peer cannot signal arbitrary processes
  on the machine.
- `session.steer` sends pi a **prompt marked `streamingBehavior: "steer"`**, not
  pi's `steer` command. `steer` only queues onto a turn already in flight, so on a
  session that is alive but between turns it is acknowledged and then never read -
  the caller sees success and the session does not move. The prompt form queues as
  a steer while a turn runs and starts a turn when the session is idle, which is
  what steering a running job means.

A `session.steer` message must be non-blank and at most 4096 UTF-8 bytes.
The agent rejects an oversized direct skill call with `-32602` before sending it
to Pi.

`intercom.send` delivers through the local pi-intercom broker (ADR 0023), not
through the mesh's own jobs: `to` names a live session the broker reports,
and the result speaks the broker's delivery vocabulary - `delivered`, `queued`
or `unknown`, with the broker's reason code passed through unchanged.
`unknown` means the message may have arrived and must not be retried blindly.
`injected` is true only when the recipient's own receipt arrives within a
bounded wait; it is never inferred from `socket_delivered` or `queued`, and
the dashboard must not render "steered" for anything weaker. `cwd`, `name`
and `pid` in `intercom.list` are display data, never identity: the broker's
trust model is a same-UID file permission. The broker never accepts a command
from the mesh - nothing inbound over that socket is executed or relayed.

For exact chat ([ADR 0036](adr/0036-roam-m6-admission.md)), send `target_id`
without `to`. Older agents refuse the missing `to`, rather than treating the
ID as an alias. The target must be an exact live broker ID (≤256 UTF-8 bytes),
not a name or prefix; the message cap is 4096 UTF-8 bytes. The authenticated
call still passes the same gate, lease and endpoint pin checks. The local
broker must negotiate `exact-send-v1`, otherwise the agent refuses without
submitting. Exact mode uses the broker's pinned live target rather than its
name or disconnected mailbox path. For non-Roam exact chat, a lost broker
reply after submission or unexpected `queued` response is `unknown`, never
a reason to retry. Roam ignores broker replies entirely. Legacy `to` and its
mailbox behavior are unchanged. This selector alone does not
admit a Roam worker wake.

### Roam relay (isolated M6, ADR 0037)

- An owner-enabled Roam facet registers a secondary broker endpoint named
  `pi-mesh-roam:<uuid>` with a fresh UUID not derived from the session or
  broker epoch. It sends `session.presence` with `broker: "secondary"`, that
  endpoint as `session_id`, a separate random UUID `instance_id`, and
  `roam: { session_id, endpoint_epoch }` (the real Roam workspace UUID and
  exact live broker epoch, both UUIDs). `register`, `renew`, and `withdraw`
  bind the complete tuple; the `instance_id` stays off the broker and never
  appears in responses. A second generation cannot displace an active one.
  The `pi-mesh-roam:` endpoint ID namespace is reserved across brokers:
  the primary cannot register a lease for it or list or deliver to such an
  endpoint, even if a stale ID reappears there. A `to` value in this namespace
  cannot fall back to another endpoint's display name. Roam leases never
  confer primary job visibility or control.
- Authenticated `intercom.list` includes a Roam row only on a confidential
  connection and while the registered epoch matches the current broker list.
  Its `id` is the chat endpoint; its optional `roam_session_id` is the
  destination workspace to navigate to, not a credential. Never infer a Roam
  binding from a broker name or infer a web origin from the mesh response.
- On confidential, gated exact `intercom.send`, immediately before submitting
  to a matching Roam export, the agent stores the original principal (kind and
  ID), input, binding and monotonic deadline. It creates at most 128 volatile
  admissions, refusing capacity exhaustion; each expires within 30 seconds.
  The only broker content is `pi-mesh-roam-notice:<uuid>`. A notice is not a
  bearer grant. Roam sends neither text nor attribution back in its claim.
  Legacy aliases cannot reach Roam. After submission, only the authoritative
  ack below can change the sender's outcome from `unknown` to `accepted`.
- `intercom.claim` is on the existing authenticated A2A listener. An actual
  loopback connection with the agent's own swarm identity is required; paired,
  unsigned or other peer requests cannot claim. Validate notice UUID, exact
  `endpoint_id` and the independent registration `instance_id`. After a fresh
  broker read, match the same active export and epoch again, check the deadline
  and the **original** principal's current `intercom.send` gate, and consume
  without an intervening await. Withdraw, changed epoch or restart invalidates
  the admission. A malformed claim is `-32602`, a stale/mismatched/used notice
  is `-32101`, and a closed original grant is `-32102`. No refusal returns text.
- The admitted facet checks the exact workspace, consent and stop state before
  it obtains the `SessionControl` route; only there may stock Roam wake the
  same session. If the runner is already retiring the idle worker, wait for it
  to exit within the same bounded delivery attempt, without demanding a route
  or resubmitting. Explicit stop or export withdrawal still blocks the wake.
  Use only agent-returned text and labelled attribution. A claim
  or notice carries no create, delegation, read-history or control authority.

### Authoritative Roam acceptance (ADR 0043)

1. A successful claim with `want_ack: true` may additionally return
   `ack_token`, an independent random UUID, while the sender's receipt window
   is open. Omitted or false keeps the legacy claim result. Agents before
   ADR 0043 reject the new field; enable it only against a compatible agent.
   A successful late claim may still supply admitted input but returns no
   token. No token goes to the source, browser, model, or broker.
2. Only after awaited `SessionControl.send` succeeds for that exact, still
   exported session, the destination facet calls `intercom.ack` on the same
   configured ordinary agent over authenticated actual loopback. Send the bare
   notice UUID, exact prefixed endpoint ID, private instance UUID, and the
   token from that claim. Extra fields, malformed values or a non-boolean
   `want_ack` are `-32602`; callers outside the local boundary are `-32100`.
   Unknown, stale, used or mismatched proof is `-32101`, and a denied original
   execution grant is `-32102`. The capability is reserved once and checked
   against the current export generation and a fresh broker epoch. Ack does
   not place input or authorize additional operations.
3. The sender sees `{ delivery: "accepted", injected: false }` only on
   timely, valid proof. This means Roam accepted the input, **not** that a
   turn started or finished. After submission missing or late proof means
   `{ delivery: "unknown", injected: false, note }`; a lost sender reply is
   also unknown to the caller. Never resend, retry, or fall back on uncertainty.
   Broker responses (including `injected` receipts) cannot supply proof.

The agent waits at most 2,500 ms from notice submission, clipped to 4,500 ms
from the destination skill handler's start. A timely ack can arrive before the
sender starts waiting. The short receipt deadline does not cancel the original
30-second admission. Terminal and Pocket `intercom.send` semantics are unchanged.

Steering is gated with spawning because injected prompts cause tool
execution. Stopping is not gated: `session.abort` and `process.stop` are
allowed to any member, since reducing activity cannot be the more dangerous
operation.

### Owner queue (`session.queue`, `session.enqueue`, ADR 0028)

Both skills require a job manager (`-32004` without one), the usual execution
policy (`-32102` when denied), a confidential connection (TLS or actual
loopback, `-32110` otherwise), and the authenticated paired control that
created the job (exact `originKind` and `peerId`, `-32100` otherwise). An
active presence lease or a decision grant is insufficient. Neither skill
requires interactive dialogs. An unknown job is `-32103`, a stopping or exited
job `-32107`. Inputs are exact: a nonblank mesh `job_id` (at most 256 UTF-8
bytes), and for enqueue only, a case-sensitive `mode` and nonblank `message`
(at most 4096 UTF-8 bytes). Invalid or extra fields are `-32602`.

`session.queue` reads Pi's `get_state` on each call. `busy` is
`data.isStreaming`, the condition Pi checks to queue a prompt, not process
liveness. Text comes from the latest complete `queue_update` on that job's
own RPC pipe, preserving order and duplicates. Only this pair of arrays is
retained in memory until replacement, stop or exit (64 messages total, 64 KiB
UTF-8 JSON for the pair). The session id must match the one learned at startup
and `data.pendingMessageCount` must equal the combined length. Before the
first event only a confirmed zero means empty. Missing, malformed, oversized
or inconsistent evidence fails closed (`-32603`), never a truncated list.
No pending queue is published in inventory, transcript replay or live events.
Ordinary messages that Pi consumes still have normal transcript visibility.

`revision` (ADR 0032) starts at zero per job and increments once per Pi
`agent_settled` event, including aborted runs. It is an in-memory invalidation
hint, not a success or delivery receipt. When it changes, refresh durable
history once the job and queues are idle, even if both reads saw idle.
Older agents omit it; keep busy-to-idle recovery for those agents. Do not
compare revisions across jobs or expose them in `process.list`.

`session.enqueue` makes the same fresh check and refuses `-32113` without a
prompt if not busy. Otherwise it sends **one** Pi `prompt` with the original
text and `streamingBehavior` equal to `mode`: `steer` interrupts at Pi's next
steering opportunity, `followUp` waits for the current work to finish. Only
Pi's actual `data.disposition` is returned: `queued` is not proof of delivery,
`started` means a turn started instead (the busy check races settlement), and
`handled` means Pi handled the input separately, e.g. through an extension.
An invalid acknowledgement (`-32603`) or lost reply leaves the outcome
unknown: do not automatically retry or fall back to `session.steer`. There is
no cancellation skill: Pi's `clear_queue` would remove unrelated inputs too.

### Workspace selection and empty interactive start (ADRs 0027, 0030)

`workspace.list` and `workspace.create` require the same execution grant as
`process.spawn` (`-32102` when closed), a paired control principal (`-32100`
for an allowed swarm peer), and a confidential connection (TLS or actual
loopback, `-32110` otherwise). They are advertised only with the gate open and
an explicit workspace (`PI_MESH_WORKSPACE` on the CLI). The implicit home
fallback for ordinary spawn is never exposed by these skills (`-32004` if
unconfigured).

- `workspace.list {}` returns `{ directories: [{ name, path }] }` for all
  configured roots in configuration order. The dedicated Pocket service takes
  either `workspaceRoot` (legacy basename label) or `workspaces: [{ name, path }]`
  (distinct display labels and disjoint absolute roots). Root paths on the wire
  are canonical. If any root has changed, the roots listing fails (`-32102`)
  rather than silently omitting it. A targeted call checks its own root.
- `workspace.list { path }` lists immediate directories sorted by their actual
  names, not files, symlinks or entries
  whose names are not valid UTF-8. The limit is 256 directories and 4096
  scanned entries. Exceeding either
  returns `-32603`, never a partial list. Each registry permits four concurrent
  filesystem helpers; a fifth request needing one returns `-32603`.
- `workspace.create { parent, name }` makes one directory (mode `0700` subject
  to umask). `name` is one nonblank UTF-8 component of at most 255 bytes,
  not `.` or `..`, with no slash, backslash or control characters. Any existing
  entry including a dangling link is a collision (`-32602`); no overwrite,
  recursive creation, implicit Pi job or retry. Re-list after an uncertain reply.
- Inputs and outputs use absolute canonical directory paths on the chosen
  **agent**, not the client (maximum input path 4096 UTF-8 bytes). Malformed
  input and extra fields are `-32602`. Traversal, symlink components, paths
  outside the root, non-directories and a missing, redirected or replaced
  startup root are refused (`-32102`). Configuration changes require restart.
  A favourite, recent path or previous listing is not a grant. Launch checks
  the root identity and containment again and rejects raw `..` before path
  normalization, including for legacy relative spawn cwd and handoff projects.
  With `workspaces`, even a single entry has no default: `process.spawn` must
  supply a canonical absolute `cwd`, and `mesh.handoff` an equivalent `project`.
  Both resume modes validate the saved header cwd the same way. Paths select
  one root before link resolution; no links between roots, label lookup or
  fallback to a different root on refusal (`-32102`).
- To start a job **without a first turn**, use `process.spawn` with
  `interactive: true` and **omit** `prompt`, e.g.
  `{ project: "demo", cwd: "/work/demo", interactive: true }`.
  This exception requires the same gate,
  paired control, confidentiality and explicit workspace as selection. Blank
  or null prompts remain invalid (`-32602`). Ordinary prompted peer spawn
  keeps its existing grants. The reply contains the live Pi `session_id`
  learned from `get_state`; no prompt is sent. There may be no session file
  or `session.list` row until a turn persists. Use the returned `job_id` for
  the first `session.steer`, not a second spawn.

### Interactive resume and Pocket lifecycle (ADR 0029)

`session.resume` accepts an optional boolean `interactive` (other types:
`-32602`). Omitted or false preserves unattended resume, including the usual
swarm execution grants and immediate dialog cancellation. True requires the
same execution grant, paired control (`-32100` otherwise), TLS or actual
loopback (`-32110`) and explicit workspace (`-32004`) as an empty interactive
start. Every attempt still needs `acknowledge_concurrent_writers: true`.
A live id alone cannot resume a conversation. Interactive resume requires a
unique saved session with a durable `message` entry (`-32101` if absent or
ambiguous); it never creates a replacement conversation.

The agent opens the verified file without a prompt, returns the **same Pi
session id and a new mesh job id**, and records the authenticated caller as
owner of that job. New dialogs use the normal decision flow below. Old
handles, queues and job overrides do not transfer. Stop the job with
`process.stop`; its slot is freed on exit, not by aborting a turn. Pi retains
the saved transcript. Pocket archive/unarchive only hides or reveals a pinned
session in Pocket's private ledger. Neither operation stops a job, frees a
slot, deletes history or calls a new mesh skill.

### Session presence (`session.presence`, local-only)

ADR 0024's registration operation. It is served on the existing agent listener
through the existing signed A2A `message/send` path; there is no new listener,
route or pairing flow. It is **local-only** and therefore absent from the agent
card and mDNS `caps` (see above).

A call is refused with `-32100` (`PI_MESH_UNAUTHORIZED`) unless all of the
following hold:

- the connection's actual socket remote address is loopback (`127.0.0.0/8`,
  `::1` or IPv4-mapped `::ffff:127.x.x.x`); a missing socket address is
  refused, and headers are never used as proof of locality;
- the request passed the existing swarm-key proof, so the principal is a
  `peer` rather than a paired `control`; and
- the authenticated peer id is the agent's own local swarm identity.

This is a trusted-host collaboration signal, not proof of process ownership:
the swarm key is shared, so another key holder could claim the local id, but a
remote holder still cannot pass the actual-loopback check. No transcript is
written and no mesh job id is created.

Input is `{ action, session_id, instance_id, broker?: "secondary" }`, all
non-blank strings (`session_id` and `instance_id` at most 256 UTF-8 bytes).
Unknown fields or broker values are `-32602`. Omission selects the primary
broker. `secondary` selects only the operator-configured second broker and
requires its successful startup probe (`-32004` otherwise). A caller cannot
supply a path. Matching an instance below also requires the same broker on
register, renew and withdraw. Only primary leases count for job visibility
and control; secondary leases are for Intercom alone (ADR 0031).

The CLI probes the primary and optional `PI_MESH_INTERCOM_SECONDARY_SOCKET`
at startup. Either healthy broker supplies Intercom capability; the normal
execution gate still applies. Remote lists require an exact ID and broker
lease match. Sends resolve uniquely across all admitted brokers twice, pin
broker, ID and endpoint epoch, and recheck the broker-bound lease before
writing. A failed listing fails the request rather than resolving a partial
view. The daemon keeps one volatile, in-memory lease per `session_id`:

| Action | Result |
|---|---|
| `register` | No live lease: create it, `{ active: true }`. Same `instance_id`: idempotent refresh, `{ active: true }`. Different live `instance_id`: refused, `{ active: false }`, the live lease is never displaced. Table at its live-lease bound: refused, `{ active: false }`, nothing is evicted. |
| `renew` | Missing or expired lease: `{ active: false }` (the client may register again). Matching `instance_id`: extend to `now + 45s`, `{ active: true }`. A different active instance: `{ active: false }` and unchanged. |
| `withdraw` | Matching `instance_id`: delete the lease, `{ active: false }`. Missing, expired or stale instance: `{ active: false }` and any replacement is unchanged. |

`active` means this `instance_id` holds an active lease after the call. The
lease lifetime is **45 seconds** measured by the daemon's monotonic clock
(`performance.now()`, not wall time); a lease is live while `now < expires_at`
and expires at exactly 45 seconds from its last register/renew. Expired entries
are pruned lazily. The table is volatile (a daemon restart starts empty, so the
next renew answers inactive and the client re-registers) and bounded (default
1024 live leases; excess new registrations are refused, never evicting live
sessions). Updates are synchronous and serialized in the daemon. A stale
instance's renew or withdraw cannot change its replacement because both require
the stored instance id to match. The extension is expected to renew nominally
every 15 seconds and withdraw on clean exit/opt-out; if withdrawal is
unreachable it is unconfirmed until acknowledgement or expiry.

M1.3 slice 4 binds every job created by `process.spawn`, `session.resume` or
`mesh.handoff` to the direct caller's actual authenticated principal kind and
exact id (`originKind` + `peerId`); a swarm label is never promoted to a paired
origin and a swarm-origin job has no authenticated human origin. Remote
known-id `session.steer` and `session.set_model` fail closed with `-32100` when
the job's session lease is inactive, unregistered or expired, unless the caller
is that job's verified `control` origin with the exact id and the current
execution grant (the shared dispatch gate still runs first, so a closed gate
answers `-32102`). An active lease keeps ordinary authorized collaboration.
`session.abort` and `process.stop` remain ungated and job-id-scoped for
authenticated peers, including after opt-out or credential removal;
`process.list`/`mesh.watch` use the same kind-aware visibility predicate, and
removing a paired credential revokes new requests at authentication (`-32100`)
without any alternate auth path.

M1.3 slice 3 applies this lease table to remote `intercom.list`,
`intercom.send`, `process.list` and `mesh.watch` job frames as specified in
the ADR 0023 amendment above. `mesh.watch` applies the visibility predicate
before diffing the job truth: an opt-out/expiry emits `job-removed` for a job
the subscriber was shown, re-entry emits `job`, hidden job payloads are never
queued, and unrelated hidden job changes emit nothing. A filtered call whose
principal markers are present but malformed is refused with `-32602` rather
than treated as a local unfiltered request. The broker's own session id is matched only by
exact equality to the Pi session lease id; because pi-intercom can assign or
accept a broker id that differs from the Pi session id, a mismatch is hidden
(fail closed) and never inferred from display fields. Historical session
inventory is unchanged.

### Interactive job decisions (`session.decisions`, `session.decision.respond`, `session.decisions.configure`)

M2 (ADR 0026) keeps pending Pi dialogs in bounded volatile daemon memory, bound
to the live job instance and Pi request id behind a daemon handle. They are
never persisted, never written to the transcript, and never published on
`session.stream` or `mesh.watch`: only the caller allowed to list them can see
them. Jobs started without `interactive: true` on `process.spawn` or
`session.resume` keep the unattended behaviour: every Pi dialog is cancelled
immediately. Interactive mode requires an explicit `interactive: true` from
an authenticated paired control origin; a swarm-key peer origin is refused with `-32100` and
swarm-started jobs (including `mesh.handoff`) never wait for a human.

All three skills are ordinary **gated** execution skills: they meet the one
existing A2A execution gate (closed gate answers `-32102`) and additionally
require a confidential transport (TLS-terminated connection or actual loopback,
ADR 0014's rule with no `--allow-insecure-execution` override for decisions):
a plaintext non-loopback request answers `-32110` before any handler runs.
They return only the authenticated caller's pending items: the owner is the
paired control principal whose kind and exact id match the job's recorded
origin (`originKind === "control"`, `peerId === principal.id`). A swarm label
is never an owner or a delegate. Reconnecting from another device under the
same paired credential lists and answers the same handles; nothing is bound to
the original connection.

`PendingDecision` is:

```json
{
  "handle": "<daemon uuid>",
  "job_id": "<mesh job id>",
  "method": "select | input | confirm",
  "title": "<untrusted question text>",
  "message": "<optional untrusted text>",
  "options": ["<exact advertised choice>"],
  "placeholder": "<optional input hint>",
  "defaultValue": "<optional input default>",
  "created_at": "<ISO 8601>",
  "expires_at": "<ISO 8601>",
  "authority": "owner | delegate",
  "answerable": true
}
```

`authority` is server-computed for the authenticated caller: `owner` for the
paired control whose exact origin created the job, `delegate` for a paired
control observing only through an applicable owner grant. It is never inferred
from a title, method or caller-supplied label. `title`, `message`, `placeholder` and `defaultValue` are **untrusted text** from
the extension; the daemon never classifies a dialog by title, model inference
or the `confirm` method. Only daemon facts (canonical real job `cwd`, the
**server-injected actual node id** - never a caller-supplied label - method,
handle, exact advertised select options) are trusted scope evidence. The free
`project` label is not trusted scope evidence for a grant.

`DecisionReceipt` is bounded and volatile:

```json
{
  "handle": "<daemon uuid>",
  "job_id": "<mesh job id>",
  "outcome": "answered | cancelled | expired | aborted | stopped | exited | overflow | unsupported | write_uncertain",
  "actor": { "kind": "control", "id": "<paired control id>" },
  "authority": "owner | delegate | null",
  "grant_id": "<grant id> | null",
  "at": "<ISO 8601>",
  "pi_acknowledged": false
}
```

No response text is stored or logged. `pi_acknowledged` is always `false`: a
successful write to Pi's stdin is not proof Pi consumed it. The handle is
synchronously reserved before the single pipe write, so a racing or duplicate
answer answers `-32112` and never writes twice; if the write itself fails the
outcome is `write_uncertain` and the receipt is the reconciliation record -
the write is never replayed. A handle that is unknown, expired, retired by
stop/abort/exit or supplied with a different `job_id` answers `-32111`.

Limits: at most 5 minutes wait (`expires_at`), shortened by a positive numeric
Pi dialog timeout in milliseconds and never extended on reconnect. The deadline
is checked when an answer is accepted, not only in the timer callback. Expiry,
abort, stop or exit retires the handle and tries exactly one cancel on the
original pipe while writable. Bounded outstanding count (64), per-request
payload bytes (16 KiB), receipts (128) apply: an unsupported dialog (`editor`)
or overflow is cancelled immediately rather than queued. Lists are bounded and
oldest-first.

**Standing policies and per-job overrides.** The owner configures delegation
explicitly with `session.decisions.configure`; policy is keyed to the
authenticated paired control owner id. Grants have this shape:

```json
{
  "id": "<server-assigned id>",
  "owner_id": "<authenticated paired control id>",
  "delegate_id": "<exact paired control id>",
  "projects": ["<exact canonical job cwd>"],
  "nodes": ["<exact agent peer id>"],
  "job_id": "<one live job instance>",
  "handle": "<one exact pending daemon handle>",
  "action_id": "<exact owner-attested action id for a handle-less grant>",
  "decisions": ["select", "input", "confirm"],
  "allowed_answers": {
    "select": ["<exact answer>"],
    "input": ["<exact answer>"],
    "confirm": [true, false]
  },
  "allow_cancel": false,
  "expires_at": "<ISO 8601 in the future>"
}
```

A **standing** grant (no `handle`) must name at least one of `projects`, `nodes`
or `job_id`, and must give `allowed_answers` for every method it permits, but an
exact allowed value list is an answer constraint, not action evidence. Every
handle-less grant (standing or override) must also carry `action_id` equal to
the exact `action_id` the owner attested for that pending handle through the
`classify` action below. `allowed_answers.confirm: [true]`, a title/method
match, or a `confirm` method is **not** trusted action evidence: an identical
unclassified prompt stays pending for the owner. `projects` entries are matched
against the job's canonical real `cwd`; `nodes` entries are matched against the
actual server-injected node id. A **handle** grant must name `job_id` and
`handle` and covers only that exact pending request; an explicit owner handle
grant is allowed without `action_id` or classification. `delegate_id` names a
different principal, compared after the canonical lowercase normalization of
[ADR 0034](adr/0034-canonical-control-identity.md), and is matched only against
an authenticated canonical (case-insensitive) paired control principal id -
never a shared swarm label, and there is no onward delegation. Authority,
scope, expiry and revocation are rechecked immediately before
reserving/writing an answer, and again when listing: if the owner or delegate
credential is no longer paired, delegation and observation stop immediately.
Observer listing and receipt listing honor the grant's owner,
delegate, node, canonical project, job, handle and expiry scope on every item
and receipt. Policy configuration is bounded: at most 32 standing grants per
owner, 64 overrides, an 8 KiB grant payload and a 128-byte `action_id`;
expired standing grants are pruned.

**Owner per-handle classification (`session.decisions.configure` action
`classify`).** `{ "action": "classify", "handle": "<pending handle>",
"job_id": "<optional matching job>", "action_id": "<exact id>" }` records the
owner's trusted structured evidence for that one live handle. It is restricted
to the paired owner of a live, running, interactive control job's pending
handle (a delegate or another principal answers `-32100`; an unknown, expired,
retired or mismatched `job_id` handle answers `-32111`). Classification is
immutable: a second `classify` for the same handle answers `-32602` regardless
of value. The daemon never derives or guesses an `action_id` from the dialog
method, title, message or options, and no caller can supply one on
`session.decision.respond` (unexpected fields answer `-32602`). The response
carries `classified: { handle, job_id, action_id }` alongside `standing` and
`overrides`.

An override is bound to one live `job_id` and replaces the matching standing
rules for that job only: `{ "mode": "require_human" }` forces owner review,
or `{ "mode": "grant", "grant": { ... } }` narrows or grants a scoped
exception within the owner's authority. It cannot bypass the machine gate or
restore a revoked credential. Reconnecting does not reset an override; a fresh
job inherits only the standing policies. With no override, the owner's standing
grants that match the job scope, method and answer are evaluated: exactly one
applicable grant delegates; zero means the owner must answer; more than one
applicable conflicting grant is ambiguous and also requires the owner.
Overseer observes by default: a paired control delegate named by an applicable
grant may list pending items it is allowed to observe (`answerable` states
whether it may answer this one) but may answer only within that explicit grant;
out-of-scope, lookalike, expired, revoked or unowned questions stay pending for
the owner. The owner may always cancel or answer.

### Runs-plane reads (`run.list`, `run.findings`)

Both skills are ungated peer reads over pi-subagents async runs on the
agent's own machine (ADR 0021 decisions 1 and 4). Neither starts a process
nor sends a signal: liveness is probed with `kill(pid, 0)` only - a success
proves a process exists, never that it is the run's runner.

A `RunEntry` carries `run_id`, `state`, tri-state `liveness`, `pid`,
`parent_session` and `child_session` transcript references, `agent`, `mode`,
`started_at` / `ended_at` / `last_update`, `status_age_ms`, `steps`, `tokens`
and `cost_usd`. `liveness` is `alive` | `dead` | `unknown`, never a
boolean, and always carries its evidence:

| `state` | `reason` | Meaning |
|---|---|---|
| `alive` | `pid-alive` | `kill(pid, 0)` succeeded: a process exists |
| `dead` | `pid-dead` | no such process (`ESRCH`) |
| `dead` | `zombie` | Linux zombie: the signal succeeded but the process is dead |
| `unknown` | `no-pid` | the run recorded no usable pid |
| `unknown` | `permission-denied` | `EPERM`: a process exists but cannot be signalled - not alive |
| `unknown` | `namespace-unmatched` | Linux pid in another pid namespace: exists, but not provably this run |
| `unknown` | `probe-failed` | the probe itself errored unexpectedly |

`liveness` also carries `probed_at` and `status_age_ms` (`now -
(last_update ?? started_at)`). An active run older than any listing window
is still listed; the window bounds terminal runs only, and a run's age is
never rendered as failure.

A `Finding` carries `rule` (`run-stale`, `run-long`, `run-budget-usd`,
`run-budget-tokens`, `session-failure-streak`), `run_id` or `session_file`,
`summary`, `observed_at`, and the measured `actual` against its `threshold`.
`config` echoes the effective thresholds (the operator's
`~/.pi-mesh/rules.json` merged over the module defaults; see
`docs/DEPLOYMENT.md`).

`coverage` is what lets a reader tell healthy-empty from never-evaluated:
`layout_recognised` (whether a pi-subagents run layout exists on the
machine), `last_success` and `last_error` (ISO timestamps of the last
complete and the last failed-or-partial observation outcome, `null` when
none has happened yet), and the additive `complete` boolean (new agents
always emit it explicitly: `true` only when every run artifact was observed,
`false` for a partial or never-evaluated pass; older peers omit the field).
A directory or status file that cannot be read - missing, unreadable,
malformed or unrecognised - makes the observation **partial**: `run.list`
and `run.findings` return the valid subset they could observe and update
`last_error` without advancing `last_success`. A partial observation never
clears findings or suppression state. An empty root listing and a terminal
run excluded by the listing window are complete, healthy observations.
A mirror consumer treats coverage as authoritative only when `complete` is
explicitly `true`; an explicit `false` is never authoritative. Only for a
legacy peer where `complete` is absent is coverage authoritative when it has
a strictly valid ISO 8601 instant with timezone as `last_success` and either
no `last_error` or a `last_error` that is also a strictly valid ISO 8601
instant with timezone and strictly older than that success (not the same
instant). Rollover or malformed dates, missing timezones, missing coverage
or a null `last_success` are nonauthoritative and never clear a mirror.
Explicit `complete` is never overridden by timestamp comparison. A machine
with no run layout serves neither skill and advertises neither: a call
answers `-32004` naming the missing layout.

**Restart to advertise.** Layout recognition is evaluated once, at agent
startup. A machine that installs pi-subagents (or first produces runs)
after the agent started neither advertises nor serves the run skills until
the agent is restarted: calls answer `-32004` naming the missing layout.
Advertisement and serving read the same startup fact, so they cannot
disagree - but the fact is stale until a restart refreshes it.

### Run control (`run.stop`, `run.steer`)

Both skills are **gated on the spawn policy** and need a recognised run
layout (M8-8, ADR 0021 decision 2). They join
`AgentServer.call -> gateExecution -> assertExecutionAllowed ->
skills.invoke` through `SkillRegistry.registerExecution`; there is no
second authorisation check and no handler-local grant test. A machine with
no recognised layout serves neither skill and advertises neither: a direct
call answers `-32004` naming the missing layout (the framework's
requirement refusal, applying to every skill alike).

- `run.stop`: `{ run_id }`. `run.steer`: `{ run_id, message }`. Required
  strings are non-blank; additional caller fields are rejected (`-32602`).
  A steer message is trimmed and bounded at 128 KiB, mirroring the runner's
  own validation. Never a path, a pid, a session principal, or writer
options: the agent resolves the id uniquely under its configured run roots
  and refuses an ambiguous id with `-32602` (`two runs claim it`) rather
  than picking one. No path ever signals a pid for a run this agent did not
  start; external-run control never routes through `JobManager.stop`.
- The status read is fresh, after authorisation, before either writer; the
  local writers do not implement terminal idempotence, so the agent
  orchestrates it. The lookup is **unwindowed**: discovery omits old
  terminal runs from listings, but a retained artifact outside the listing
  window is still a known run, and a stop on it answers success with
  `requested:false` and no write.
- Writes go through what exists: stop via the public `requestAsyncStop`;
  steer writes `<runDir>/control/steer-requests/<padded-ts>-<base64url(id)>.json`
  with the upstream shape and re-checks the closed marker after writing.
  Both publish by temp-file-plus-rename, so a killed process cannot leave a
  partial **final** request; it can leave a hidden temporary file (see
  `docs/GOTCHAS.md`).
- Success: `{ run_id, request_id: string|null, requested: boolean,
  observed_state: RunState }` where `request_id` is the committed filename
  without `.json` (no filesystem path is exposed). A terminal run and a stop
  answer `requested:false, request_id:null`; an accepted write answers
  `requested:true` with an id. `observed_state` is an observation, never a
  claimed outcome: no `stopped`, no `delivered`.
- Codes, pinned per refusal: `-32102` gate closed; `-32108` unknown run;
  `-32109` `RUN_CONTROL_UNAVAILABLE` (no inbox, closed inbox, an
  unrecognised **per-run** shape, a terminal steer, or a version outside
  the pin - a terminal steer message names the observed state); `-32004`
  the machine-level requirement only; `-32602` malformed input or
  ambiguity; `-32603` status or inbox I/O failure.

## Skill invocation

A skill call uses the standard A2A `message/send` method. The request's
`Message` has `role: "ROLE_USER"` and one data part containing
`{ "skill": "session.list", "input": { ... } }`; the skill name is not a
custom JSON-RPC method or top-level field. A synchronous result is returned as
the A2A `SendMessageResponse` oneof wrapper: `{ "message": <Message> }` (or
`{ "task": <Task> }` for an asynchronous task). For a message response, the
agent `Message` has `role: "ROLE_AGENT"` and its data part contains
`{ "result": ... }`. Streaming calls use `message/stream` and return
`StreamResponse` objects over SSE, with the same result message shape for each
session event.

### Client

The agent package exports `handshake`, `call`, `sendSkill`, and `streamSkill`.
`streamSkill` consumes the authenticated `message/stream` SSE response. Failures
are classified as `PeerUnreachableError` for transport failures,
`PeerIdentityMismatchError` when discovery and handshake identities differ,
and `ClientProtocolError` for malformed or unsupported peer responses.
`ClientProtocolError.status` carries an HTTP status when one was received;
HTTP 503 handshake failures are therefore distinguishable and retryable.

### Remote-only Roam mTLS binding (ADR 0039)

When enabled, the same agent serves a second binding using HTTPS (HTTP/1.1,
TLS 1.2 or newer) with a required, CA-validated client certificate. It is not
advertised. The operator map binds one exact mesh ID to an HTTPS endpoint and a
SHA-256 leaf certificate fingerprint. The client checks the server chain,
validity, host SAN and leaf fingerprint. The listener checks the client chain,
validity and leaf fingerprint. Both check that the A2A peer ID agrees with the
mapping. These checks do not replace the ordinary swarm proofs.

- Only `POST /handshake`, `POST /handshake/verify` and `POST /` are routed. No
  agent card, paired control credentials, streaming, task methods, batch calls
  or other routes. A hello and its proof must use the same binding and peer ID.
- `POST /` requires an ordinary per-request swarm proof. After authentication,
  only `message/send` for `intercom.list` or exact `intercom.send` with
  `target_id` and no `to` is accepted. `intercom.send` uses the ordinary
  execution grant and exact endpoint/lease/relay checks. TLS is confidential but
  always classified as remote, even on loopback; no presence, claim or ack.
- A TLS negotiation failure has no HTTP response. A verified chain with an
  unapproved client leaf, or a handshake claim inconsistent with its binding
  (including a paired ID), gets HTTP 403. Unknown routes return 404 for an
  approved leaf. A bad RPC proof or identity, or a disallowed method or skill,
  gets JSON-RPC `-32100`; existing version, input and grant errors still apply.
- `mesh.peers` on the **ordinary** local binding prunes expired records and
  adds `serviceType` (`mesh` or `control`) and `expiresAt` (Unix milliseconds).
  These additive summary fields may be absent from older producers; neither
  field is identity evidence. The Roam client requires a unique, unexpired
  `mesh` summary and a separate operator mapping for the exact ID. It ignores
  discovery's endpoint, requires a verified TLS/A2A handshake before sending
  skills and refuses expired resolutions. No error triggers HTTP fallback or
  retry of an uncertain send.

## Peer authentication

There are no sessions, tokens or cookies. Every request is independently
authenticated, so there is nothing to capture and replay (ADR 0007).

### Handshake

Two POSTs, because a `GET` with a JSON body is an interop hazard:

1. Client `POST /handshake` with `{ peer_id, nonce }`, where `nonce` is the
   client nonce.
2. Server responds `{ peer_id, nonce, hmac }`, where `nonce` is a freshly
   generated **server** nonce and
   `hmac = HMAC-SHA256(swarm_key, client_nonce || server_nonce || peer_ids)`.
3. Client `POST /handshake/verify` with `{ peer_id, nonce, hmac }`, echoing the
   **server** nonce from step 2 and its own HMAC over the same transcript.
4. On success the server responds `200 {"ok":true}`. Nothing is issued: the
   handshake proves the key, it does not establish a session.

The verify step identifies the pending handshake by the echoed server nonce,
which is unique per hello. It MUST NOT accept the client nonce as an
alternative lookup key: a client that repeats a hello (a retry after a
timeout) leaves several pending handshakes that share one client nonce, so that
lookup is ambiguous, and resolving it by choosing one of them means verifying a
transcript the client may never have meant to send.

A failed handshake is `401` with `{"error": "<reason>"}`, or `503` when the
bounded pending-handshake table is full: that route carries no proof, so an
anonymous flood must not be able to displace the handshake a legitimate peer is
about to verify. Pending handshakes expire, and a proof naming an expired or
unknown nonce is refused like any other.

The swarm key is never transmitted. Both sides derive the HMAC key from
the raw swarm key bytes.

The challenge in step 2 is what makes a peer's `peer_id` provable rather than
merely claimed: the HMAC covers a transcript naming the server, so a peer that
produces a valid challenge has proven swarm membership for the `peer_id` it
sent. A client that dials an address directly (`--peer-host`) relies on
exactly this to learn a peer's identity without discovery. It cannot be
skipped on that path: every signed request binds the recipient into its
transcript, so an unproven identity would let a response addressed to one
agent authenticate at another (see ADR 0007).

The handshake sits outside the JSON-RPC endpoint, so its failures are HTTP
status codes (`401`, `403` for an mTLS identity refusal, or `503` when the
pending-handshake table is full), never a JSON-RPC error code.

### Request proof

Which routes are unauthenticated, and why

On the agent's listener exactly three routes are reachable without a proof: `POST /handshake`,
`POST /handshake/verify` (both below), and `GET /.well-known/agent-card.json`.
The card is public by necessity - a peer cannot sign a request for an agent whose
identity and transport it has not yet discovered - and it discloses the agent's
name (the hostname, unless `PI_MESH_NAME` says otherwise), version and skill
list to anyone on the LAN. Everything else requires a proof.

Every other request carries:

| Header | Meaning |
|---|---|
| `X-Pi-Mesh-Peer` | Sender's peer ID |
| `X-Pi-Mesh-Nonce` | Unique per request, base64 |
| `X-Pi-Mesh-Timestamp` | ISO 8601 UTC |
| `X-Pi-Mesh-Signature` | base64 HMAC-SHA256 over the request transcript |

The request transcript is `method`, `path`, `sha256(body)`, sender peer ID,
**recipient peer ID**, nonce and timestamp **in that order**, joined per
[Transcript encoding](#transcript-encoding) below.

The recipient is the peer ID of the agent being called, which a peer learns
from the mDNS TXT `id` record or from the handshake, and the server verifies it
by substituting its **own** peer ID: a signature addressed to a different agent
does not verify. This is required because replay state is per process, so
without it a request observed on the wire would be a fresh nonce at every other
member and could be executed once per agent.

`sha256(body)` is the **lowercase hex** digest of the raw request body bytes
(the bytes as received, before any parsing or re-serialisation), or the hex
digest of the empty string when the request has no body. Hashing the received
bytes rather than a re-encoded form means a signature covers exactly what was
sent, and cannot be invalidated by a different but equivalent JSON encoding.

`path` is the request target exactly as sent, including any query string.
`timestamp` MUST be an ISO 8601 instant carrying an explicit UTC designator
(`Z` or a numeric offset). A bare date or a local-time string is rejected
rather than interpreted, because the two sides could resolve it to different
instants and report an authentication failure instead of a malformed request.

A server MUST reject a nonce it has already accepted within the acceptance
window, and any request whose timestamp is more than 60 seconds from its own
clock. Both are constants, not configuration.

### Transcript encoding

For both the handshake and the request proof, fields are joined with exactly
one NUL byte (`\u0000`), in the order given above, and the result is UTF-8
encoded. There is no trailing separator. This is the only encoding: an
earlier revision of this document described the request transcript as
LF-separated, which contradicted this rule and would have produced a distinct
signature for the same request.

Field values MUST NOT contain `U+0000`, otherwise two distinct transcripts
could encode to the same bytes; a receiver MUST reject a `peer_id` or nonce
that contains one.

The `hmac` field is standard base64 (RFC 4648 section 4: 44 characters ending
in one `=`), and `nonce` is the base64 encoding of 32 random bytes.

## Control-plane pairing

The control plane does **not** share the swarm key. It pairs with each agent
separately and then authenticates with a per-agent credential (ADR 0011). The
pairing handshake is an HTTP exchange on the control plane's listener, like the
agent handshake and for the same reason: it happens before either side can sign
an A2A request.

A token is minted by the control plane (32 random bytes, base64, 10-minute TTL,
single use, bounded pending table). `pi-mesh-agent pair <token>` performs:

1. `POST /pair/hello` with `{ agent_id, agent_name, token_id, nonce, agent_port }`.
   `token_id` is a non-secret handle (`pairTokenId`) so a control plane holding
   several outstanding tokens finds the right one without the token crossing the
   wire. The response is `{ control_id, control_name, nonce: <server nonce>, hmac }`,
   where `hmac = HMAC-SHA256(token, "pi-mesh-pair-hello" || NUL || transcript)` over
   the transcript below. Unknown or expired `token_id` is `401 {"error":"invalid_token"}`; a full
   pending table is `503 {"error":"too_many_pending_pairings"}` and evicts nothing.
2. `POST /pair/verify` with `{ agent_id, nonce: <server nonce>, hmac }`, the
   agent's `HMAC-SHA256(token, "pi-mesh-pair-verify" || NUL || transcript)`.
   Success consumes the token and answers `{ ok: true, control_id }`; a failed
   proof does not consume it. Both sides then derive the credential:

       credential = HMAC-SHA256(token, "pi-mesh-control-credential" || NUL || transcript)

   The domain prefixes keep the credential and the two pairing proofs from being
   interchangeable. Direction separation matters because the hello response is
   observable: it must not double as the verify proof, or an observer could
   consume the single-use token and register its own address as the agent.

The transcript is the **handshake transcript verbatim** — `clientPeerId =
agent_id`, `clientNonce`, `serverPeerId = control_id`, `serverNonce`, NUL-joined
per [Transcript encoding](#transcript-encoding). The token is never transmitted.

**The credential is a request-proof key.** A paired control plane signs every
request exactly as a swarm peer does (same headers, same transcript, same
replay rules), with the credential as the key, its own id in `X-Pi-Mesh-Peer`,
and the agent's id as the recipient. The agent verifies with the credential
recorded for that id and does **not** fall back to the swarm key: a control
plane's id is credential-bound, unlike a swarm peer's routing label. A control
plane is otherwise an ordinary principal and meets the same spawn gate (ADR 0008).

`agent_port` is the port the agent will listen on; the control plane records it
with the address the hello arrived from, since an ephemeral HTTP connection
does not reveal the agent's listener port.

## Session listing and replay

`session.list` returns one `SessionSummary` per session, for **every**
`*.jsonl` under `~/.pi/agent/sessions/--*--/`, across all projects — one
summary per file, with no project filter.

| Field | Meaning |
|---|---|
| `id` | The session-file header UUID |
| `project` | The header's working directory (empty string for old sessions) |
| `name` | Display name from the **latest** `session_info` entry, which is Pi's own rule |
| `started_at` | Header timestamp |
| `updated_at` | Last entry's timestamp — last activity, not an end time |

`name` is omitted when the latest `session_info` entry carries no name, which
Pi treats as an explicit clear; a rename therefore takes effect and a clear
removes it. Omitted is not the same as empty.

`updated_at` is the last *entry's* timestamp. Pi's own `/resume` ordering uses
the latest **message** timestamp instead, so a session whose final entry is a
label, custom or `session_info` entry can order differently here. Ours is
defined above so a peer knows which it is sorting by.

A session whose header `id` is not a UUID cannot be addressed and is not
listed; that skip is reported rather than silent, because Pi permits a
caller-supplied session id and such sessions are real.

A run's child transcript (`<parent-session-stem>/<uuid>/run-0/session.jsonl`
under the same `--*--` directory) is not listed: it is detail of a run, not
a top-level session, and listing it would change discovery order and the rule
that a listed id names a root transcript. It is addressable by its header id
through `session.read`, which serves it only when fully valid (complete
header, UUID id, no truncation, at least one entry) and otherwise refuses
with the reason; a path resolving outside the sessions root is refused.

There is deliberately no `status` and no `ended_at`. Pi's session format
records no lifecycle state, so neither is derivable; a field that is always
`"unknown"` looks like data while carrying none, which is the same defect as
the removed `fp` TXT key (ADR 0006). `updated_at` is named for what it is.

## Session events and replay

A session's durable entries are the canonical event stream. `Event.data`
carries the file's entry **unnormalised**: Pi applies migrations (v1 → v2 → v3)
when it loads a session and this reader does not, so a v1 file's
`hookMessage`-era entries or `firstKeptEntryIndex` reach a peer as written. The
header's `version` is reported so a consumer can tell.

Each `Event` carries the **Pi entry ID** (a string) as its cursor, in the field
`entryId` to keep it distinct from a session ID; there is no numeric
sequence.

For v1 sessions there is no Pi entry ID at all: v1 predates the tree, and Pi
assigns **random** ids when migrating. This reader instead synthesises stable
ids of the form `v1-<line>` and chains parents, so that `since` and append
order still work. For v1, `entryId` is this specification's, not Pi's.

`session.read` accepts `since` as an entry ID and returns entries appended
after it. `session.stream` emits newly appended entries in append order.

Token-level streaming deltas are deliberately not part of v1's durable
replay: they carry neither a stable identifier nor a timestamp and cannot be
resumed, so they could not participate in replay.

`session.stream` uses a live source when its id belongs to a locally running
job. Pending `queue_update` events are excluded (ADR 0028). Live frames
are the raw Pi RPC event with `source: "live"`; they do not
carry `entryId` and make no resumption promise. A subscriber attaching during
a turn receives a bounded replay of recent live events (at most 256 events or
64 KiB, whichever is reached first), followed by the live tail. Events older
than that bound are dropped; clients must use the durable session file to
resume after a disconnect.

When the session is not owned by a running local job, `session.stream` remains
file-backed. Its frame carries `source: "file"` in the streamed Pi entry and
retains the existing `entryId` cursor semantics, so `session.read` can resume
after that cursor. Live and file frames are intentionally not interchangeable:
only file frames promise replay or resumption.

### Inventory watch

`mesh.watch` streams **inventory facts**, never transcript content: a session
added, a session's summary changed, a session removed, a job changing
state, a subagent run fact, or one findings pass (`WatchFrame`). The
subscription starts with one complete listing (`snapshot`, produced by the
same code as sync), then emits deltas. The snapshot also carries the agent's
runs and findings alongside sessions and jobs, so a newly connected agent
needs no second round trip (M8-7). Runs are per-row like sessions (`run` /
`run-removed`, never the complete-listing path); findings are one evaluation
pass replaced wholesale, carrying that pass's `evaluated_at` and per-agent
coverage (last complete success, last failed-or-partial error, whether the
layout was recognised, and `complete`). A partial observation updates
`last_error` without advancing `last_success`, and never displaces the
snapshot, emits removals, or replaces the findings set. A present-but-empty findings set means
"evaluated, none firing"; no set at
all means "not observed" and must never render as "no findings". The agent
stats the enumerated session files on an interval and reparses only changed
paths, with a slower full re-list repairing a silently missed change while
connected; run deltas ride both passes, while a findings frame rides the
bootstrap and the slow pass only (evaluation is a pass, not a poll). A run
delta fires only on a material change: `probed_at` and `status_age_ms` are
clock-derived and ignored by the comparison, and age is recomputed from
`last_update` / `started_at`. Frames are bounded: an overflowing buffer drops
the oldest frame and emits a `dropped` marker stating the reason, never a
silent truncation. A partial run observation omits the bootstrap `runs`
field; the first complete run listing after such a bootstrap emits the
existing `dropped` marker exactly once, with reason
`run bootstrap incomplete; re-list to converge` and `dropped: 1` for the
missed listing, so a mirror re-lists and converges rows the bootstrap could
not observe. A complete bootstrap and routine partial polls never emit that
marker; it is distinct from the buffer-overflow marker and no snapshot is
re-emitted.
A machine with no recognised session layout serves neither the skill nor its
advertisement until it is restarted.

## Control-plane live view

The control plane exposes one read for a browser that wants to watch a session
work: `GET /api/sessions/:agentId/:sessionId/stream`. It is authenticated like
every other `/api/` route, with `X-Pi-Mesh-Ui`; the dashboard sends the token as
a header and never places it in a URL (ADR 0018). It is answered as
`text/event-stream`. It is a **view over the durable record**, not the record:
watching is a read, so the route needs no execution grant and is not subject to
ADR 0014's transport requirement.

The session must resolve to exactly **one** running job by ADR 0016's rule -
matching `session_id`, `state === "running"`, against the agent's confirmed jobs
listing. The route refuses, with a JSON body and no stream, when:

| Status | `error` | When |
|---|---|---|
| `404` | `unknown_agent` | No paired agent has that id |
| `409` | `jobs_unconfirmed` | The jobs listing has not been confirmed with that agent |
| `409` | `no_running_job` | No running job claims the session |
| `409` | `ambiguous_session` | More than one running job claims the session |
| `502` | `stream_unavailable` | The agent refused the stream or was unreachable |

Once the agent accepts, the response is `200` with `text/event-stream`. The
**source discriminator arrives in-band**, because a confirmed running job can
stop between the freshness check and the attach, and the agent then serves the
durable file:

| `event:` | `data` | Meaning |
|---|---|---|
| `live` | The agent's frame, unchanged | One live RPC event |
| `not-live` | `{ "reason": "…" }` | The agent served the durable file; fall back to `session.read`. The stream then closes |
| `error` | `{ "reason": "…" }` | The view failed; fall back. The stream then closes |
| `end` | `{ "reason": "…" }` | The view ended; fall back. The stream then closes |

`not-live` is load-bearing: replayed file entries are never presented as a live
overlay and are not merged into a page already rendered. `live` frames carry no
resumption promise; after any close the browser re-reads the durable session and
makes no claim about the deltas it missed. A quiet stream is not evidence the
turn ended and a closed stream is not evidence the agent is gone.

At most one upstream A2A `message/stream` per `(agentId, sessionId)` per control
plane process is opened, shared by every open browser tab. It closes when the
last subscriber leaves, when the agent is unpaired, and on control-plane
shutdown; a subscriber that stops reading is disconnected rather than buffered
without bound.

## Control-plane inventory push

The control plane holds at most one `mesh.watch` subscription per agent per
process (ADR 0022), fanned out like the session streams above, and applies its
frames to the SQLite mirror: the bootstrap `snapshot` as a complete listing
through the existing sync path, every later delta as an explicit per-row
operation. `GET /api/watch/stream` feeds those applications to the dashboard
as `text/event-stream` (authenticated like every other `/api/` route, with
`X-Pi-Mesh-Ui`): each `watch` event carries `{ "agent_id": "…" }` and tells
the dashboard to re-read `GET /api/state` and re-render, preserving the
selected session, any unsent composer draft, and the session list's scroll
position. Like the session stream it is a read: no execution grant, no ADR
0014 transport gate. `GET /api/state` reports each agent's subscription as
`watch: "live" | "stale" | "off"` - `off` when the agent does not
advertise `mesh.watch`, `stale` after any close until the re-list and
reconnect complete. `POST /api/sync` stays served for agents without the
advertisement; the dashboard offers a per-agent sync button only for those.
Run deltas apply per row (`upsertRun` / `removeRun`, never the
complete-listing path); a findings frame replaces the previous set wholesale
with its `evaluated_at` and coverage only when that coverage is authoritative
under the rule above - a partial or nonauthoritative coverage preserves the
previous mirror. `GET /api/state` also reports the
mirror itself (`runs`, `findings`) and, per agent, the freshness the panel
renders: `runs_synced_at` (newest mirror write, or null when nothing was ever
mirrored) and `findings_snapshot` (`evaluated_at` plus coverage, or null
when no pass was ever observed). Null is "not observed" and is never
rendered as "no runs" or "no findings". `POST /api/sync` re-lists runs
through `run.list`; it deliberately never calls `run.findings`, which is
notify-once per evaluator epoch - calling it would consume the agent's
suppression. A nonauthoritative `run.list` coverage never replaces the run
mirror; session sync still completes and the sync result surfaces the
coverage failure as `runs_error`. Findings arrive only through the watch's
own passes.

## Task lifecycle

Skills that answer immediately return an A2A `Message`. A `Task` is used only
where work outlives the request, which in M1 means streaming.

Tasks are held in memory and expire after 15 minutes. `tasks/get` for an
unknown or expired task returns A2A's own `TaskNotFoundError` (`-32001`) —
never a pi-mesh code (ADR 0005). Tasks do not survive an agent restart, and
`tasks/cancel` on an expired task is `TaskNotFoundError`, not success.

## Handoff extension

Extension URI: `https://pi-mesh.dev/extensions/handoff/v1`

    {
      "task": "string",
      "project": "string",
      "context": { },
      "preferred_agent": "peer-id | null",
      "deadline_ms": 60000
    }

A successful handoff returns an A2A `Task` wrapper whose status message result
is exactly:

    { "task_id": "…", "session_id": "…", "job_id": "…" }

A peer preference naming another agent, or expiry before acceptance, returns a
`Task` wrapper instead of an error. Its task status is
`TASK_STATE_REJECTED`, and `tasks/get` for that task id returns the same settled
task. A local execution-policy refusal remains `-32102`; it is distinct from a
peer's ordinary rejection. `task` is the child's initial prompt. When
`context` is non-empty it is appended to that prompt under the exact `Context:`
heading. `project` uses the same workspace selection and containment checks
as `process.spawn`'s `cwd`.

## Pi extension mapping (no wire change)

The `mesh` tool in `packages/pi-overseer` is a client of existing skills only.
It adds no skill, route, listener or authentication path; its tool actions map
onto the wire as follows:

| Tool action | Existing skill | Input mapping |
|---|---|---|
| `peers` | `mesh.peers` | `{}` through the local agent over loopback |
| `models` | `session.models` | `{}` (the destination's advertised model catalog) |
| `spawn` | `process.spawn` | `{ project, cwd: project, prompt, model? }` where `prompt` is the tool's `task` and `model` is the exact optional `provider` + `model_id` pair |
| `jobs` | `process.list` | `{}` |
| `status` | `session.status` | `{ job_id }` |
| `abort` | `session.abort` | `{ job_id }` |
| `handoff` | `mesh.handoff` | the existing handoff payload |
| `follow` | `session.read` | `{ id, since? }` |
| `steer` | `session.steer` | `{ job_id, message }` |
| `stop` | `process.stop` | `{ job_id }` |

`follow` accepts a client-only `preview: true` ([ADR 0033](adr/0033-cross-host-cooperation.md)).
The request on the wire is unchanged. The tool returns the entry count and,
when present, the last entry's `cursor` for `since`. Only on opt-in, the latest
assistant message with text in that page contributes a `preview` object:
`{ entryId, text, truncated }`. Join text blocks with newlines and cap at 4096
Unicode code points. The source entry may precede the cursor. No preview is
returned if there is no such text. This is untrusted transcript data, not a
completion event. It limits the tool result, not the underlying swarm read.

A missing or invalid `spawn` or `handoff` reply after the request was sent is
reported as an unknown outcome: the tool does not retry or fall back, attempts
at most one `process.list` read on the same peer, and presents those jobs only
as unattributed candidates. An empty or failed list is not proof that nothing
started. Coded peer refusals remain distinct, and the per-session outbound
off setting also suppresses that follow-up read.

## Error codes

pi-mesh carries A2A on the wire, and A2A reserves JSON-RPC codes
`-32001`-`-32099` for its own errors (`TaskNotFoundError` is `-32001`,
`TaskNotCancelableError` is `-32002`, and so on). pi-mesh errors therefore
start at `-32100`, so an A2A error and a pi-mesh error can never share a
number. See ADR 0005.

These are application errors only. A2A 1.0 expects A2A-specific errors to
carry a `google.rpc.ErrorInfo` in `details` with a `reason` in
UPPER_SNAKE_CASE; the `reason` column below is the value pi-mesh sends there
once a transport exists to carry it.

| Code | `reason` | Meaning |
|---|---|---|
| `-32100` | `PI_MESH_UNAUTHORIZED` | Unauthorized (swarm key mismatch) |
| `-32101` | `PI_MESH_UNKNOWN_SESSION` | Unknown session |
| `-32102` | `PI_MESH_SPAWN_DENIED` | Process spawn denied (policy) |
| `-32103` | `PI_MESH_UNKNOWN_JOB` | Unknown job |
| `-32104` | `PI_MESH_TOO_MANY_JOBS` | Job concurrency or start-rate limit exceeded |
| `-32105` | `PI_MESH_SPAWN_FAILED` | Process failed to start or become ready |
| `-32106` | `PI_MESH_CATALOG_UNAVAILABLE` | The model catalog could not be obtained |
| `-32107` | `PI_MESH_JOB_NOT_RUNNING` | The named job is tracked but not running |
| `-32108` | `PI_MESH_UNKNOWN_RUN` | Unknown run id (no retained artifact claims it) |
| `-32109` | `PI_MESH_RUN_CONTROL_UNAVAILABLE` | Run control unavailable: no inbox, closed inbox, an unrecognised **per-run** shape, a terminal steer, or an installed version outside the pin |
| `-32110` | `PI_MESH_CONFIDENTIAL_REQUIRED` | Owner queue operations, interactive decisions, workspace selection/creation, empty interactive start and interactive resume require a confidential transport (TLS or loopback) |
| `-32111` | `PI_MESH_DECISION_UNKNOWN` | Decision handle unknown, expired, retired, or bound to a different job |
| `-32112` | `PI_MESH_DECISION_ALREADY_RESOLVED` | Decision handle already answered/cancelled (race or duplicate answer) |
| `-32113` | `PI_MESH_SESSION_NOT_BUSY` | `session.enqueue` found Pi was not streaming and sent no prompt |

The two run-control refusals are deliberately different. `-32004` is the
machine-level requirement refusal: no recognised run layout exists at all,
so the skill is not served (and not advertised) on this machine. `-32109`
is the per-run refusal: the layout exists, but this run cannot be
controlled (its inbox is missing or closed, its shape is unrecognised, it
is terminal and steering was asked, or the installed pi-subagents version
is outside the pinned release line). An ambiguous `run_id` (two retained
artifacts claim it) is `-32602`, never resolved by picking one; status or
inbox I/O failures are `-32603`.

Two conditions are deliberately **not** error codes:

| Condition | Represented as |
|---|---|
| Handoff rejected | A2A task state `TASK_STATE_REJECTED` |
| Peer unreachable | A transport failure (timeout or connection error) |

Representing either as a JSON-RPC error would give one condition two
representations and would conflate "the call failed" with "the call
succeeded and reported a negative outcome".

Standard JSON-RPC 2.0 errors (`-32600`-`-32699`) are used as the
specification defines them and are not redefined here.

### Explicit reply (ADR 0044)

- The optional owner action requests one reply for a new exact Roam chat.
  `intercom.return` is local only, on the same authenticated actual-loopback
  boundary as claim, never a remote skill. Its `endpoint_id`, `instance_id`,
  `peer_id` and `destination` identify a current local export and the expected
  remote peer and exact Roam endpoint. The response is `{return_ticket}`.
- An offer includes that UUID as `return_ticket` in `intercom.send`. Only the
  remote mTLS binding accepts routing, and only between exact Roam endpoints.
  The ticket passes in the authenticated claim, not the broker notification.
  On successful placement the receiving plugin keeps up to eight recent
  opaque owner selections per participation. A selection is not the ticket.
- On that same authenticated peer's reverse mTLS connection, `intercom.list`
  with `return_ticket` and `responding_endpoint` must yield `return_verified:
  true` and exactly one live source row or fail. Never infer the address from
  an unfiltered response. Check again at reply time. The owner submits fresh
  text and the plugin adds `in_reply_to` (the ticket) and `responding_endpoint`
  to the exact reverse `intercom.send`, never another offer. No automatic reply.
- Recheck source generation and peer before consuming once at admission. A
  ticket lasts up to ten minutes, in memory only, with at most 128 per agent.
  Lost, withheld or stale proof is not a reason to resend. No other change to
  sender grants, admission, acceptance or terminal chat.

### Isolated Overseer read profile (ADR 0047)

No LAN card, mDNS or M6 method added. An independent observer TLS binding
allows the same two-step handshake (both steps on the same profile), and
only authenticated A2A `message/send` for `roam.observe` with `{}`. Return
`{observations: [{session, endpoint, ageMs, report}]}` only for current exact
shared exports. No stream. The ordinary listener and M6 refuse this method.

`roam.report` requires the existing authenticated local presence boundary,
observer configuration, `endpoint_id`, `instance_id` and a `report`. Return
`{published:true}` on success. A report contains `main` (decimal conversation
ID), `worker` (starting, running, stopping, failed, not running or unknown),
`runs` (up to 64 distinct `{id, activity, started, state}` records, decimal
conversation ID, epoch milliseconds or zero if unknown, busy/idle/stopped/failed).
Reject extra report fields. Hold at most 128 latest projections in memory,
expire at 15 seconds or sooner on withdrawal. Read age is time since agent
receipt, not evidence of activity. The plugin checks host, exact endpoint
and workspace against the current roster before display. No control grant.

### Isolated preauthorized delegation (ADR 0050, M7.2 experiment only)

Off by default. Only `AgentServerOptions.roamDelegation: { tls, place }` can
add this separate operator-pinned native mTLS listener. It uses the same
certificate and swarm-proof rules as the M6 TLS binding, with its own
configured endpoint and exact profile: a hello can only be verified on the
same binding. It is remote even on loopback. No card, discovery, CLI or
environment enablement, dashboard, paired credential, identity fallback,
plaintext, aliases, streaming, or task methods. M6 and the observer do not
serve this skill; their existing surfaces are unchanged.

- `POST /handshake`, `POST /handshake/verify`, and authenticated `POST /`
  are the only routes. Send A2A `message/send` for `roam.delegate` with one
  skill data part and no options, extra parts, or metadata. The input is
  **exactly** `{ delegation_id, attempt_id }`, both canonical lowercase UUIDs.
  The authenticated pinned peer is the principal. No prompt, path, model,
  tools, origin override or callback is accepted.
- `roam.delegate` is a gated execution skill and is never advertised. Wrong
  RPC profile, principal or proof is `-32100`; invalid input is `-32602`.
  The same execution gate used by ordinary skills can refuse before dispatch
  with `-32102`. The destination-local `place(peerId, request, recheck)`
  receives only the original authenticated peer, exact tuple and a synchronous
  callback. The agent calls `recheck` immediately before invoking `place`.
  The adapter must call it again at the actual worker claim before user code;
  it throws if the original grant is lost or the listener is closed.
- Independently of the agent gate, the destination operator must preinstall
  a one-attempt approval tied to that peer, tuple, exact project, machine,
  folder, model and a fresh private Roam session. The adapter verifies and
  consumes it once, refuses every mismatch or replay, persists the reservation
  before starting, and fences every start and recovery per [ADR 0049](adr/0049-isolated-roam-start-fence.md).
  Chat, presence and observation give no grant. No attempt storage is added
  to the agent.
- The A2A response's data result is exactly
  `{ delegation_id, attempt_id, session_id, submission_id }`: echoed tuple,
  destination's canonical lowercase session UUID and a positive safe decimal
  Durable submission ID string (no leading zeros). Only verified acceptance
  may bind the origin. A throw or invalid reply after dispatch returns `-32603`
  with unknown acceptance, not proof nothing started. A missing reply is also
  unknown. Never retry, resend, or fall back on uncertainty. Acceptance is not
  evidence of worker start or outcome. No transcript, approval, outcome,
  steer or stop is available through this placement method.

### Passive attempt read (ADR 0052, isolated experiment only)

Only an additional `roamDelegation.readOutcome(peerId, request, recheck)`
adapter enables `roam.outcome` on the ADR 0050 binding. Same exact A2A
`message/send` envelope and binding checks. Input is exactly the four acceptance
fields above. No partial search or recovery of an uncertain placement. No
read method on M6, observer, ordinary loopback, dashboard or discovery.

The adapter must independently check a current, revocable read grant for
the authenticated original principal and the entire tuple, the terminal fence
and the exact durable projection before release. It must not acquire worker
demand. Return `{projection, authorizeRelease}` locally; the synchronous
release callback must still confirm the same active grant generation and no
terminal withdrawal after validation. It is never serialized. The agent
rechecks the original binding and principal, not the
execution grant. Fresh signed reads are idempotent and do not consume or
renew permission. Wrong profile or no adapter: `-32100`; invalid arguments:
`-32602`; missing, denied or inconsistent projection: `-32004` unavailable.

Result: exact echoed acceptance plus `revision` (positive safe integer) and
`outcome` (`{kind: "completed"}`, `{kind: "failed"}` or
`{kind: "input-required", request_id}` with a canonical lowercase UUID).
No transcript or private errors. Revalidate at the origin before reconciling
against the authenticated peer and stored binding. Read does not place work,
continue an origin, or grant decision authority.

### Isolated held-turn and terminal controls (ADR 0055)

On the ADR 0050 binding only, inject `roamDelegation.controls` keyed by
exact skill name. Each optional callback receives `(peerId, request, recheck)`.
No CLI or production activation. Same `message/send` envelope as above;
input is exactly `{delegation_id, attempt_id, session_id, submission_id}`.
No message text, paths, options, or other selectors. The response is the
same four fields plus only `state`, validated against the request and skill:

- `roam.steer`: `steered` after verifying the predetermined correction and
  original submission share an answer. Requires the execution gate.
- `roam.abort`: `aborted` after confirming the held submission's cancellation.
- `roam.stop`: `fenced` after irreversible terminal fencing if exit remains
  uncertain, or `exit-confirmed` after checking worker exit.

Each requires independent one-use authorization for that operation, original
principal and exact acceptance. Recheck transport and current authority at
consumption, inside the fence transaction for stop. A fresh approved stop is
idempotent. Turn controls require the original live held route, not a new
worker. Neither reducing operation requires spawn permission. Profile or
adapter unavailable: `-32100`; invalid arguments: `-32602`; execution gate
closed: `-32102`. After adapter dispatch, failure or unverifiable evidence:
`-32603` unknown, never automatically retry. No outcome or decision authority
follows from an action receipt.

### Isolated held confirmation (ADR 0058)

Only `roamDelegation.confirm(peerId, request, recheck)` enables `roam.confirm`
on the pinned delegation `message/send` binding. Exact ADR 0052 acceptance
tuple plus `handle` (canonical lowercase UUID) and `answer` (boolean, no
default). A separately granted live tool handle, not a settled `request_id`,
is privately supplied by the trial operator. Recheck the authenticated origin,
execution gate and one-use boolean grant at reservation. Check expiry again
at application. Only verified settlement returns the four acceptance fields
and `state: "confirmed"` for either choice. No echoed choice, handle or text.
As in ADR 0055: `-32100` unavailable profile/adapter, `-32602` invalid input,
`-32102` execution denied, `-32603` unknown after dispatch; never resend an
uncertain answer. No remote pending listing or production permission changes.

### Observer source time (ADR 0061)

`roam.report` optionally adds `observedAt` beside `report` (positive safe
integer epoch milliseconds ≤ 8640000000000000). The exact v1 report shape
and `{}` observer response above stay unchanged. `roam.observe` also accepts
exactly `{version:2}` and returns `{version:2, observations:[...]}`. Rows
have the v1 fields and optional `observedAt` from publication. Absence means
no source clock evidence. Only `-32602` on the versioned read permits one
freshly signed v1 read, never a fallback for malformed results or refused
authority. No new method or advertisement. The receiver uses monotonic age
for expiry, source time for snapshot advisories and neither for outcomes.

### Isolated held evidence (ADRs 0064–0065)

Optional `roam.pending` is only `message/send` on the injected delegation
profile, with the exact four-field ADR 0052 acceptance as input. On a fresh
independent observer grant and current positive held evidence, return just
that tuple plus `state: "confirmation-pending"`. This is a point-in-time
observation, not a handle or authorization. Never include a question, choice,
expiry, marker, caller-selected field or decision ID. Unavailable or stale
evidence, denied grant or invalid projection yields `-32004` without
indicating absence. Wrong profile, omitted adapter and malformed input use
the ADR 0052 refusals. No worker demand, durable projection, implicit read
of outcomes, execution permission, automatic answer, retry or advertisement.

### One-shot outcome observation (ADR 0072, isolated experiment only)

Optional `roamDelegation.awaitOutcome(peerId, request, recheck, signal)`
enables `roam.awaitOutcome` only on the dedicated injected delegation binding.
Exact ADR 0052 `message/send`, four-field input, validated revision and
outcome result, principal and release checks. No extra fields or options.
`signal` is a local AbortSignal, never serialized. Adapter result is the
same local `{projection, authorizeRelease}` as `readOutcome`. No streams,
callbacks, polling, visibility on other bindings, advertisement or worker
demand. `roam.outcome` remains an independent immediate read.

One in-flight wait per isolated agent; 2500 ms maximum, cancelled on
connection loss or shutdown. An occupied slot, deadline, denied or lost
grant, inconsistent or missing result returns `-32004` (`Roam outcome
unavailable`) when connected. Wrong binding or absent adapter: `-32100`;
malformed arguments: `-32602`. No automatic rearm or retry. A result is
observation only: require fresh authorized reconciliation before continuation.

### Passive settlement review (ADR 0074, isolated experiment only)

Optional `roamDelegation.readReview(peerId, request, recheck)` enables
`roam.review` only on the dedicated injected delegation binding. Exact ADR
0052 `message/send` envelope and four-field acceptance input. Require an
independent current review grant and ADR 0073 positive evidence. Local
`{projection, authorizeRelease}` only; verify the exact tuple and recheck
principal, binding and grant through release. Return only that acceptance
plus `state: "needs-review"`. Wrong binding or absent adapter: `-32100`;
malformed input: `-32602`; unavailable or invalid evidence: `-32004`
(`Roam review unavailable`). No inference from absence. Not an outcome,
notification, trigger, control or fallback. No worker demand or advertisement.
