# ADR 0025 — Execution authority for swarm peers and paired clients

Status: **accepted** — the operator chose option A, a trusted swarm for v1.
This preserves the existing protocol, credentials and pairing scheme. Independent
machine identities require a separate decision.

## Context

M1.2 asks whether read, spawn, handoff, steer, abort and stop can be granted
independently to an agent peer versus a paired human-facing client. The existing
model already gives four different facts:

1. **Swarm membership is one shared secret.** Every member holds the same key;
   `X-Pi-Mesh-Peer` is bound into the request proof, but any key holder can
   mint a proof for any claimed id (ADR 0007 decision 7; `docs/SECURITY.md:89-95`).
   ADR 0007 says a claimed peer id is a routing label, not an authenticated
   identity. ADR 0008 decision 3 therefore calls the optional
   `--allow-execution=<peer-id,...>` list a convenience, not an authorization
   boundary; the machine-wide opt-in is what protects the machine.
2. **A paired control id is different.** Pairing derives a per-agent credential
   from the single-use token and handshake transcript; the agent verifies a
   paired id with that credential and does **not** fall back to the swarm key
   (`docs/PROTOCOL.md:381-419`; `packages/agent/src/server.ts:656-720`,
   `packages/agent/test/server.test.ts:526-576`). ADR 0013 therefore makes
   `--allow-execution=<control-id>` a real boundary and requires two independent
   grants: the dashboard token to ask, the agent opt-in to allow. Pairing alone
   never grants execution. **Recorded limitation:** credential lookup compares
   the claimed id with exact equality
   (`packages/agent/src/server.ts:677-679`) while the execution policy matches
   ids case-insensitively (`packages/agent/src/spawn-policy.ts:106-113`), so
   authentication and authorization do not normalize identity the same way.
   The paired-control guarantee below is therefore qualified to the exact,
   canonical id form pending a separate identity-normalization decision.
3. **The terminal's authority is the machine's, not the session's.** A Pi
   session's `mesh` tool signs with the machine's swarm identity and key; there
   is no per-session principal, and a client's own dashboard token or terminal
   ownership does not travel with the request (`docs/SECURITY.md:290-301`;
   `packages/pi-overseer/mesh.ts:109-125,411-541`). `mesh.handoff` delegates to
   the receiver's `process.spawn` inside the same handler, preserving the direct
   caller's `_peerId`; the receiver's dispatch gate has already checked that
   direct caller (`packages/agent/src/skills.ts:682-739`; `server.ts:839-859`).
4. **The dashboard has its own gate and transport rule.** Execution routes
   require the dashboard token and a confidential connection (TLS-terminated or
   loopback), else `403 confidential_transport_required` before any agent call
   (ADR 0014; `packages/control-plane/src/server.ts:484-500,1041-1050`).
   `stop` and `abort` remain ungated on the agent (ADR 0008 §5), so ADR 0014 is
   what protects them on the control plane. A WireGuard endpoint is still a
   non-loopback caller and does not satisfy confidentiality by itself.

Thus independent enforcement is possible for **paired control ids** (credential
bound, subject to the recorded identity-normalization limitation), but not for
**swarm peers** while all members share one key and a claimed peer id is
unauthenticated. Delegating a grant from an initiating client
to an agent would also contradict the existing single-gate model: the receiving
machine can only evaluate the direct principal it authenticated.

## Decision

1. **Swarm-peer execution authority is machine-wide in v1.** The only real
   execution grant for swarm peers is the destination's explicit opt-in
   (`--allow-execution`, or lower-precedence `PI_MESH_ALLOW_SPAWN`). An
   execution skill is refused with `-32102` when that opt-in is absent or does
   not admit the claimed peer id. A per-peer-id list may scope the operator's
   own agents, but it is **not** an independent per-peer grant, must not be
   described or tested as an authorization boundary, and does not protect
   against a compromised member.
