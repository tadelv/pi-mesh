# Overseer

One pi session watching — and steering — every other pi session and subagent run
on the machine, in any project folder.

## Two planes

**Observe (no dependencies).** Reads the evidence every pi process already writes:

- `~/.pi/agent/sessions/--<munged-cwd>--/<iso>_<uuid>.jsonl` — every session transcript
- `<tmp>/pi-subagents-<scope>/async-subagent-runs/<runId>/status.json` — every subagent run

Runs are joined to their parent session via `status.json.sessionId`. A session is
"live" when its transcript was written in the last 2 minutes. A run's
liveness is tri-state - `alive | dead | unknown` with its evidence
(reason, probe time) - from `@pi-mesh/runs` (ADR 0021 decision 1): a
successful probe proves a process exists, never that it is this run's
runner; EPERM is `unknown`, a Linux zombie is `dead`. A run counts as
live only when its state is active (`queued/running/paused`) _and_ its
probe came back `alive`; anything else is still listed, with its reason
shown (`◐ unknown(permission-denied)`).

**Control.** `steer` / `stop` / `interrupt` a run by id:

- If this session **owns** the run → executes the pi-subagents RPC locally.
- Otherwise → broadcasts an `overseer/v1` command over pi-intercom's extension bus.
  The owning session receives it and executes the RPC in **its** process.

Ownership matters because pi-subagents' RPC is ownership-scoped: only the session
whose branch spawned a run may control it. The target key is exactly pi-subagents'
own identity (`getSessionFile() ?? getSessionId()`), so keys always match.

pi-intercom is optional. Without it the overseer still observes everything and
controls its own runs; cross-window control goes quiet.

## Surfaces

- **`/overseer`** — live panel: control status, findings, live runs, sessions.
- **`/mesh`** — local outbound opt-out for the current Pi session: `on | off | status`.
  Enabled by default; `off` makes the `mesh` tool refuse every action before any
  credential load or request. State is process-local and resets to enabled when
  the Pi session changes. Local Intercom, historical reads and daemon emergency
  controls are unaffected; this is a collaboration setting, not a sandbox.
  `status` also reports the local `session.presence` state.
- **Session presence (M1.3 slice 2, ADR 0024)** — when the extension starts a Pi
  session it registers the actual Pi session id with a fresh per-session
  instance id through the existing authenticated loopback client
  (`session.presence`, local-only), renews every 15 s on an unref'd timer, and
  re-registers when the daemon answers `{ active: false }` (expiry or daemon
  restart). No credentials or swarm key are generated on startup: if pi-mesh is
  not configured the client reports `unavailable` and sends nothing, and a
  daemon that does not support the skill stops renewals with a clear status.
  `/mesh off` turns local participation off immediately and withdraws
  best-effort; if the daemon cannot be reached the status says `unconfirmed`
  (the lease expires within 45 s). `/mesh on` registers again, and session
  switch/shutdown withdraws cleanly. Changes are serialized so a slow reply
  cannot resurrect an opted-out or switched session. Presence is a local
  collaboration signal: it makes no inbound privacy claim and does not filter
  Intercom, jobs or transcripts by itself.

- **`overseer` tool** — actions `summary | runs | sessions | findings | steer | stop | interrupt`.
- **`mesh` tool** — actions
  `peers | models | spawn | jobs | status | abort | handoff | follow | steer | stop`:
  discover peers and their advertised Pi models through the local agent over
  loopback, start a managed job with an explicit `project`, task prompt and
  optional exact `provider` + `model_id` (`process.spawn`, gated there), or hand
  one task to a chosen peer (existing `mesh.handoff`, gated there; `handoff`
  refuses `provider`/`model_id` explicitly before any request). `spawn` and
  `handoff` reject surrounding whitespace in project paths. `spawn` also
  rejects it in provider and model IDs rather than changing the selection. `jobs`
  (`process.list`) verifies the reported working directory and state; `status`
  (`session.status`) reports the chosen job's model and usage; `abort`
  (`session.abort`) aborts a turn and the same job remains steerable once idle.
  Then `session.read`, `session.steer` or `process.stop` on that peer. Reuses the
  agent's authenticated client and adds no wire skill, route or auth. A peer
  must be named explicitly: a spawn or handoff at loopback starts work on this
  machine and says so, and a requested model is never silently dropped.

  When a spawn or handoff reply is missing or invalid after the request was
  sent - including a handoff task that is not `TASK_STATE_WORKING` with
  matching handles or an explicit `TASK_STATE_REJECTED` with an id - the tool
  reports the outcome as **unknown**, never retries and never
  falls back locally. It attempts at most one `process.list` read on the same
  peer and presents the listed jobs only as unattributed candidates; an empty
  or failed read is explicitly not proof nothing started. Coded peer refusals
  (`-32102`, `-32004`, ...) stay distinct refusals with no reconciliation read.
  `/mesh off` also suppresses that follow-up read. Needs the pi-mesh agent
  installed here, otherwise every action refuses.

