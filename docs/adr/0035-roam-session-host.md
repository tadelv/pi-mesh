# ADR 0035 — Let Roam host sessions and pi-mesh connect hosts

**Accepted for architecture and evaluation, not production cutover.** This
supersedes the experimental server/client target in [ADR 0020](0020-use-pi-durable-for-agent-spawning.md),
not its runtime baseline, compatibility requirements or safety checks.

The mesh should be able to ask Phobos to run a session even when Artemis later
goes offline. Run an independent Roam instance on each machine that hosts
managed sessions. Roam owns the session and its workers; Pi Durable owns the
conversation, queued inputs and recoverable execution state. Prefer Roam's own
UI for desktop and phone, subject to the [daily-driver trial](../../tasks/roam-roadmap.md).

## Why this split

- One central Roam server with SSH targets is not equivalent. In Roam 1.12.0
  the [runner](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/plugins/runner/README.md)
  runs workers on the server machine; [SSH](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/plugins/ssh/README.md)
  moves tools, not ownership of the session.
- Embedding Durable directly leaves us maintaining a supervisor. Keeping
  Pocket's external-session bridge as the permanent UI would still require
  translating every new session control. Neither removes enough responsibility.

## Boundaries

- pi-mesh retains discovery, authentication, pairing, presence, chat, delegation
  and enforcement of destination execution policy. Use authenticated A2A between
  nodes. A local Roam plugin is the first integration to evaluate, not a new
  unauthenticated listener. No central service or cloud account is required.
- Start with **federated navigation**: list participating sessions and open a
  managed session on its own host. The destination authenticates the viewer.
  A link grants no access. Do not mirror remote conversations or build another UI.
- Ordinary terminal Pi sessions remain first-class participants without Roam.
  They can join, opt out, chat and delegate. Presence never transfers ownership,
  permits remote control or promises browser attachment ([ADR 0024](0024-mesh-session-presence.md)).
  Chat never creates a session ([ADR 0033](0033-cross-host-cooperation.md)).
  Authorized chat can wake an existing Roam session’s idle-retired worker
  ([ADR 0036](0036-roam-m6-admission.md)).
- Pocket and the dashboard remain available during evaluation. They are
  compatibility references, not targets for new UI features. Keep the existing
  readers, grants, protocol and deployment until replacements are demonstrated.

## Before switching

The old [attachment spike](../research/pi-durable-attachment-spike.md) is not
Roam evidence. Verify shared views and one writer on Roam; record TUI attachment
separately, not as implied by terminal participation. Preserve ADR 0020's
promotion checks. In particular a recovered worker cannot bypass a closed
execution gate, and aborting a turn is not terminal stop. Resolve any unmet
contract or proposed change by ADR before implementing it. Require a separate
cutover decision based on fleet evidence and a net reduction in maintenance.
