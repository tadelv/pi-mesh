# ADR 0097 — Observe one steer from an already-open desktop

Only the disposable ADR 0096 test. Separate stock sign-ins for a desktop
and phone viewport of the same owner. Desktop approves the exact ADR 0086
Start with observation disabled. After the binding, show a read-only
owner view of that one control receipt. The second browser answers a
separate steer question. Neither page holds a worker to read the result.

Use a deterministic offline test provider, not a script advancing by call
count: the final answer depends on the correction being present after the
original hold. Require that answer, the exact correction and empty queue
in addition to ADR 0054's shared Durable answer before acknowledging
`steered`. Only this test profile maps the authenticated receipt to the
fixed corrected marker. Never copy a model response over the network or
manufacture an attempt outcome. Decline or an uncertain receipt must not
show that marker. No follow-up submission, command on the receipt view,
retry, persistent grant, host fork or change to the wire. This tests UI
and steering, not general model comprehension or physical phone access.