- **Status line** — `N live · X finding(s) · steer ready`.

## Cross-host cooperation (optional profile)

Use `mesh_chat` for a live conversation and `mesh` for a new, managed job.
A message may start a turn, but its delivery receipt is not a reply. Never
retry an unknown start or send automatically. Example sequence of `mesh` inputs:

```json
{"action":"peers"}
{"action":"handoff","peer":"<regular peer id>","project":"<destination path>","task":"Report the checked-out revision. Do not edit."}
{"action":"follow","peer":"<same peer>","session":"<session id>","preview":true}
{"action":"follow","peer":"<same peer>","session":"<session id>","since":"<cursor>","preview":true}
{"action":"steer","peer":"<same peer>","job":"<job id>","message":"Check the working tree status too."}
{"action":"stop","peer":"<same peer>","job":"<job id>"}
```

`follow` is one read, not a subscription. By default it returns a count and
cursor only. Opting in includes the latest assistant text in the page, up to
4096 Unicode code points, marked untrusted. Use `cursor`, not the preview's
`entryId`, for the next read. A running process, empty page or assistant reply
does not prove task success. Check the actual result separately.

### Install in a trusted profile with a separate chat agent

After building, load **one** profile entry point instead of stacking the full
Overseer and the chat-only extension. From a trusted Pi extension, import
`registerCooperation` from `packages/pi-overseer/cooperation.ts` and call
`registerCooperation(pi, bridge, "pocket")` in the planner or
`registerCooperation(pi, bridge, "regular")` in the regular daemon's worker.
This registers the same mesh tool without enabling local fleet oversight.
The ordinary Overseer entry point still supports local execution.

`bridge` is a deployment dependency, not a new server. Supply the existing
signed chat client's `port`, host table (`machine` is the regular agent ID,
not its chat label), `local()` returning its chat credentials, and
`chat(params, senderSessionId, enabled)` as specified by `ChatBridge`.
The client must validate the configured host and unique live UUID, and check
`enabled()` just before **each** request, especially after recipient lookup.
Do not use a client that ignores the guard. Use the regular daemon's own
loopback port for management; do not inject Pocket's paired credential.
Only configured remote machine IDs discovered by that daemon are eligible.

The Pocket profile registers secondary presence only with the chat service.
The regular worker registers primary presence with both services. The job
owner must support ADR 0024. Do not force a secondary broker via the environment
in this profile. `/mesh` and `/mesh-chat` accept `on`, `off` and `status` and
control both tools together. Opt-out is immediate locally; withdrawal is
best effort. New Pi processes pick up installation changes; old jobs keep
their loaded extensions. No job assignment, automatic forwarding, task
scheduler or phone permission grant is added.

## Rules

Deterministic thresholds in `config.json`:

| rule                     | fires when                                                        |
| ------------------------ | ----------------------------------------------------------------- |
| `run-stale`              | active run, no update for `staleMs`                               |
| `run-long`               | active run older than `maxRuntimeMs`                              |
| `run-budget-usd`         | any run cost > `maxCostUsd`                                       |
| `run-budget-tokens`      | any run tokens > `maxTokens`                                      |
| `session-failure-streak` | trailing `failureStreak` consecutive `failed` runs in one session |

Thresholds are evaluated by `@pi-mesh/runs` - see "Run evidence comes
from `@pi-mesh/runs`" below for the old -> new differences this adoption
introduced.

`rules.action` decides delivery:

- `"notify"` (default) — a message, nothing is touched.
- `"steer"` — sends `autoSteerMessage` to the stalled run.
- `"stop"` — stops the run.

Findings notify once and re-arm only after they clear.

## Configuration

`~/.pi/agent/extensions/overseer/config.json`:

```json
{
  "maxAgeHours": 24,
  "autoSteerMessage": "Overseer: this run looks stalled...",
  "rules": { "action": "notify", "staleMs": 300000, "maxCostUsd": 5 }
}
```

Subagent child sessions load this extension too, so their runs are addressable.
They register for control but skip the scan, notifications, and auto-actions.

## Layout

