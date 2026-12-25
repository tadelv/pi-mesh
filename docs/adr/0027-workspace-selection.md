# ADR 0027 — Node-local project selection and directory creation

Status: accepted for the approved M3 project-selection slice.

## Context

A paired client needs to discover where it can start a project without knowing
the node's filesystem layout. A favourite, a recent path and a listing are all
stale observations, not grants. Listing the implicit home directory would turn
an existing launch default into a new disclosure.

## Decision

- Add two signed unary skills, `workspace.list` and `workspace.create`, on the
  existing execution gate (ADR 0008). Both also require a paired control
  principal (ADR 0025) and TLS or actual loopback (as in ADR 0026). An allowed
  swarm peer still may launch a job but cannot use these skills.
- Advertise and serve them only with an explicit nonblank `PI_MESH_WORKSPACE`.
  The roots response is an array but this revision has one operator-selected
  directory, never a caller-provided allowlist. Changes require a restart.
  Retain the configured spelling, canonical path and startup filesystem identity;
  refuse a missing, redirected or replaced root instead of adopting it.
- Accept only canonical absolute directory paths for browsing and creation,
  never traversal or links. List one level, with bounded work and results;
  overflow is an error, not a silently incomplete list. Create a single new
  directory with non-recursive mkdir; never reuse an existing entry.
- On POSIX, use a short-lived Node helper with no shell to walk from the pinned
  root one component at a time. Compare each non-link directory's identity to
  the helper's actual cwd after entering it. List `.` or mkdir a single leaf
  relative to that cwd, never reopen an absolute parent after checking it.
  Renaming a checked directory cannot redirect the operation to its replacement;
  this is not a lock against moving the original directory or changing the
  tree after the observation. A lost creation reply requires reconciliation.
- Creation starts no Pi job. Explicit launch remains `process.spawn`, including
  existing prompted peer grants and its home default. Only a paired control
  over a confidential connection with an explicit workspace may omit `prompt`
  and must set `interactive: true`. Return the live identity from Pi readiness
  without inventing a model turn or waiting for a transcript. The first turn
  goes through the existing gated `session.steer` on that job.
- Reject raw `..` before normalization
  and recheck containment and startup identity at launch. No new Pi wrapper:
  the final check and Pi's chdir are not atomic. This is a project selector,
  not filesystem isolation for a process with the operator's authority.
