# ADR 0062 — Measure a worker-local spend subscription before projecting it

ADR 0046 forbids acquiring a worker to monitor its cost. Stock 1.12.0 serves
`SessionSpend` on the worker, not the server. Probe a public self-subscription
only inside the disposable worker already admitted for a scripted turn. Keep
it subscribed through idle shutdown. Compare with the same worker-root scope
without a subscription. Check that the actual conversation is observed, the
counts that govern retirement agree, that the worker retires without an
explicit stop and does not return on server restart. No amounts, names or
entries leave the worker. No plugin on shared servers or new production route.

This does not prove that sending a projection to another process is free of
demand, that a session total is a particular attempt's budget, or that a
latest failure is a failure streak. Keep those signals unavailable in the
owner pane unless there is separate evidence and authorization.
