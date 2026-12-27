# Pi Pocket × pi-mesh — acceptance roadmap

**Transition:** [ADR 0035](../docs/adr/0035-roam-session-host.md) moves future work to the [Roam evaluation](roam-roadmap.md). Keep this track as a record of the Pocket baseline, including the unfinished M4 checks.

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

## M3.5 — Cross-host cooperation and delegation

[Implemented and verified on Artemis → Phobos](m3-5-verification.md) through the paired Pocket service. Native phone UI reconnect remains an M4 check.

[Decision and implementation order](../docs/adr/0033-cross-host-cooperation.md). Test from an actual Pocket-managed planner, not just the CLI. Keep the execution and messaging services separate.

1. **Read a result.** With a real `session.read` fixture, show that the planner sees a worker-only marker, its entry ID and the resume cursor. Read again from the cursor: no repeated marker. Test mixed content, tool-only entries, truncation and the default count-only response. Removing the assistant text must fail the marker assertion.
2. **Delegate once.** On an authorized test pair, give B a disposable project with a marker not disclosed in A's prompt. From A hand off a read-only task to B, record all four handles and verify exactly one new job on B and none on A. Disconnect Pocket, reconnect to the same planner, retrieve B's marker, steer the same job for a second observation and verify repeated stop. No chat delivery or control plane is required for the result.
3. **Cooperate without spawning.** Ask an existing session on B for an independent observation and receive its correlated reply on A. Verify no new managed job. Withdraw participation and verify live discovery, targeted delivery and outbound tools stop working while the originating client retains control. Re-enable and repeat the positive case.
4. **Fail safely.** Exercise closed execution (`-32102`), ordinary rejection, offline peer and dropped acceptance reply. Check actual start counts, including one accepted job behind the dropped reply. Never resubmit or switch hosts. With only chat presence, check that the worker is not steerable via that lease.

## M4 — Daily-driver trial

Plan on desktop, delegate to another node, disconnect, restart Pocket, answer a pending decision from a phone via WireGuard, steer the worker and continue the original conversation on desktop. Compare session identities, transcript and running processes before and after. Keep Paseo available until this passes without SSH or terminal intervention. Defer daemon restart recovery, simultaneous terminal writers and bundled distribution.

**Status (2026-12-27): in progress.** A planner is driven from a second Mac (`io`) with periodic phone checks, and the two sessions since the Pocket Traefik fix were steered from the phone. Not yet recorded for this gate: answering a pending decision from the phone over WireGuard, the before/after identity, transcript and process comparison, and counting how much still needs SSH.
