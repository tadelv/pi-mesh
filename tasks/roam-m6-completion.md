# M6 completion — make the trial installable, keep federation optional

**M6.1–M6.6 complete; attended canary withdrawn and rolled back. No permanent deployment.** [Roadmap](roam-roadmap.md) · [Hardware evidence](roam-m6-phobos-verification.md) · [M7 handoff](roam-status-m7.md)

## Starting point

The corrected implementation `1ab92b6` passed on Phobos and Artemis using disposable identities, isolated agents, synthetic registry entries and temporary SSH forwards. The two-host test proved message delivery **after** retirement; the local harness separately exercised delivery **during** retirement. Neither proves persistent transport, automatic peer resolution, or deployment into a real Roam installation. A successful browser HTTPS request proves none of those either.

The runtime belongs to pi-mesh; Roam owns each session and worker. The current native panel stays usable on its own. The future `pi-roam-federation` is an optional **consumer**, not the authority for chat, discovery, execution or credentials. Start with a human opening an exported conversation on its owner host. Do not copy history or promise access to every project on every machine.

## Work in dependency order

| Slice | Work and boundary | Required evidence |
| --- | --- | --- |
| M6.1 Transport decision | Review [ADR 0039](../docs/adr/0039-roam-confidential-transport.md) and inventory the secondary broker on **each** host. Resolve certificate ownership, rotation, discovery binding and disable procedure before implementing. | Two documented operator-approved host bindings; no secrets in Git. If the broker slot is occupied, stop rather than displacing Pocket. |
| M6.2 Confidential path | After approval, implement the narrowly scoped transport in the existing agent and Node client. Update protocol, security and deployment docs. Do not change the default LAN profile or turn discovery into a grant. | Positive list/send on the real transport; deny remote local-only calls, unapproved certs, mismatched peer, expired credentials and downgrade. Re-run terminal and Pocket controls. |
| M6.3 Navigation contract | Review [ADR 0040](../docs/adr/0040-roam-federation-boundary.md). Extract the read-only projection from the existing provider; consume it in the current pane and a minimal test consumer. Can proceed independently of M6.2. | Owner + active source required. No sends or lifecycle methods in the projection. Withdraw mid-read, re-export, duplicate names, stale peer, terminal-only row, missing provider and wrong version all have explicit tests. |
| M6.4 Packaging | Package the provider and contract so a clean stock Roam 1.12.0 instance can load them **without** the harness's workspace symlinks or injected environment. Document server-only configuration and required startup order. | Clean installation, reload, removal and restart on disposable state. No inherited participation after restart. Mesh works with no navigator; standalone terminal mesh works with no Roam. |
| M6.5 Physical release gate | Repeat the corrected trials with the packaged build, actual discovery, real confidential transport and exact HTTPS browser origins. Preserve isolation from daily sessions. | Record commit, runtime versions and tests below on both machines. No SSH port forwarding for this gate. |
| M6.6 Canary | Only after sign-off, enable on one test session per persistent host. Keep browser access, credentials, Pocket and unrelated jobs intact. | Operator opens the intended session on desktop and phone, verifies withdrawal and restores the previous configuration. No fleet cutover. |

## Implementation map

- `packages/agent/src/server.ts`: `localSwarmAllowed` and `isConfidentialRequest` are different checks. Origin classification must survive every transport. `packages/agent/src/client.ts` constructs HTTP requests today. Identify each call path needed by this integration; do not broaden them all by accident.
- `experiments/roam/mesh-plugin/bridge.ts`: `peers()` currently accepts only loopback registry entries. Resolve current peers to approved secure destinations, not arbitrary supplied URLs. `list()` currently flattens rejected peer reads to zero rows; preserve per-peer unavailability without exposing private error text. Keep chat endpoint IDs separate from stable session IDs.
- `experiments/roam/mesh-plugin/contract.ts`, `contract.server.ts`, `server.ts` and `web.tsx`: split public read schema from privileged owner operations; keep `Bridge` private. Do not expand browser permissions or hand a second plugin the mesh client. Keep owner and export checks in force during asynchronous operations.
- `packages/agent/src/intercom.ts` and [ADR 0031](../docs/adr/0031-secondary-intercom-broker.md): check the actual secondary socket at startup, not just the configured path. Preserve the existing primary and secondary ownership rules. Production sharing of a single secondary slot is out of scope.

## Acceptance on two real hosts

1. With one host offline, listing reports unavailable rather than an empty success. Reconnect, discover the intended peer and export a disposable session on each. Verify neither listing nor refusal wakes a worker. Open a credential-free link as both an admitted Viewer and an unauthorized user.
2. Exercise chat in both directions, including after idle retirement. Run the coordinated retirement and withdrawal checks. Verify destination history, not just broker receipts. A refused, stopped or withdrawn target must not be replaced or woken. A lost reply stays unknown and is not resent.
3. Keep a manual terminal Pi present and confirm it remains chat-capable, has no Roam link and receives no plaintext for a withdrawn Roam address. Show fresh local interaction after opt-out. Compare job and session counts against non-empty controls.
4. Exercise a closed grant, revoke between submission and claim, disconnect and rotate a test certificate. Confirm no downgrade, wrong-host fallback or mistaken local-only permission. Break each control in an isolated test build and confirm the named assertion fails.
5. Reboot or restart the isolated services and test cold load and cleanup. Before any live restart inventory ongoing jobs; defer if a restart would terminate one. For rollback withdraw exports, disable the plugin and optional binding, restore prior configuration and verify existing terminal, Pocket and HTTPS paths. No deletion of sessions or credentials.

## Separate integration spike, not a gate on transport

[Prior art reviewed on Artemis](../docs/research/roam-federation-prior-art.md) identifies a complete paired-owner UI, a Mac-only switcher and upstream proposals. First try a **read-only `CodingRailSections` contribution** using the documented 1.12.0 hook. Use a disposable consumer of ADR 0040. Show a host grouping and two same-title conversations on different hosts. Confirm the selected host handles login, withdrawal clears the row, and an unavailable host cannot redirect to a namesake. Verify no worker starts on listing or link generation; opening the native destination is governed by Roam. Do not equate an offline roster with a withdrawn session. Keep project grouping out until its metadata has an explicit disclosure policy.

[Remote Sessions at 9453722](https://github.com/rolandkakonyi/pi-roam-remote-sessions/tree/9453722453ada1df2dcccf122947e32b6827b79b) already groups conversations by owner host. Its README documents 1.10/1.11, while its peer dependency range includes 1.12. That is not a compatibility test. Check whether a supported extension point can render navigable rows without its own pairing, transcript access or execution grant. If yes, compare an adapter with a small independent plugin. If no, reuse the interaction ideas only. Test with disposable state, not the live fleet. Do not add a competing identity system, cloud requirement, new pairing flow or remote-control surface as a side effect of M6.
