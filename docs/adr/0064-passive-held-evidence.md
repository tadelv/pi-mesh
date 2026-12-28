# ADR 0064 — Observe a disposable held confirmation without answering it

Extend ADR 0057 only in the isolated fixture. The original, single-use
Placement hold carries volatile state for its own main `confirm_test` tool
and verified submission. No new worker reference or request to obtain
status. Bind to the original worker incarnation, exact receipt and current
private target. The observer deadline starts **before** dispatching place,
so four monotonic seconds is a conservative upper bound even if the worker
publishes late or the observer clock differs. Clear on tool exit; refuse on
loss of the original route, generation, control reservation, withdrawal,
expiry or restart. This is snapshot evidence, not a live interlock.

A separate local operator grant enables one pinned origin to read the
four-field tuple and `state: confirmation-pending` only. Recheck grant
identity and evidence synchronously before release. Missing evidence is
unavailable, not an assertion that nothing is pending. No handle, choice,
permission details or list. A settled `input-required` outcome is not a
confirmation. Do not persist, continue, answer or wake from this projection.
No external route or live configuration in this step.
