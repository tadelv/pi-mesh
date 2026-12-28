# ADR 0048 — Reserve one continuation for a distinct actionable transition

Accepted for isolated M7.4–5 implementation. Extend ADRs 0038 and 0045 using
an additional plugin-owned Chord table, not a model instruction, browser queue
or agent database. Commit an actionable projection and its notification record
together under the same store owner. Exact duplicates and higher revisions of
the same decision ID or terminal outcome are not new actions. A conflicting
terminal outcome or reopened decision is not authority for another turn.
Preserve the accepted history and surface conflicts. Superseded attempts may
still have their history reconciled, but cannot continue their origin. Do not
let a retry branch from an already superseded attempt.

A passive origin-scoped view exposes notifications and current delivery state.
For automatic records only, a trusted dispatcher must check the verified latest
destination projection and current origin permission before reserving, and
recheck before submitting. One atomic exclusive reservation fences duplicate
delivery across restarts. Busy retains a durable pending item outside the
worker inbox. Opt-out, stop, revocation and supersession suppress continuation.
No automatic resubmission from reserved or uncertain; reconcile with proof of
acceptance only. No raw peer output in the automatic prompt. Use stable local
request IDs, exact conversation and a fixed, bounded informational notice.
No recursive delegation or decision-answering authority. A real unattended
dispatcher still needs an enforceable stop and recovery boundary (ADR 0046).
