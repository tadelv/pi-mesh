# ADR 0072 — One optional isolated wait for a verified projection

Add `roam.awaitOutcome` only to the injected ADR 0050 delegation profile.
Use A2A `message/send` and the exact ADR 0052 acceptance and outcome grammar.
Do not change `roam.outcome` or treat an unavailable read as permission to
wait. A2A task lookup needs polling and a different identity; a persistent
subscription or callback would expand the trust surface. This is a single
bounded request for one observation, not an A2A task or stream.

Require explicit adapter installation, separate current read authority for
the authenticated peer and tuple, and a valid durable binding. Only an
independently verified not-yet-reported state can wait. The ADR 0071 local
observer can return an existing result or watch a single commit. Validate
the exact result, recheck transport identity, connection and grant generation
before release. No worker demand or execution grant. No activation by CLI,
configuration, browser, discovery or shared installation.

One in-flight wait per isolated agent. Server deadline 2500 ms, encompassing
the local observer's 2000 ms window. Cancel on socket loss, server close or
timeout. Bound the caller response even if a broken adapter ignores abort;
keep the single slot occupied until the callback settles to avoid accumulating
abandoned observers. Never release a late success. No caller-selected timing,
renewal, automatic retry or fallback. Return only generic unavailability for
refusal, collision, deadline or inconsistent results.

A received projection alone cannot start work. A separately authorized
controller may trigger one exact ADR 0066 reconciliation and must read again
with a fresh proof and current permission. Losing a response, restart or a
miss is not authority for another wait, a sweep or an execution retry.
