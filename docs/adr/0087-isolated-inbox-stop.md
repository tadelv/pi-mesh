# ADR 0087 — Separate native decision to stop a completed isolated attempt

Only the ADR 0085 sole-writer fixture. An owner who selected start has not
selected stop. A completed outcome is not evidence that a worker exited.

1. After verified completion, the origin operator can offer a distinct
   terminal-stop Question. Resolve the one private recorded attempt, not a
   session lookup or page selection. Refuse siblings, retries, incomplete or
   different bindings. Pin both peers, original origin and main, and exact
   acceptance. Show the destination, session, delegation, attempt, submission
   and irreversible effect. Never accept a start answer as a stop answer.
2. Use ADR 0086's short-lived single watcher. Recheck the same owner, target,
   completed revision, tuple, server, deadline and a separate live local stop
   permission before one send. No automatic re-offer. ADR 0053 destination
   authority remains independent, checked at reservation. Neither installation
   can confer the other's grant. No durable new command queue.
3. Accept only the exact ADR 0055 receipt. Distinguish `exit-confirmed` from
   `fenced`; a missing or invalid receipt is unknown even on a refusal.
   Never retry to find out. Preserve the completion and follow-up history.
   No new wire, installed action route or authority from the read-only pane.
