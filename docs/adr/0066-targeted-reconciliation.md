# ADR 0066 — Select an attempt, never a page or session

Extend ADR 0056's isolated controller with an optional trusted, exact
`AttemptRef` in the already authorized origin. Omitting it retains the
single-record trial and fails closed on extra records. Select by both IDs,
never a session, recency or page. Reject job-bound records in this fixture:
its four-field transport cannot prove a job. Match each verified result to
all selected binding fields **before** any projection write, reservation or
handoff. A valid observation of a sibling is not the selected observation.

Add a server-local store lookup for the current transition under the exact
origin and attempt. Resolve in one transaction using the existing transition
key. A newer revision of the same decision need not equal the original
notification revision. No scan through user-facing pages, durable schema
change, public contract or authority. Keep one watch **per origin**, not one
per attempt: the disposable destination for notices can admit only one
worker. A colliding signal is explicitly busy with another watch, not queued
or evidence of delivery. No automatic sweep or recovery of an uncertain send.
