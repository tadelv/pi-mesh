# Pi Pocket × pi-mesh — proposed acceptance roadmap

[Vision](../docs/VISION.md) · [Evidence and constraints](../docs/research/pi-pocket-integration.md). Sequential gates, not shipped features. Resolve new protocol or authority decisions by ADR before implementation. Preserve existing native Pocket and dashboard behaviour.

## M0 — Scope only; no Pocket implementation

Choose a generic external-session backend for upstream Pocket. Move the original M0 prototype to M3. M1 and M2 must pass independently of Pocket or upstream acceptance. Use vanilla Pi from a terminal as the reference and Paseo where supported. Exercise managed jobs through the mesh daemon; a terminal or Paseo-only result is not proof of the mesh path. If an earlier gate genuinely depends on Pocket, document the blocker and revisit sequencing before implementing.

## M1 — One authorized execution path

[Five work items, dependencies and acceptance checks](pi-mesh-integration-m1.md). Start with M1.1, the two-node baseline.

- Specify paired-client permissions versus agent delegation. A disabled node or unauthorized viewer must refuse a real operation accepted by an authorized control. Keep execution on TLS or loopback, including on WireGuard.
- Start locally and remotely with project and model selection. Prompt, steer an active turn, abort and stop the correct job. Test two nodes with similar session names. Loss of a reply must not silently spawn twice or reroute locally.
- Verify required extensions under the actual daemon account. Register terminal presence by default; disable registration and verify live visibility changes without stopping Pi. Do not equate presence with control. Prove delegation A → B without Pocket or dashboard running.

## M2 — Decisions survive client disconnects

- Specify opt-in question delivery and response authorization. Exercise a real Pi choice, free text and a permission prompt. Keep unattended cancellation as a control. No automatic approval on failure.
- Disconnect all clients with a question outstanding, keeping the daemon and job alive. Restart the test client, reconnect from another device and answer it. The original process continues once. Race a second answer; reject it. Reject responses after expiry or job exit. Bound waits and show the outcome.
- Verify Overseer observes by default and only intervenes within explicit delegation. Escalate outside that scope; record who responded.

## M3 — Upstream Pocket integration and unified workspace

First implement the deferred ownership proof. Start a managed job outside Pocket. Through a generic external-session backend, show its identity, history and live output in Pocket's native conversation UI. Steer that same job with one writer and no Pocket model turn. Propose the API upstream; a separate panel or fork does not satisfy this gate.

Restart Pocket during output and again with a pending decision. Verify transcript recovery without duplicate turns and repeat M2 from Pocket. Disconnect the node: show offline, never substitute a local session. An unrelated Pocket user must see neither history nor updates.

Aggregate directly authorized nodes. Prioritize decisions, retain unread details and filter by machine/project. Distinguish stale, offline, waiting and working. Test LAN and explicit WireGuard addresses without multicast. A disconnected node must not block other conversations.

### Project selection and creation (approved)

Each node's operator configures allowed workspace roots locally. In Pocket, choose a node, browse within its roots, favourite a project or reopen a recent one. From the selected parent, create a new project directory and explicitly start Pi there. Creating a directory alone must not start a job. Verify the resulting working directory on the selected node.

The daemon enforces current authorization and containment for browsing, creation and launch, including favourites and recent paths. Reject traversal, escaping symlinks, revoked roots and existing-name collisions without modifying existing files. Pocket cannot add roots or fall back to its own filesystem. These are workspace controls, not a sandbox for Pi tools.

## M4 — Daily-driver trial

Plan on desktop, delegate to another node, disconnect, restart Pocket, answer a pending decision from a phone via WireGuard, steer the worker and continue the original conversation on desktop. Compare session identities, transcript and running processes before and after. Keep Paseo available until this passes without SSH or terminal intervention. Defer daemon restart recovery, simultaneous terminal writers and bundled distribution.
