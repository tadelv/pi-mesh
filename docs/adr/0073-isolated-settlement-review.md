# ADR 0073 — Positive evidence for a settled task needing review

A missing report is not evidence that a task settled. Give the isolated
operator a separate passive `needs-review` fact for one narrow case: a
verified ADR 0051 task input answered normally without **any** tool call or
report. This is not a fourth outcome. Do not treat prose as a completion,
failure or request for input. Do not trigger a notification or continuation.

Require the original live worker and main at publication, the accepted
request and submission, a complete history with only one exact task input
and one normal terminal text answer, matching Durable entry IDs and an empty
queue. Exclude controls, confirmations, conflicting reports, failed tools,
interruptions and uncertain settlement. Recheck the current original grant
at the transaction that writes a separate minimal destination-local record.
Check the exact accepted tuple and terminal fence there and on every read.
An existing report blocks publication and takes precedence over review.
Do not change the report hint or any outcome schema.

Require an independent, revocable exact read grant through release. Read
without worker demand after Roam restart. Neither marker nor read permission
authorizes a follow-up, another attempt or an answer. Missing evidence is
unavailable. No new transport, browser, credential or production support;
remote status access requires its own ADR and grant.

As in ADR 0068, require one writer and an immutable main. Recheck the
private target and hold a passive main watch through publication. Reject
observed changes, failure or retirement. Chord watches can fold updates:
this is not a cross-plugin atomic snapshot and cannot cover an installation
where another writer may switch the main. Invalidate outstanding review
permission before committing a competing report, even at the cost of a
fresh grant if that transaction fails.
