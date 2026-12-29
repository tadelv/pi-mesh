# ADR 0091 — One preselected observation for slower isolated work

A real local model took longer than the ADR 0072 observation window. Do
not lengthen the shared transport wait or reissue a lost one. For a fresh
ADR 0085 staged intent the origin operator may instead select one scheduled
reconciliation **before dispatch**. This option is mutually exclusive with
the wait. It changes no listener, discovery lease, protocol or permission.

- Default unchanged: one bounded wait and a 15 s coordinator limit. Only
  the explicit scheduled profile has a 28 s overall monotonic bound, with
  one observation 18 s after verified binding. This is a fixed trial sample,
  not a general estimate of work duration, stall threshold or recurring job.
- Hold no remote request or worker for the delay. Cancel locally. Recheck
  the original origin, main, sole active binding, peers and live grants.
  Consume one targeted reconciliation with its normal fresh checks, never
  the wait or a second pass. Keep the 8 s maximum per request and respect
  the remaining budget. A late or inaccessible report leaves its outcome
  unobserved, never failed, redispatched or automatically revisited.
- Reuse the same durable dispatch claim, exact acceptance, opt-out and
  continuation rules. A native start offer must identify scheduled mode.
  No further controller handoffs between approval and result. No scheduler
  restoration, production installation or claim that all models finish in
  this window.
