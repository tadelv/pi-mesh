# ADR 0045 — Durable relationships, explicit outcomes

Accepted for isolated M7.1 work. The [source trace](../../tasks/roam-m7-evidence.md)
shows why recent messages, PIDs and A2A task cache entries cannot substitute
for a relationship. Keep ADR 0038's default for new work.

- Persist a versioned plugin-owned table at the owning Roam server, never in
  the mesh agent. Partition by stable origin session and conversation, then
  delegation and attempt. Generate identifiers locally, pin the verified peer,
  exact assignment and continuation choice at creation, before dispatch. No
  adoption by name, or consent inferred from historical work.
- Bind the accepted destination session, job (when present) and submission
  exactly once from a verified response. An uncertain dispatch is visible but
  cannot be replayed. A new attempt requires explicit authorization. A
  relationship never grants execution, observation, navigation or control.
- Only an authorized destination projection with the matching tuple and a
  newer revision can update the record. Distinguish stale observation from
  settlement and explicit outcome. Never classify chat as a decision or
  completion. Keep notification and dispatch state separate, deduplicated
  by attempt and actionable transition, not by transport event.
- Passive reads must not acquire SessionControl. Store waiting continuations
  outside the worker inbox until safe dispatch, with explicit stop fencing and
  current authority. Never resubmit after uncertainty. A later ADR must settle
  authenticated remote execution, outcome publication and recovery before
  enabling those actions. The M6 allowlist stays closed to execution.
