# ADR 0060 — Cold recovery of a bound origin and a reporting destination

Extend ADR 0059 in the disposable harness only. A parent owns both private
stores and compares results. Each generation is a new Node process with both
Roam servers and a fresh loopback mTLS binding. Transfer pinned identities
and workspace locations, never the acceptance, expected report, decision,
credentials, or a retained controller grant to recovery. Reconstruct the one
binding from the origin. Require current private target identity on each side,
independent fresh read permission, and the original durable destination join.

The destination stays observation-only. The origin may consume a new local
permit only for a newly reserved, fixed decision notice on its original empty
fence. The worker must claim that exact request on its original conversation.
No command to recreate a missing attempt, resume a claimed worker, or recover
an uncertain dispatch. Preserve the accepted or unknown outbox state across
a second full process replacement. Audit one committed input and answer
independently of the dispatcher result, including after dropping its receipt.
This is not mixed-installation enforcement or crash recovery mid-submission.
