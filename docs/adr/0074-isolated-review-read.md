# ADR 0074 — Read a positive review marker without extending outcomes

The origin needs to distinguish an ADR 0073 review marker from an
unavailable report. Add a separate, optional `roam.review` read to the
isolated ADR 0050 binding. Do not extend `roam.outcome`: its validated
projections drive actionable transitions, while review must never do so.

Use the exact acceptance and independent read pattern of ADR 0065, not
its volatile worker evidence. Require an explicit adapter and separate
current peer-and-tuple review grant through synchronous release. Verify
the destination-local record without worker demand, even after restart.
Return only the exact acceptance plus `state: "needs-review"`. Refuse
missing, withdrawn, superseded or malformed evidence without revealing
which occurred. No text, worker identity, handle, reason, revision, answer,
control, notification, wait, execution or retry. Never probe automatically
on failed outcome reads. No production activation, snapshot sharing or
browser permission. Persisting or displaying the fact at origin requires
a separate decision about stale history versus current authority.

ADR 0075 defines the isolated operator grant's retention boundary: the
origin may retain the released positive fact as private history, not access.
