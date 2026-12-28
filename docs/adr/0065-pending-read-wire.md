# ADR 0065 — Separate read grant for held evidence

Expose ADR 0064 only through an optional injected `readPending` adapter on
ADR 0050's isolated delegation profile. `roam.pending` is a passive peer read
with the same strict tuple and synchronous release check as ADR 0052, but a
distinct grant and projection. Not a stream, control, list, status polling
service, approval offer or new source of continuation. The public navigation
and observer profiles cannot query it. No CLI, live installation or browser
activation. Read failure conveys no evidence about the presence of a request.

Unlike durable ADR 0052 evidence, a live pending observation cannot transfer to
a parallel or replacement listener for the same peer. Compare opaque in-process
listener generations, never transmitted, and require the original placement's
check to remain valid through release. This narrows evidence lifetime; it does
not classify the read itself as an execution skill or grant a control.