2. **Paired control ids are independently grantable for exact canonical ids.**
   Because a paired `controlId` is credential-bound,
   `--allow-execution=<control-id>` may grant execution to that paired client
   independently, under ADR 0013's two-grant model. A different paired control
   id, or a swarm-key request claiming a control id, must not inherit that
   grant (the latter is refused by the no-swarm-key-fallback rule). This
   guarantee is qualified pending a separate identity-normalization decision:
   tests pin the exact-id allow/deny boundary and do not claim anything about
   case-variant claims, and no product change to normalization is made here.
3. **Delegation is authorized as the direct agent principal, never as an
   initiating client.** When A's terminal session hands work to B, B evaluates
   A's agent authority (its authenticated or claimed swarm identity under B's
   machine policy). No terminal-session grant, dashboard token, or paired
   control credential of whoever drove A travels to B. There is no per-session
   execution principal in v1, and this ADR adds none.
4. **Keep the existing split for reads and reducing operations.**
   Swarm membership continues to grant reads (subject to each skill's machine
   requirement, e.g. a JobManager); `session.abort` and `process.stop` remain
   ungated on the agent and job-id-scoped, while the control plane continues to
   require its token and confidential transport for its execution routes. There
   is one execution gate (`gateExecution` / `assertExecutionAllowed`), no second
   gate, and no new pairing scheme.
5. **Machine opt-in, caller identity and project containment remain distinct.**
   Workspace realpath containment on `process.spawn`/`mesh.handoff` is an
   accident guard and project selector, not a per-project authorization or
   sandbox; do not add a parallel project allowlist to the control plane.

### Known limitation — identity normalization (separate decision required)

Credential lookup matches the stored `controlId` exactly
(`packages/agent/src/server.ts:677-679`) while execution policy matching is
case-insensitive (`packages/agent/src/spawn-policy.ts:106-113`). A case-variant
id can therefore be classified differently by authentication and authorization.
This ADR records that discrepancy and qualifies decision 2; it does not settle
the fix or authorize a product change in this lane. Aligning the two paths (or
rejecting non-canonical ids) needs a separate accepted decision. Until one lands,
the paired-control guarantee applies to exact canonical ids only, and the M1.2
regressions deliberately include no case-variant exploit probe.

### Outside the accepted scope

Do not make any change that (a) enforces `--allow-execution=<peer-id>` as an independent
authorization boundary for swarm peers, (b) introduces per-session execution
authority or forwards an initiating client's grant through delegation, (c)
replaces the single dispatch gate or the pairing protocol, (d) claims the
shared-key peer list proves distinct peer identity, or (e) changes identity
normalization between credential lookup and policy matching. If independent per-peer
grants for swarm members are required, that needs a separate accepted decision
and an authenticated per-peer credential mechanism; it is out of scope here.
M1.2 regression tests should instead pin the actual machine-wide grant,
paired-control boundary, loopback non-exception, no-extra-job/transcript denial,
and dashboard TLS/loopback rule.

## Consequences

- A member that holds the swarm key can execute on a machine that opted in to
  any member, or that opted in to an id the member can claim. Only the
  machine-wide opt-in bounds that risk; a per-peer list is convenience.
- A paired control id allowlist is meaningful for exact canonical ids because
  its credential is distinct; losing or copying the control-plane database
  remains equivalent to execution on every agent that allowlisted that control
  id (ADR 0013 residual risk), constrained by ADR 0014's confidential transport.
  That guarantee is qualified by the identity-normalization limitation above
  until a separate decision aligns credential lookup and policy matching.
- Delegation remains simple and auditable: the receiver's gate sees the direct
  agent principal and nothing from the initiating human/client. Tests that
  mutate the direct caller's identity, the gate position, or credential lookup
  must fail by name.
- The existing gap that a gate-closed CLI daemon has no `JobManager` (so ungated
  `stop`/`abort` answer `-32004` rather than stopping tracked work) is unchanged
  by this decision and remains an explicit M1.2/M1.4 finding.
