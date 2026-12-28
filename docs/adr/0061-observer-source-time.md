# ADR 0061 — Evaluate remote activity only at the source snapshot time

Extend ADR 0047 without changing its audience or expiry. Receiver wall time
and agent receipt age cannot establish how long a remote run had been active.
Capture an optional positive `observedAt` in epoch milliseconds on the source
alongside the selected rows. Publish it beside the unchanged local report.
A v1 agent rejects this sibling before dispatch. Default local publication
to v1; the operator sets `observerReportVersion: 2` only after upgrading the
local agent. An old publisher provides no timestamp.

Keep `{}` reads and their response exactly v1. An explicit `{version:2}`
read gets a versioned envelope with the optional timestamp beside each
report. Only on `-32602` from the exact v2 read may a client request v1 once
using a fresh proof on the same binding. Never downgrade on authentication,
timeout or invalid response. Legacy observations remain visible, without
advisories. Never retry a publication. Keep the 15-second monotonic limit.

After the exact endpoint and session join, use the same local pure rules
for busy runs on running workers. Require a plausible start and no conflicting
activity time. Allow only stale and long findings. Report times are snapshot
evidence, not a live verdict or proof of failure. No strings supplied by a
peer, budget guesses, new execution surface or public navigation change.
