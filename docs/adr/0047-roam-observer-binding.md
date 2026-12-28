# ADR 0047 — A separate, read-only observer binding

Accepted only for isolated development under the approved Overseer scope.
Keep the M6 remote listener exactly as in ADR 0039. The agent may additionally
bind a distinct, disabled-by-default observer mTLS endpoint. Apply the same
pinned TLS identities, fresh discovery, A2A handshake and proofs. Bind each
pending handshake to its listener profile. Only `roam.observe` on the observer
binding; never chat, control, claims, streaming, or local publication. No
metadata supplied by the requester selects the binding. No LAN advertisement,
legacy HTTP fallback, browser credentials or direct plugin listener.

The configured observer peers are the operator's separate read audience.
The destination owner must additionally share reports for an already active
Roam export. An authenticated local `roam.report` proves that exact live
export's instance and epoch. Share only the runner state and bounded last
reported conversation IDs, main marker, turn kinds and activity times. No
names, paths, prompts, reasons, decisions, approval contents or transcript.
Limit to 128 volatile reports; expire after 15 seconds, never restore on
restart. Withdrawal invalidates the generation immediately. Recheck export
binding, epoch and complete inventory on every remote read. Report age is
not worker progress. No guessing failure from silence.

The requesting owner needs current session access and active participation.
Match the observed exact host, session and endpoint to current authorized
navigation before displaying. Missing reports are unknown; absent/failed
observer transport is unavailable, not idle. A read may never acquire a
worker, create consent, renew a lease or grant an action. This is not the
M7 execution boundary.