| file           | role                                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `discovery.ts` | scans sessions + run artifacts (plain `node:fs`, testable)                                                                                        |
| `mesh.ts`      | `mesh` tool: peers/models/spawn/jobs/status/abort/handoff/follow/steer/stop over the agent's client (injectable transport, no listener, no route) |
| `outbound.ts`  | per-session outbound opt-out state and `/mesh` command handling                                                                                   |
| `presence.ts`  | `session.presence` heartbeat client: register/renew/withdraw, bounded and serialized                                                              |
| `rules.ts`     | thresholds → findings                                                                                                                             |
| `control.ts`   | pi-subagents RPC client (steer/stop/interrupt)                                                                                                    |
| `channel.ts`   | pi-intercom `overseer/v1` extension channel                                                                                                       |
| `panel.ts`     | `/overseer` view                                                                                                                                  |
| `format.ts`    | display helpers                                                                                                                                   |
| `index.ts`     | tool, command, lifecycle, rule execution                                                                                                          |

## Adopted into pi-mesh (`packages/pi-overseer`)

This extension is developed here and installed into Pi from a checkout:

```sh
pi install ./packages/pi-overseer
```

Pi loads the TypeScript directly, so the package has no `build` script and no
`dist` output; it stays out of the `tsc -b` project graph. A fresh clone
needs `pnpm -r build` before Pi loads the package, because it now imports
`@pi-mesh/runs` from that package's built `dist`.

```sh
pnpm --filter @pi-mesh/pi-overseer typecheck
pnpm --filter @pi-mesh/pi-overseer lint
pnpm --filter @pi-mesh/pi-overseer test
```

Tested against **Pi 1.3.0** (`@earendil-works/pi-coding-agent` 1.3.0) and
**pi-subagents 0.78.0**. Pi supplies `@earendil-works/pi-coding-agent`,
`@earendil-works/pi-tui` and `typebox` to extensions at runtime (carried as
`peerDependencies`); the same versions are pinned as `devDependencies` so
typecheck and lint work on a machine without Pi installed.

Three adoption-only deviations let the otherwise frozen extension pass this
repository's gates: the `registerTool` call carries explicit type arguments
naming the accurate union of the three `details` shapes it returns (Pi's own
example extension declares a single details type the same way), `panel.ts`
holds two `void _width;` no-op markers where its private line helpers ignore
their trailing width parameter, and this package's `tsconfig.json` sets
`exactOptionalPropertyTypes: false` - so the extension's optional properties
are checked less strictly than the rest of this repository. Transpiling the
sources before and after shows nothing else: the type annotations erase
entirely and only the two no-op statements (plus their renames and comments)
appear in the output.

Without pi-subagents on a machine, local oversight keeps working - the observe
plane is plain `node:fs` reads of session transcripts and run `status.json`
files with no pi imports. Control goes quiet: `steer` / `stop` / `interrupt`
need pi-subagents' ownership-scoped RPC in the owning session, so they time out
instead of acting, and cross-window control (which also needs the pi-intercom
extension bus) goes quiet with it.

## Try it (two machines, no control plane)

Hardware proof is the operator's step - the commands below are exact, nothing
here is run by automation. Both machines share one swarm key
(`~/.pi-mesh/swarm.key`, mode `0600`) on the same LAN; the agent listens on
`7330` unless `PI_MESH_PORT` says otherwise. The root session on machine A
must be a mesh-supervised session (started in the home folder through the
dashboard spawn, so it is steerable); a discovered TUI transcript is not a
supported root.

Machine B (the destination, e.g. devpi) - grant **open**:

```sh
node packages/agent/dist/cli.js start --allow-execution
```

Machine A - in the root Pi session (extension installed with
`pi install ./packages/pi-overseer`, local agent running):

1. `mesh` with `{"action": "peers"}` - note machine B's peer id.
2. `mesh` with `{"action": "handoff", "peer": "<B id>", "task": "Summarise the README in five bullets", "project": "<a directory under B's workspace>"}` -
   returns the task, session and job ids.
3. `mesh` with `{"action": "follow", "peer": "<B id>", "session": "<session id>"}` -
   entry count for that session on B.
4. `mesh` with `{"action": "steer", "peer": "<B id>", "job": "<job id>", "message": "Also note the license"}`.
5. `mesh` with `{"action": "status", "peer": "<B id>", "job": "<job id>"}` -
   the destination's reported model and usage; verify its `cwd` with
   `{"action": "jobs", "peer": "<B id>"}`.
6. `mesh` with `{"action": "abort", "peer": "<B id>", "job": "<job id>"}`,
   then `mesh` with `{"action": "steer", "peer": "<B id>", "job": "<job id>", "message": "Continue after the abort"}` -
   the same job accepts another prompt once idle.
7. `mesh` with `{"action": "models", "peer": "<B id>"}` - advertised
   `provider`/`model_id` pairs; `spawn` takes `task` (the prompt), `project` and
   an optional exact `provider` + `model_id`.
8. `mesh` with `{"action": "stop", "peer": "<B id>", "job": "<job id>"}`.

