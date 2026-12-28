# ADR 0068 — A single notice after an actual busy turn

Test ADR 0056 in a disposable, sole-writer **origin**. Keep ADR 0049's one
worker start and ordinary single-submission path intact. Only a new local
`busy-origin` fixture assignment may complete its fixed held turn normally
and then accept one separately authorized fixed completion notice through
the retained worker. No new transport, browser, model tool or shared server.
A normal destination `task` or `completed` grant cannot access this path.

Require the same session, main, original attempt, submission and worker.
Verify actual main busy state and placed submission, empty inbox, pending
outbox outside the worker, then original settlement and fresh reported idle.
The server authenticates the original worker at a separate one-use notice
claim after the outbox recheck. The test operator must grant the exact notice
request ID at that point. Withhold on lost authority or stop. Consume once,
use stock OpenHarness.submit, reject queued evidence and verify two distinct
settled input/answer pairs and empty inbox. No retry after uncertainty.

The fixture excludes other writers, automatic work and policy transitions.
Stock submit has no atomic idle-only option here. This is not a general
solution for shared sessions, a second worker permit or an approval path.
