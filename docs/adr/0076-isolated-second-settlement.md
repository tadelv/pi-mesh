# ADR 0076 — One explicitly authorized second settlement

Test two successive actionable transitions on the same disposable destination
without relaxing ADR 0051's one declaration per settled input. A second tool
call in one turn is not a revision. A new attempt would not prove the same
relationship. Use a distinct fixture-only assignment, `progress-task`, on a
sole-writer, immutable main. It cannot answer a question, approve work or
accept caller text. No production, shared server, configuration, CLI or wire
execution path. Ordinary tasks and notices never gain this capability.

1. Keep the original admission, exact acceptance and ADR 0051 settlement
   proof. After a published input request, retain demand only on the original
   worker for a bounded operator window. Reconcile revision 1 at the origin.
2. Only a separate destination-local operator grant can authorize one fixed
   informational input asking for status without supplying an answer. Pin
   the original peer, delegation, attempt, session, main, submission, worker,
   exact revision-1 decision, a fresh request ID and exclusive deadline.
   Verify the target, actual idle state and empty queue. Consume once at the
   server claim by that worker. Refuse on withdrawal, stop, replacement,
   expiry or uncertainty. Do not retry. Stock submit cannot guarantee atomic
   idle-only admission; never generalize beyond this fixture.
3. Reject queued evidence. Verify two distinct settled Durable inputs, their
   authors, fixed text, request IDs, exact input and answer entry IDs, two
   direct successful declaration calls and matching results in order, and
   nothing competing. The scripted follow-up may report a different request
   or completion independent of the earlier request. It cannot authorize or
   simulate human approval. Uncertainty leaves only the previous evidence.
4. Store revision 2 separately, conditionally on the exact accepted tuple,
   original decision, current one-use grant and terminal fence. Keep the
   original acceptance immutable. Never overwrite the first report or expose
   a second submission as a new acceptance. The existing outcome read can
   return the validated latest revision, not an event stream. No automatic
   rearm or new read grant. Reconcile each observed revision separately and
   require exactly two distinct notices with no third on replay or restart.

Bound the progress window to two seconds, including the second settlement.
Expiry releases the observer; it does not cancel a placed input. A blocked
turn requires its own stop permission. Queue rejection means a nonempty
observed queue or observed `queued` submission status. Neither snapshot
rules out a transient queue that drained before observation. The sole-writer
restriction is essential.