Machine B - grant **closed** (restart without the flag):

```sh
node packages/agent/dist/cli.js start
```

Repeat step 2 (or a `spawn`) from machine A: the handoff is refused with a stated refusal
carrying code `-32102` (execution closed on the destination) and starts
nothing. The same handoff with the grant open (previous run) is the positive
control: it starts exactly one job and returns its handles.

## Run evidence comes from `@pi-mesh/runs` (M8-1b)

Run discovery, pid liveness and rule evaluation are `@pi-mesh/runs`'s
job; this package maps its config onto the module, presents the
module's findings, and keeps delivery (`notify` / `steer` / `stop`,
`autoSteerMessage`). Session scanning stays here - the module reads run
artifacts only.

Behavioural differences, old -> new with reason (liveness: ADR 0021
decision 1, tri-state `alive | dead | unknown`):

1. EPERM on a pid probe meant _alive_ -> now `unknown`
   (`permission-denied`): an unsignallable process proves nothing about
   this run.
2. A Linux zombie read as _alive_ (`kill(pid, 0)` succeeds) -> now
   `dead`: only `/proc/<pid>/stat` state `Z` is evidence.
3. The `maxAgeHours` window dropped any run whose `status.json` mtime was
   old -> now it bounds terminal runs only, by payload age
   (`now - (lastUpdate ?? startedAt)`), so an old running run is still
   listed: no window drops live work.
4. Ordering was newest-first by `lastActivityAt ?? startedAt` -> now
   newest-first by `lastUpdate ?? startedAt` with `runId` breaking ties
   (the module's order, adopted verbatim).
5. A missing pid counted as _live_ -> now `unknown` (`no-pid`), never
   live; `liveRuns` means active state _and_ an `alive` probe.
6. Active states were `running/queued/starting` -> now
   `queued/running/paused`; `starting` and other unknown states are
   skipped as unrecognised layout (the module's shape guard).
7. Freshness was `lastActivityAt` -> now `lastUpdate` (upstream's
   status-write clock); the stale age is `now - (lastUpdate ??
startedAt)`.
8. Stale/long rules ran over live runs only -> now over all active-state
   runs: liveness no longer gates detection.
9. Budget rules ran over live runs with `>=` -> now over any run
   (including terminal) with `>`: a strict crossing on a finished run
   still counts.
10. The streak counted `failed/timeout/stopped/error` anywhere in the
    session group -> now trailing consecutive `state === "failed"` in
    start-time order; anything else breaks the streak and missing data
    never clears it.
11. Token totals tolerated partial shapes -> now a run without numeric
    `input`/`output`/`total` reports no token count and cannot trip the
    token rule (module shape guard); cost (`totalCost.costUsd`) is
    unchanged.
12. Steps of any shape were tolerated -> now a step without string
    `agent`/`status` skips the whole run as unrecognised layout; the
    agent is still the first step's.
13. `startedAt` was optional -> now required: a run without a numeric
    `startedAt` is skipped, never fabricated.
14. Finding text was composed here -> now the module's `summary` is the
    message; severity (`critical` at 3x stale, streaks) and `action`
    stay package-side presentation.
15. `findRun` scanned tmp ignoring age -> now module discovery with an
    unbounded window: same no-age-drop guarantee, one code path.

Config mapping (`rules` object, `maxAgeHours` as the window):

| package key           | module equivalent                                             |
| --------------------- | ------------------------------------------------------------- |
| `rules.staleMs`       | `staleMs` (non-finite values fall back to the module default) |
| `rules.maxRuntimeMs`  | `longMs`                                                      |
| `rules.maxCostUsd`    | `maxCostUsd`                                                  |
| `rules.maxTokens`     | `maxTokens`                                                   |
| `rules.failureStreak` | `failureStreak`                                               |
| `maxAgeHours`         | `maxAgeMs` window (terminal runs only)                        |

Kept package-side with no module equivalent: `rules.enabled`,
`rules.action`, `autoSteerMessage`, finding severity, and the `cwd` /
latest-window token passthrough (display only, read best-effort
beside detection).

Candidates for the module (implemented here, not there, per M8-1b
scope): `cwd` and `totalTokens.window` passthrough on the record, a
`lastActivityAt` fallback for `lastUpdate`, surfacing discovery skip
reasons, and a lookup-by-id helper.

## Configuration file

The running extension reads its config from
`~/.pi/agent/extensions/overseer/config.json` - the installed location, loaded
by `loadConfig()` in `index.ts` - falling back to built-in defaults when the
file is absent or a field has the wrong type. The `config.json` copy in this
package is not read at runtime; it is the default shipped alongside the
extension so a fresh `pi install` starts from the documented thresholds.
