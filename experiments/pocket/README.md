# Pi Pocket mesh provider (M3 adapter proof)

**Local prototype only.** Requires the companion `prototype/external-session-provider` branch in the sibling `pi-pocket` checkout, commit `99a4660` on upstream `789f3ba`. Stock Pocket does not load this provider. Build mesh with `pnpm -r build`, set the variables below, and set `PI_POCKET_EXTERNAL_PROVIDER` to the absolute path of this directory's `provider.mjs` in the Pocket server environment. Use a disposable loopback test agent and isolated Pocket data. Do not mount a production agent's credential store into Pocket.

## Artemis verification, 2026-12-25

A real Pi job started before Pocket. The native Sessions list and conversation displayed its earlier reply. Chromium observed incremental assistant text, and the Galaxy Note10 Lite sent `M3-NOTE10-OK` through the native composer over USB forwarding. After restarting Pocket the phone received `M3-RECONNECTED`. Signed agent history confirmed both answers; the same single job, session and Pi PID remained running. The first prototype replayed a prior answer; the stream boundary below and authoritative end-of-turn refresh address that failure.

This does not prove upstream acceptance, production pairing, steering during a busy turn, restart mid-stream, M2 prompts in Pocket, or cross-host deployment. Stop in that Pocket build cancels the subscription, not the remote job. The provider now exposes explicit abort and decision methods; the original demonstration did not exercise them. Text and timestamp matching are replay filters, not proof of authorship. Test with only one writer. Apollo/Portainer is a possible future host, not a deployment target for this loopback proof.

Server-only ESM provider for ONE existing mesh job, loaded by the Pocket server.
It never runs in a browser and never returns credentials. Relative imports of
the built pi-mesh clients:

- `../../packages/control-plane/dist/client.js`
  (`callAgent`, `streamAgent`)
- `../../packages/agent/dist/control-credentials.js`
  (`loadControlCredentials`)

## Provider interface

Default export object:

- `list()` -> `[{ id, title, cwd }]` — exactly one entry for the pinned session.
- `history(id)` -> `[{ role: "user"|"assistant", text, timestamp }]` — unix ms;
  durable `session.read` entries bounded to 200 user/assistant text messages,
  4000 chars per message. Tool results, thinking, system and non-text parts are
  excluded.
- `send(id, text)` -> `void` — records the pre-send durable tail timestamp
  (`session.read`) as an in-memory per-session send anchor, then calls
  `session.steer` exactly once for the pinned `job_id`; no retry, no fallback,
  no spawn. A failed steer clears the anchor.
- `decisions(id)` -> `{ decisions, receipts }` — reads `session.decisions` for
  the pinned job. Only pending, answerable **owner** items are shown. Receipts
  show this paired owner's actions or daemon retirements, never a delegate's
  actions. Re-read on reconnect: Pocket stores no pending state or answers.
- `answer(id, handle, answer)` -> `{ receipt }` — rechecks the live job and
  owner view before one `session.decision.respond`. Use `{ kind: "choice",
  value }` for an exact advertised select option, `{ kind: "text", value }`
  for input (≤4096 UTF-8 bytes), `{ kind: "confirm", value: true | false }`
  for explicit confirmation, or `{ kind: "cancel" }` for any dialog. No chat
  conversion, default approval, delegation or grant management. Display the
  pinned node, job and exact question as untrusted text; do not log answers.
  A missing or malformed acknowledgement triggers one receipt read for the
  same job and handle, never another write. No matching receipt means unknown
  outcome. A receipt records what happened to the handle, not which device
  won a race or whether Pi consumed the answer (`pi_acknowledged: false`).
  Never replay an unknown outcome or `write_uncertain`.
- `abort(id)` -> `void` — checks the pinned live job and calls `session.abort`
  once, independently of the decisions gate. This interrupts the current
  work and retires pending dialogs; it does not stop the Pi process.
- `stream(id, signal)` -> async generator of `{ type: "delta", text }` and one
  `{ type: "end" }` per turn — authenticated `session.stream` via `streamAgent`,
  filtering only `source: "live"` `message_update` / `text_delta` events.
  Durable `source: "file"` replay and wrong-job/session events are refused.
  The job's live ring replays older turns, so no delta or `end` is emitted until
  a live user `message_start` matches the sent text AND carries a Pi timestamp
  strictly after the pre-send durable tail (both timestamps come from Pi, so no
  host clock is compared). Older identical text, missing timestamps, stale
  `turn_end`/`agent_settled`, a mismatched post-baseline user message, a
  post-baseline assistant turn without the anchor, a closed/anchorless stream
  and any stream with no recorded send anchor all fail loudly rather than
  replaying or hanging.

## Required environment (explicit; no discovery/defaults)

| Variable | Value |
|---|---|
| `POCKET_MESH_HOST` | literal loopback IP only: `127.x.x.x` or `::1` (no hostnames) |
| `POCKET_MESH_PORT` | pinned literal port `1..65535` |
| `POCKET_MESH_PEER_ID` | target agent peer id |
| `POCKET_MESH_JOB_ID` | one existing running job id |
| `POCKET_MESH_SESSION_ID` | that job's plain-UUID session id |
| `POCKET_MESH_HOME` | isolated test HOME; auth file is `$POCKET_MESH_HOME/.pi-mesh/control-credentials.json` |
| `POCKET_MESH_CONTROL_ID` | optional; selects one entry when the file has multiple credentials |

Production `HOME`/credentials are refused. `POCKET_MESH_CONTROL_CREDENTIALS` may
replace `POCKET_MESH_HOME` with an explicit absolute credentials-file path
(still refused if under the production home).

## Agent-side prerequisites for the real proof

- The isolated credentials file must hold the paired control
  `{ controlId, credential, pairedAt }` the agent accepts.
- The pinned job must be visible to that control principal in `process.list`
  (job created by that exact paired control id, or an active session presence
  lease) and `state === "running"` with `session_id === POCKET_MESH_SESSION_ID`.
- The agent must allow that control id to execute for `session.steer`
  (`--allow-execution <controlId>` or `PI_MESH_ALLOW_SPAWN`), and expose
  `process.list`, `session.read`, `session.stream`, `session.steer` on its
  existing listener.
- For questions, start the job outside Pocket with `process.spawn` and
  `interactive: true` using that same paired control. `session.decisions` and
  `session.decision.respond` require the execution grant and loopback here.
  A presence lease alone does not grant decision authority. `session.abort`
  remains available with execution disabled. Pocket must separately restrict
  viewer access; the provider authenticates one control, not individual users.
  See [ADR 0026](../../docs/adr/0026-interactive-job-decisions.md).
- No fallback path exists: unreachable agent, non-live replay, ambiguous
  session, wrong job/session, missing credential or closed execution gate all
  fail loudly.

## Tests (no installs, no network beyond loopback, no Pi spawn)

```sh
cd experiments/pocket
node --test provider.test.mjs
```

The test harness starts the real built `HttpAgentServer` on loopback with a
fixture `JobManager`/job handle, real signed control-credential auth, a fixture
session JSONL under an isolated temp HOME, and exercises list/history/send/stream,
owner decisions, delegate filtering, lost acknowledgements and ungated abort.
