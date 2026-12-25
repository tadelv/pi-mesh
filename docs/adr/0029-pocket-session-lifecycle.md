# ADR 0029 — Pocket session lifecycle

Status: accepted.

## Context

An idle Pi process still occupies a job slot. Conversely, a saved Pi
conversation can outlive both its job and the daemon's volatile job map.
Pocket needs to distinguish hiding a conversation, ending the process and
opening the conversation again without creating a second writer.

## Decision

- Pocket's adapter keeps a **private Pocket-side ledger** of observed pinned
  sessions, scoped to the node and Pi session id. It is not a discovery feed,
  proof of liveness or authorization. Pi owns history. The agent gains no
  database, durable owner index or archive skill.
- **Archive** hides the item reversibly. Unarchive reveals it. Neither changes
  the process, releases a slot, removes saved history or starts a writer.
- **Stop** targets the verified mesh `job_id` with `process.stop`, never a PID.
  Exit frees a slot; `session.abort` only interrupts work. The dedicated Pocket
  service accepts `maxJobs` from 1 to 64 (integer, default 10 rather than the
  previous fixed 2). The ordinary agent defaults and start-rate limit do not
  change.
- **Resume** is explicit, never a fallback for Send or a lost reply. Verify the
  pinned session on its own node. With no saved first turn there is nothing to
  resume, even if an empty interactive start returned a live id. Require the
  warning and fresh confirmation in [ADR 0019](0019-resume-session-writer-safety.md)
  for every attempt. Absence of a managed job cannot prove another Pi has exited.
- Send `session.resume` with the session UUID,
  `acknowledge_concurrent_writers: true` and `interactive: true`. This uses
  the same paired-control, execution,
  confidentiality and explicit-workspace requirements as the promptless start
  in ADR 0027, plus the existing file, cwd, duplicate-writer and identity checks.
  The agent sends no prompt. A successful resume preserves the Pi session id
  and returns a **new job id**. Confirm that job before targeting it. Reconcile
  an uncertain reply rather than retrying or spawning another session.
- The authenticated paired caller owns the new job. New dialogs follow ADR
  0026, including applicable standing policies; old handles, pending answers
  and job overrides are not restored. Omitting `interactive` or passing false
  preserves legacy unattended resume and its existing execution grants.
