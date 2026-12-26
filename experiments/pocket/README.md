# Pi Pocket mesh provider (M3 adapter proof)

**Local prototype only.** Requires a companion external-session backend in the sibling `pi-pocket` checkout. Stock Pocket does not load this provider. Build mesh with `pnpm -r build`, choose one mode below, and set `PI_POCKET_EXTERNAL_PROVIDER` to the absolute path of this directory's `provider.mjs` in the Pocket server environment. Use disposable loopback test agents and isolated Pocket data. Do not mount a production agent's credential store into Pocket.

## Artemis verification, 2026-12-25

With `prototype/external-session-provider` commit `99a4660` on upstream `789f3ba`, a real Pi job started before Pocket. The native Sessions list and conversation displayed its earlier reply. Chromium observed incremental assistant text, and the Galaxy Note10 Lite sent `M3-NOTE10-OK` through the native composer over USB forwarding. After restarting Pocket the phone received `M3-RECONNECTED`. Signed agent history confirmed both answers; the same single job, session and Pi PID remained running. The first prototype replayed a prior answer; the stream boundary below and authoritative end-of-turn refresh address that failure.

This does not prove upstream acceptance, production pairing, steering during a busy turn, restart mid-stream, M2 prompts in Pocket, or cross-host deployment. Stop in that Pocket build cancels the subscription, not the remote job. The provider now exposes explicit abort and decision methods; the original demonstration did not exercise them. Text and timestamp matching are replay filters, not proof of authorship. Test with only one writer. Apollo/Portainer is a possible future host, not a deployment target for this loopback proof.

Server-only ESM provider for a single pinned job or explicitly configured nodes.
It never runs in a browser and never returns credentials. Relative imports of
the built pi-mesh clients:

- `../../packages/control-plane/dist/client.js`
  (`callAgent`, `streamAgent`)
- `../../packages/agent/dist/control-credentials.js`
  (`loadControlCredentials`)

## Provider interface

Default export object:

- `list()` -> `[{ id, title, cwd }]` — one pinned session in legacy mode;
  unambiguous running jobs across the configured nodes in multi-node mode.
  The optional lifecycle ledger below extends these rows and retains stopped
  conversations.
- `models(id)` -> `{ current: Model | null, models: Model[] }`, where `Model`
  is `{ provider, id, name? }`. Reads `session.status` and `session.models`
  for the same live `job_id`, never the pre-spawn catalog. No model headers,
  credentials, endpoints or other Pi configuration are returned.
- `setModel(id, { provider, id })` -> `{ current: Model }` — requires an exact
  pair from that job's fresh catalog. Calls gated `session.set_model` once,
  then confirms the pair with a fresh `session.status` on that job. A lost
  acknowledgement or unconfirmed status means unknown outcome: re-read
  `models` rather than replaying the write. Choosing a provider affects where
  prompts are sent and billed ([ADR 0017](../../docs/adr/0017-model-and-command-surface.md)).
- `history(id)` -> `[{ role: "user"|"assistant", text, timestamp, error? }]` — unix ms;
  durable `session.read` entries bounded to 200 user/assistant messages,
  4000 chars per message. A final assistant `stopReason: "error"` is shown as
  `{ role: "assistant", text: "", timestamp, error: string }`. Later attempts
  before the next user message supersede failed attempts. Error labels use
  fixed categories (including DNS, rate limit and authentication), never raw
  diagnostics or failed message content. Only known public provider hosts can
  appear in DNS labels. Tool results, thinking, system and non-text parts are
  excluded. A live job can report a UUID before Pi creates its transcript.
  Only `-32101` with `Unknown session id: <that UUID>` is treated as empty
  history and an empty pre-send tail. This cannot distinguish a missing or
  deleted transcript from one that has not been written yet.
- `send(id, text)` -> `void` — records the pre-send durable tail timestamp
  (`session.read`) as an in-memory per-session send anchor, then calls
  `session.steer` exactly once for the pinned `job_id`; no retry, no fallback,
  no spawn. A failed steer clears the anchor.
- `queue(id)` -> `{ busy: boolean, steering: string[], followUp: string[], revision?: number }` —
  reads `session.queue` for the pinned live job. This is a point-in-time
  snapshot of Pi's streaming flag and pending text, not transcript history.
  Optional `revision` counts settlements for this job; refresh history when
  it changes at idle, even if no busy state was observed. Older agents omit it.
  Re-read after enqueue and on reconnect. An unavailable or inconsistent
  snapshot is an error, not an empty queue.
- `backgroundQueue: true` opts into Pocket’s owner-only completion marks and
  **Pi finished** notifications for already listed, unarchived sessions. The
  same signed queue reads run even without an open tab. First observations
  are silent, older agents without revisions cannot signal completions, and
  the alert contains no transcript, project or machine name.
