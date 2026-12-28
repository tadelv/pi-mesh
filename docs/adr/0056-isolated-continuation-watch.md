# ADR 0056 — Drain an authorized pending continuation without a person polling

The disposable controller may start one bounded watch on restoring an origin
or receiving a trusted local readiness signal. A signal supplies no identity,
report, text or permission. Reconstruct the one binding from Chord every pass,
using a fresh origin scope. The controller owns the lifetime; never install a
browser poller or run this service on a shared installation.

Only a verified projection with an explicitly busy origin before reservation
allows another pass. Wait between passes, serialize them, and limit both the
count and monotonic admission window. Stop on unknown, refusal (including
ambiguous `-32004`), stale state, opt-out, cancellation or any reservation.
A missing report is not evidence that observation is still allowed. No further
pass after handoff, even if the receipt is lost. A deadline or cancellation
prevents new handoffs, not receipt recording for a call already made. Keep
ADR 0048's exclusive reservation and final checks. A controller cancellation
is not an explicit conversation stop or a new grant.

This proves unattended recovery of a previously authorized result and busy
deferral, not spontaneous remote change detection, authority after a process
restart, or a scheduler for arbitrary sessions.
