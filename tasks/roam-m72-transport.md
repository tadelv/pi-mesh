# M7.2 — Isolated agent transport (ADR 0050)

Base: `01897979fa68ba10a9dff53529439468b9a143aa` on `feat/roam-m6`.
Scope: agent and protocol transport only. The destination fixture is a separate lane.

## Transport acceptance

- The injected `AgentServerOptions.roamDelegation` option binds a distinct,
  unadvertised native mTLS endpoint. No option means no listener or adapter.
  Both handshake steps use one exact binding. All RPCs require the pinned
  peer and the existing signed request proof. No fallback or extra surface.
- The only accepted skill is gated `message/send` for `roam.delegate`. It
  calls the shared agent execution policy as the original pinned peer with
  `roam.delegate` immediately before placement and when the destination calls
  `recheck` at worker claim. Shutdown invalidates outstanding callbacks;
  restarting does not reactivate them.
- See [the protocol](../docs/PROTOCOL.md#isolated-preauthorized-delegation-adr-0050-m72-experiment-only)
  for the exact tuple, validated acceptance and adapter obligations. Only
  verified acceptance can bind an origin; a lost or malformed reply does not
  prove anything about execution. No automatic resend, retry, or fallback.

## Evidence

Tests ran on Node v22.24.0 in disposable copies with fresh homes, generated
fixture certificates and synthetic keys, and real Node HTTPS over loopback. No live
agent or destination was contacted or restarted. The eight transport tests
passed in 12 standalone runs; the 50-case focused regression set passed.
Workspace build, typecheck, lint and format passed; the package suite passed
907 tests (4 skipped) and Chromium passed 33 tests. The first package run
under `/private/tmp` tripped the existing queue test's substring assertion on
`private` in the fixture cwd. That clause and the full suite passed from a
physical path without that substring; the queue test was not changed.

Named mutations were applied one at a time in a disposable copy. Each caused
the listed assertion to fail, not a harness timeout. Sources were restored.

| Mutation | Assertion that failed |
| --- | --- |
| `default-off-ordinary-refusal` | Loopback has no default delegation |
| `cross-profile-handshake` | Handshake isolation: delegation to ordinary |
| `allow-unpinned-leaf` | CA-valid but unpinned leaf refused |
| `widen-delegation-skill-surface` | Delegation refuses `message/send intercom.list` |
| `advertise-delegation` | Injected adapter is not advertised on the card |
| `allow-extra-tuple-fields` | Exact tuple: extra prompt |
| `skip-handoff-gate` | Handoff gate denies despite an authorized local identity |
| `freeze-worker-grant` | Worker-claim recheck with revoked grant fails closed |
| `allow-claim-after-close` | Shutdown revokes the old callback immediately |
| `trust-stale-pairing-generation` | Unrefreshed pairing generation cannot authorize the old peer claim |
| `accept-unsafe-decimal` | Unknown acceptance: unsafe decimal |

## Not proved in this lane

The adapter test verifies the boundary with an in-memory one-use approval and
reservation. The real destination must independently enforce approval and
persist the reservation, call `recheck` at actual worker claim, and prove
one-start and recovery fencing per ADR 0049. There is no actual Roam worker,
Durable submission or cross-host acceptance proof here. Nothing grants access
to transcript, outcomes, steering, stopping or approvals. No live enablement,
deployment, push or merge was performed.