- `enqueue(id, mode, message)` -> `{ disposition: "queued" | "started" | "handled" }`
  sends one `session.enqueue` for that job. Use `"steer"` to redirect ongoing
  work or `"followUp"` for input after it. Text must be nonblank and at most
  4096 UTF-8 bytes. The daemon refuses an idle precheck (`-32113`), but Pi can
  become idle and start a run before submission. `handled` means an extension
  consumed the input; `queued` does not prove delivery. No disposition opens a
  new stream or replaces the original `send` anchor. Check queue and history
  for a racing start or unknown outcome; never retry automatically or fall
  back to `send`. No queue cancellation or clearing is supported.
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
  terminal `{ type: "end" }` or `{ type: "error", message }`. Refresh history
  after **either** terminal event. Signed `session.stream` text deltas are live;
  only Pi's `agent_settled` ends automatic work. Even `agent_end` with
  `willRetry: false` can precede another run. Deltas from queued turns share
  the same live view; refresh `history(id)` for the separate user and assistant
  messages. A final failure uses the same safe label as history. If the last
  observed user received no streamed text, the provider checks the final
  assistant message, then that exact user text and timestamp in `session.read`;
  a still-empty result reports an error instead of silently succeeding.
  Durable `source: "file"` stream replay and wrong-job/session events are refused.
  The job's live ring replays older turns, so no delta or `end` is emitted until
  a live user `message_start` matches the sent text AND carries a Pi timestamp
  strictly after the pre-send durable tail (both timestamps come from Pi, so no
  host clock is compared). Older identical text, missing timestamps, stale
  `turn_end`/`agent_settled`, a mismatched post-baseline user message, a
  post-baseline assistant turn without the anchor, a closed/anchorless stream
  and any stream with no recorded send anchor all fail loudly rather than
  replaying or hanging.

### Workspace methods (multi-node only)

- `workspaces()` -> `{ nodes: [{ id, name, online?: boolean }] }` lists all
  configured destinations in order, even when none is reachable. This provider
  sets `online` from a fresh signed `process.list`: an empty listing counts as
  online; a timeout, unavailable credential or refused listing does not. This
  is a snapshot, not an execution grant. Pass the exact node `id` below.
- `directories(node, path?)` -> `{ directories: [{ name, path }] }` calls
  `workspace.list` with `{}` for roots or `{ path }` for one directory level.
- `createDirectory(node, parent, name)` -> `{ directory: { name, path } }`
  calls `workspace.create` once for one new child. It never starts Pi.
- `startSession(node, path)` -> `{ id, title, cwd }` calls `process.spawn`
  once with `{ project: path, cwd: path, interactive: true }`, **no prompt**.
  It confirms the returned job and Pi session against that node's fresh
  `process.list` and requires the reported cwd to match the selected path.
  The first explicit `send` starts the first turn. Use a daemon supporting
  promptless interactive spawn; an older daemon's refusal is not retried.

Use the canonical absolute paths returned by the daemon. Never supply local
Pocket paths or configure roots in Pocket. Each agent needs an explicit
`PI_MESH_WORKSPACE`, the paired control's execution grant and the workspace
skills ([ADR 0027](../../docs/adr/0027-workspace-selection.md)). Authorization
and containment are enforced by the agent, not by a cached listing or bookmark.
This does not sandbox Pi. If an acknowledgement is lost or the reported job
cannot be confirmed, check the directory or job listing before another attempt;
the provider never retries a write or guesses which job started.

## Multi-node environment (opt-in)

Set `POCKET_MESH_NODES` in the **server** environment to a nonempty JSON array:

```json
[
  {
    "id": "11111111-1111-4111-8111-111111111111",
    "name": "Node A",
    "host": "127.0.0.1",
    "port": 7330,
    "controlId": "44444444-4444-4444-8444-444444444444",
    "credentialsPath": "/tmp/pocket-test-a/.pi-mesh/control-credentials.json"
  },
  {
    "id": "22222222-2222-4222-8222-222222222222",
    "name": "Node B",
    "host": "127.0.0.1",
    "port": 7331,
    "controlId": "55555555-5555-4555-8555-555555555555",
    "credentialsPath": "/tmp/pocket-test-b/.pi-mesh/control-credentials.json"
  }
]
```

All fields are required. `id` is the unique target agent peer id, `name` a
label, `host` a trusted literal loopback IP, `port` a number and `controlId`
the exact paired principal in that agent's isolated absolute credential file.
Protect each file (0600) and its parent directory. No discovery, redirects,
inline keys or browser-provided endpoints. A present variable replaces the
legacy pins entirely; an invalid configuration never falls back to them.

**This broadens access** from one pinned job to all unambiguous running jobs
visible to the corresponding control in `process.list`, including those visible
through a presence lease. Pocket must restrict access to trusted viewers. All
live operations, including decisions, recheck the selected running job. Session
ids are opaque, deterministic lookup keys scoped to agent, control, job and Pi
session, not credentials. They survive a Pocket restart or reordering the
nodes, changing a label or moving a forward, not replacing the job.

`list()` and `workspaces()` each probe up to four nodes concurrently with a
one-second network timeout per multi-node `process.list`. `list()` omits
unavailable nodes and fails if none responds successfully. A conversation
checks only its configured node, without waiting for other nodes or falling
back to another node or local Pi. After a disconnect, restore the forward and
refresh. Never replay a write whose outcome is unknown.

