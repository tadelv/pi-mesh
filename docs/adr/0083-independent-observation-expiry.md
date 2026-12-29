# ADR 0083 — Expire each remote observation independently

Apply ADR 0047's monotonic bounds to each row in the same authorized roster
snapshot. The shortest-lived row must not erase unrelated still-valid rows
or imply the host became unavailable. On expiry drop all run information
for that row. Within this snapshot only, distinguish “snapshot expired”
from “observer unavailable” and “run state not shared”. Retain only the
session identifier already visible in that snapshot's navigation. Do not
carry an expiry marker across a new observation, visibility loss or local
access expiry. No inference about the worker, attempt or approval.

Use the existing timer to schedule the next individual deadline and
recompute elapsed time on every wake. The local snapshot deadline remains
a hard upper bound. No new fields on a wire, extra requests, automatic
publication, lease renewal, consent or controls.
