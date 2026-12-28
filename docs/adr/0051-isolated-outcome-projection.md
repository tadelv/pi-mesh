# ADR 0051 — Explicit outcome of a single isolated submission

For the ADR 0049–0050 test destination only. A dedicated model-callable
report tool can declare one of `input-required`, `completed` or `failed`,
never arbitrary text, an address, identifiers, instructions or approval.
This is a work report, not proof the assignment was done correctly. Only
the destination server can assign the decision ID. A request for input is
not a human decision or authority to answer one.

Require one direct model invocation in the admitted conversation and an
unambiguous completed Durable submission: its exact request, input entry,
successful report call/result and final answer, with no second input or
competing report. Correlate by IDs, not words or timing. Missing, ambiguous,
interrupted or inconsistent evidence is not an outcome. Do not query or
wake a replacement worker to reconstruct it. The isolated test may hold
the original demand through observation. Do not couple the placement receipt
to the arrival of the outcome.

The trusted destination controller persists a minimal projection in its
own versioned server table for passive local reconciliation. Bind to the
original authenticated peer, delegation, attempt, session and submission;
check current authorization and terminal fence at publication and read.
Do not export a transcript or add a method to any existing listener. This
experiment proves one transition at revision 1. Later decisions, control,
remote reads and reconnect require independent proof.
