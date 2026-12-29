# ADR 0069 — Recorded follow-up beside its exact attempt

The owner pane already shows each attempt's latest outcome and revision.
Independent notification paging must not hide the matching decision or
misattribute a sibling's delivery. In one server-local store transaction,
read at most 50 attempts in the authorized origin and resolve at most one
current transition per attempt by ADR 0066. Reuse its exact lookup, not a
join on session, page position or revision number. A repeated report of the
same decision can have a newer revision than the original notification.

Use a separate local evidence method (`attempt-store` v3). Keep the existing
list and point APIs, cursors, page sizes and durable schema unchanged. Expose
only the recorded decision ID when present and matching delivery state on
private `MeshOverseer` v8 rows. Missing outcome or delivery is not evidence
of failure or permission to retry. An accepted follow-up confirms input only.
This view is history, not live status or an answerable request. No worker,
remote observation, navigation grant, execution, sharing or action control.
