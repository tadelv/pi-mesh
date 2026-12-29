# ADR 0090 — One delegated local-model declaration

Connect ADR 0089 to the ADR 0050 disposable destination, not an unrestricted
model provider. Operator-only profile for a new `task`, no script fallback,
recovery, progress, confirmation, publication question or cost opt-in. Keep
the authenticated gate, exact one-use worker permit, fixed plugin-authored
input and Durable submission ID. Pin the real provider and model instead of
`faux-1` throughout. The locally staged assignment interprets the existing
fixed test instruction as ADR 0089's missing-value challenge. Never send
attempt, main, user or peer metadata to the model.

Use the existing model-callable `report_attempt` rather than a second tool.
The local-model adapter admits only one exact native declaration to the
original main and validates the tool result before the second exchange.
An error after the call is not a settled declaration. Require the exact final
model text and stop, matching submission and report audit, no queued inputs
and all three exclusive witnesses before publication. No other tool can be
requested by this adapter. Allow up to 135 s for the two bounded model calls,
not for dispatch, held controls, waits or the discovery lease. Do not rearm a
missed wait or assume that a slow response means the task failed.

First prove this with the offline stub and a pinned loopback mTLS listener.
A physical variant requires separate private operators, fresh discovery and
an explicitly authorized read after settlement. No live installations or
service changes; keep the private model process restricted to loopback.
