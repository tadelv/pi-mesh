# Integration M1 — Run and steer Pi across machines

[Roadmap](pi-pocket-roadmap.md) · [Research](../docs/research/pi-pocket-integration.md). This is not the historical `milestone-1.md`. These are proposed work items, not test results. No Pocket implementation, gateway, new dashboard, runtime migration or interactive approvals here.

## M1.1 — Establish the baseline (start here)

**Depends on:** nothing. **Deliverable:** repeatable two-node test procedure and capability matrix (works / missing / unverified) with command, version and observation per row.

- Use terminal Pi on A, daemon on A and B, disposable projects, no Pocket or control plane. Compare vanilla Pi with configured Pi under the actual service account. Paseo is optional comparison only.
- Exercise the [existing Overseer mesh tool](../packages/pi-overseer/README.md#L39-L45): peers, handoff, follow, steer, stop. Record which caller and credentials each path uses. Verify B starts from zero Pi jobs, reports a distinct session/job pair and produces a requested marker on B only. Repeat locally on A.
- Repeat with execution disabled on B. Require a policy refusal, not a connection failure. Record which extensions actually respond under RPC and whether terminal presence is visible via Intercom. Do not infer native loading from configuration files.

## M1.2 — Define and test execution authority

**Depends on:** M1.1. **Deliverable:** operation-by-caller matrix and policy regression tests for existing daemon handlers. Review ADRs 0008, 0013 and 0014.

- Cover read, spawn, handoff, steer, abort and stop for an agent peer and a paired human-facing client. Distinguish machine opt-in, caller authorization and project restrictions. Show an allowed operation and the corresponding denied case with no extra job or transcript turn.
- Verify delegation uses A's agent authority, never the initiating client's grant. A label under a shared swarm key is not proof of distinct identity. If independent grants cannot be enforced, open an ADR and block affected writes until approved. Do not introduce a second execution gate or pairing scheme.
- Preserve dashboard TLS/loopback requirements on WireGuard. Test existing dashboard policy separately; the terminal path must not depend on a dashboard.

## M1.3 — Make session participation configurable

**Depends on:** M1.1 and acceptance of [ADR 0024](../docs/adr/0024-mesh-session-presence.md); M1.2 before enabling control. **Deliverable:** extension setting, daemon integration and lifecycle tests. Reuse existing mesh tooling; do not register duplicate tool names.

- With two manual sessions in the same project, verify both appear once by default. Opt one out, verify only that session disappears from mesh live presence and cannot be contacted through the live route. Restore it without duplicates. Verify local Intercom still works.
- Exercise exit, crash cleanup within the approved expiry bound and daemon reconnect. A manual session must never gain a managed job ID through registration. Opting out of a daemon job's presence must not orphan it.

## M1.4 — Complete the managed-job controls

**Depends on:** M1.2. **Deliverable:** fill only missing controls identified in M1.1, with tests using the existing authenticated client and gated skills. Can proceed alongside M1.3.

- Select destination, allowed project and advertised model. Verify the destination's reported model and working directory. Reject an unavailable model or disallowed project without silently choosing a different target.
- Run jobs with similar names on A and B. Prompt an idle job, steer a running turn and observe the requested change on B only. Abort a turn and prove the job accepts another prompt. Stop twice successfully. Reject an unknown job without affecting A.
- Drop the reply after a start is accepted. Report uncertainty, reconcile against authoritative state and never automatically start again or fall back locally. Show one job. Do not infer message attribution from an unrelated transcript delta.

## M1.5 — Prove independent operation on real hosts

**Depends on:** M1.3 and M1.4. **Deliverable:** dated acceptance record, deployed revisions, Pi versions, redacted observations and outstanding gaps.

1. Run the baseline on LAN with the final candidate. Confirm a terminal on A delegates to B and follows the correct job without Pocket or dashboard.
2. Close the initiating client while B works. Reconnect from an authorized client over WireGuard using a configured address, without multicast. Observe the same job and new output; steer and stop it. Do not reopen its session file.
3. Repeat with B offline and with execution disabled. Distinguish unreachable from refused. Verify neither path starts work on A.

## Completion standard

For code changes run `pnpm -r build`, relevant Vitest suites and repository lint/format checks. Update protocol and public docs for changed contracts. Follow [GOTCHAS](../docs/GOTCHAS.md): break each protected behaviour and confirm the named assertion fails. Record skipped real-Pi cases as unverified, not passing. M2 owns human dialogs; M3 owns Pocket integration.
