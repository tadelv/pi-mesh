# ADR 0081 — Two automatic notices on one disposable origin

Extend ADR 0076's decision → completion case with ADR 0048 automatic
continuation. Use two explicitly triggered, targeted watches, not a scheduler.
The sole writer controls a private immutable origin. Never prestart it to
meet the deadline: its first worker permit requires the first checked offer.
Only the fixture's distinct `decision-origin` assignment admits a fixed
needs-input notice and arms ADR 0068's existing one-use completion path.
Ordinary continuation grants retain their single-input limit.

Require verified first settlement, empty queue, idle main and durable origin
acceptance before releasing the independent destination progress grant.
Leave the two-second destination window unchanged. Never interpret delivery
as a decision answer. A lost first receipt ends the trial without progress.

For completion, require a distinct checked request, the same original worker,
main and first submission, and a separate exact operator approval at claim.
No second worker permit. Verify both ordered input/answer pairs and stored
receipts. Refusal or loss must never cause a third offer, recovery send or
inferred acceptance. Replay the latest authorized observation before and
after restart. No live adapter, shared writers, real decision answers or new
wire method. The idle and queue limitations of ADR 0068 still apply.