### Lifecycle ledger (optional, multi-node only)

Set `POCKET_MESH_LIFECYCLE_DIR` to the absolute path of an **existing private
server directory** (owned by the Pocket service user, mode `0700`, not a
symlink). Keep it across Pocket restarts and use only one Pocket server per
directory. Leave it unset for the live-only provider. Keep `lifecycle.mjs`
next to `provider.mjs`.

The first signed observation of a unique running job, including an already
running job or a confirmed empty start, records its job ID, Pi session UUID,
cwd and archive bit. One private (`0600`) JSON file per agent/control scope
is published by atomic rename. No transcript, title, prompt, decision, queue
text or credential is stored. Paths are still sensitive. A damaged or
insecure ledger is refused, not reset. No history is imported from
`session.list`: it only checks for a unique saved UUID and matching cwd.
Listing and resuming use `session.read` for matching stopped records to check
for a saved message; a header alone is insufficient. These reads can make
listing slower with many stopped conversations or large transcripts.

- `list()` and confirmed starts return `{ id, title, cwd, archived, state,
  resumable }`. `state` is `"running"` or `"stopped"`. Archive does not hide
  a row from this API. A stopped row retains the last opaque job ID and uses
  the node name and cwd as its title. A replacement gets a new ID, not a
  second row. The archive flag follows the Pi session within that scope.
- `archive(id, boolean)` changes Pocket metadata only. Pass `false` to
  restore. It does not abort, stop or resume anything.
- `stop(id)` calls `process.stop` for the exact running job, never
  `session.abort`. Success requires an exited acknowledgement and fresh
  matching `process.list` evidence; an already confirmed exit is a no-op.
  A missing job alone cannot confirm a stop. A stale ID cannot stop a
  replacement.
- `history(id)` still uses signed `session.read` after stop or daemon restart.
  A job stopped before its first transcript was written has empty history
  and `resumable: false`. Duplicate or mismatched saved files are refused.
- `resume(id, { acknowledgeConcurrentWriters: true })` returns the **new**
  running session row. Use its ID for subsequent operations. The adapter sends
  one gated `session.resume` with the saved `session_id`,
  `acknowledge_concurrent_writers: true` and `interactive: true`, no prompt or
  path. Use a daemon that supports interactive resume. A fresh listing must
  confirm the new job, same session and same cwd. Capacity refusal is
  `SESSION_LIMIT`; a lost or unconfirmed reply is not retried. Refresh the
  list to reconcile.

`stopped` means no visible active job in a successful signed inventory,
**not** proof that every writer has exited. Offline nodes and ambiguous live
jobs are omitted, not converted to stopped rows. `resumable` is a saved-file
check, not an execution grant. Before **each** resume, warn the operator that
another Pi writer can corrupt the file or lose history. Require explicit
confirmation that all other writers are closed; otherwise do not resume
([ADR 0019](../../docs/adr/0019-resume-session-writer-safety.md)).

### Loopback SSH forwards

Pair each disposable agent independently and use its own isolated credential
file **on the Pocket server**. Keep the agent peer id and paired control id
from that pairing; neither the SSH host nor the local port identifies a job.
For example, with each agent listening on its own `127.0.0.1:7330`, run these
in separate terminals on the Pocket server using verified SSH host keys:

```sh
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:7330:127.0.0.1:7330 node-a
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:7331:127.0.0.1:7330 node-b
```

Use the **local** ports in `POCKET_MESH_NODES` as above. Keep both ends on
loopback; do not expose the listeners or forward a production credential store.
SSH secures the link, not the Pocket user interface or a compromised endpoint.

## Legacy pinned environment (omit `POCKET_MESH_NODES`)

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
- For queue inspection and steering during work, use a daemon supporting
  `session.queue` and `session.enqueue` ([ADR 0028](../../docs/adr/0028-owner-session-queue.md)).
  Both require the execution grant, loopback here and the exact paired control
  that owns the job. A visible job is not necessarily owned by this control.
  Use Pi with RPC queue updates, prompt dispositions and `agent_settled`
  (Pi 1.3.0). Pending input is private; never log queue contents.
- For questions, use `startSession` in multi-node mode or start the job
  outside Pocket with `process.spawn` and `interactive: true` using that
  same paired control. `session.decisions` and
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

Rebuild the agent after changing its skills. The tests use real loopback
`HttpAgentServer` instances, signed control credentials, temporary workspaces
and `JobManager` with a fixture Pi job handle. They verify the exact browse,
create and promptless start requests, fresh job confirmation, first send,
closed gates and lost acknowledgements alongside multi-node chat, bounded
probes, disconnect and recovery, misdirected forwards, job-bound
model selection and readback, owner queue snapshots and enqueue dispositions,
automatic follow-ups through settlement and durable refresh, retries, sanitized
terminal errors, owner decisions, delegate filtering and ungated abort.
Lifecycle tests also exercise metadata isolation, daemon and provider reload,
empty starts, exact stop, resume identity, stale IDs and uncertain writes.
