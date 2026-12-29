# ADR 0070 — One passive readiness signal after verified busy

In the isolated ADR 0068 origin, allow an alternative to ADR 0056's timed
busy backoff. Only a selected attempt with a verified pending notice and a
busy first pass may wait. Acquire the original server-side `AgentKind`
conversation watch in its own bounded scope. Require the exact main busy
at attachment and an observed transition to idle on that main. Do not
acquire a worker, use a test tool release as the signal, or fall back to a
timer. A missing, failed, retired or ended report, cancellation, timeout or
lost worker is not idle. Close the watch even on failure.

At most one fresh reconciliation pass follows. Require independently verified
original settlement as well. Recheck the origin, original worker, binding,
projection, outbox state and separate one-use notice authority as before.
The event supplies none of those facts. The one-watch-per-origin lock and
monotonic admission window still apply. A miss leaves a pending notice for a
future independently authorized reconciliation, not an execution retry.

This is a local readiness hint, not a durable event log, a remote completion
signal, shared-server enforcement or a new wire or deployment surface.
