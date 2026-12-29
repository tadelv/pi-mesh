# ADR 0080 — Last recorded locally is not last active

For M7.6, show when this origin recorded the evidence on an attempt. Extend
ADR 0075 with local bookkeeping only, not a timing claim about the remote
worker. The originating server samples its own wall clock in the transaction
that first records a positive review or applies an outcome revision. A newer
revision of the same decision counts even without a new notification. A
duplicate, stale or refused observation, handoff, retry or page read does not.
Use revision and explicit outcome precedence, never timestamp magnitude,
even if the local clock moves backwards.

Add one separate table keyed by both origin IDs, delegation and attempt.
Within that immutable binding, revision zero denotes review only; a positive
revision must match the outcome displayed. No migration or backfill. Missing
or mismatched times stay unavailable. Private attempt-store v5 evidence and
MeshOverseer v10 attempt rows alone expose optional epoch milliseconds.
Show UTC with the label “Last recorded locally” for evidence only. No age,
sort, freshness, remote contact, sharing, new grant or change to dispatch,
notification, continuation or observation protocols.
