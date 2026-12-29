# ADR 0098 — A local text snapshot is not a conversation hold

Extend the ADR 0095 experiment to ordinary person/assistant text in a
single explicitly selected private test session. No deployment. In stock
1.12.0 `AgentConversation.entries` needs Read but its address is still a
worker. The test operator takes one bounded page from the **already held**
conversation after ordinary authorized turns. This is separate from the
reader. Never acquire a worker to fill a miss. Search results are snippets,
not history; opening the worker database isn't an integration contract.

Keep a bounded chronological text projection on the same host only. Use
`saidParts` for the owner's own harness inputs and text from stopped
assistant answers. Exclude tools, model metadata, thinking, attachments,
chat expansions, other authors and non-text blocks. Show gaps and the
capture time. No inferred pairing, delivery state or completeness. Treat
text as untrusted plain text. No raw entry storage, automatic collection,
peer export, browser persistence, or live worker or control dependency.

Pin the private project/session/main/owner and snapshot digest outside the
browser. A server-addressed method takes no selector. Check current owner,
Read, private membership and main on every fetch, including after a server
restart. Fail closed on missing or changed evidence. The test owns the
private snapshot for its lifetime; no production retention decision.
Prove read-only reopening with real Chromium after idle eviction and
restart, counting attempted starts with a positive control. Existing
uncaptured sessions and native Coding are not fixed by this experiment.
