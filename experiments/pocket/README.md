# Pi Pocket mesh provider (M3 adapter proof)

**Local prototype only.** Requires the companion `prototype/external-session-provider` branch in the sibling `pi-pocket` checkout, commit `99a4660` on upstream `789f3ba`. Stock Pocket does not load this provider. Build mesh with `pnpm -r build`, set the variables below, and set `PI_POCKET_EXTERNAL_PROVIDER` to the absolute path of this directory's `provider.mjs` in the Pocket server environment. Use a disposable loopback test agent and isolated Pocket data. Do not mount a production agent's credential store into Pocket.

## Artemis verification, 2026-12-25

A real Pi job started before Pocket. The native Sessions list and conversation displayed its earlier reply. Chromium observed incremental assistant text, and the Galaxy Note10 Lite sent `M3-NOTE10-OK` through the native composer over USB forwarding. After restarting Pocket the phone received `M3-RECONNECTED`. Signed agent history confirmed both answers; the same single job, session and Pi PID remained running. The first prototype replayed a prior answer; the stream boundary below and authoritative end-of-turn refresh address that failure.

This does not prove upstream acceptance, production pairing, steering during a busy turn, restart mid-stream, M2 prompts in Pocket, or cross-host deployment. Stop currently cancels the subscription, not the remote job. Text and timestamp matching are replay filters, not proof of authorship. Test with only one writer. Apollo/Portainer is a possible future host, not a deployment target for this loopback proof.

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
session JSONL under an isolated temp HOME, and asserts list/history/send/stream
and every refusal clause.
