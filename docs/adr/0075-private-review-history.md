# ADR 0075 — Remember an authorized observation, not ongoing access

Resolve ADR 0074's retention question for the disposable origin: a review
grant explicitly permits retaining the single positive fact it releases in
the originating conversation's private history. Later withdrawal ends new
reads; it cannot recall an already released observation. This is not a
change to live installations, discovery, M6 sharing or observer reports.

Use a separate server table, keyed by both origin IDs, delegation and attempt,
with the exact bound peer, destination session and submission. ADR 0074 has
no job identity: refuse a job binding. Accept only trusted server-verified
positive evidence. No arbitrary text, timing claims or negative observations.
Reauthorize local scope on every operation. Duplicate observations are
idempotent. Explicit outcomes always win, regardless of transaction order.
Retain history only on the original attempt, never its retry.

Private owner evidence says “Previously observed: needs review”, not a
current status. No web write, refresh of the remote marker, link, control,
notification, worker, outbox, continuation or retry. Do not mix the marker
into attempt dispatch, outcome revisions or notification pagination.
