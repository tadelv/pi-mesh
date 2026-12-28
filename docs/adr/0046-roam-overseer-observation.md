# ADR 0046 — Observe without starting or controlling work

Accepted for isolated implementation. The dedicated Overseer pane starts
with the active session's installation owner, current session access, and
server-side stock `AgentKind` reports. Do not acquire a worker to read state.
Show the last reported conversation and registered non-archived subagent run
states separately from the local runner state. Do not copy transcript details,
error text, paths, prompts, tool arguments, usage guesses or approval contents.
A person's Inbox count is installation-wide, not a particular attempt's wait.

Use the same pure rules evaluator as `pi-overseer` for evidence it actually
has. Report stale updates as a reason to check, not proof of failure. No
budget or streak inference from incomplete history. Never wire suggested
actions to execution. Clear stale results on lost access, failed reads or
visibility change. The read-only navigation contract can show authorized
remote destinations, not their run state. No new remote visibility through
presence or chat.

A separate, explicitly enabled M7 profile is needed before remote status or
control. Keep the M6 binding unchanged. Remote execution also requires a
destination authority and a pre-recovery fence, not just an agent grant:
stock `plugins/sessions/start-pass.ts` can restart interrupted work and
`SessionControl.stop` can leave queued plugin input. A `WorkerRunnerWraps`
check alone disappears on plugin removal. Until fail-closed enforcement has
been proven, exercise only isolated fixtures and do not expose a live start,
steer, abort, approval or terminal-stop action on the pane.
