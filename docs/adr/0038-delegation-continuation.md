# ADR 0038 — Continue orchestration by default

**Accepted for M7 design; not deployed.** A new Roam delegation defaults to
automatic continuation in its originating session. The delegator can explicitly
choose notification only for that delegation. Record the effective choice at
creation so reconnects and restarts preserve it. Do not infer consent for
legacy work that has no recorded choice.

A verified completion, failure or request for input should reach the origin
without someone polling an idle worker. In automatic mode, enqueue one follow-up
for the originating agent, waking its idle-retired worker if needed. If busy,
queue rather than interrupt. In notification-only mode, surface the same result
without starting a turn. Progress updates alone never trigger continuation.

Reconcile against the latest authorized state before acting. Suppress stale or
duplicate triggers across reconnects; never repeat delegated execution to recover
a notification. Respect explicit stops and revoked access. Continuation grants
no new authority: if a decision requires human approval, ask and wait.
