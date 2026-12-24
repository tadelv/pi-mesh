# ADR 0024 — Separate live mesh presence from process ownership

Status: operator accepted the participation boundary for [integration M1](../../tasks/pi-mesh-integration-m1.md). The registration protocol (local-only `session.presence` skill and its volatile lease) is accepted and implemented on the daemon side; the extension client (registration, renewal, switch, opt-out, shutdown) is implemented. M1.3 slice 3 visibility enforcement is implemented for remote `intercom.list`, `intercom.send`, `process.list` and `mesh.watch` job frames (ADR 0023 amendment). M1.3 slice 4 origin binding and revocation is implemented: jobs record the authenticated origin kind and exact id at spawn/resume/handoff, remote known-id `session.steer`/`session.set_model` fail closed without an active lease unless the verified paired origin holds the current grant, and the kind-aware visibility predicate rejects a matching label with the wrong origin kind. The operator uses Atuin Threads for captured history; that is neither live registration nor a requirement to expose transcripts over the mesh.

A manually launched Pi can appear in the local Intercom broker without being a daemon job (ADR 0023). Treating broker discovery as consent to join the mesh would make the extension's opt-out ineffective; treating it as ownership could let a client stop a terminal it did not start.

## Accepted boundary

Register live presence by default when the mesh extension is enabled. Opting out withdraws that session from mesh live presence and direct live contact, not local Intercom, historical session reads or management of jobs the daemon started. Presence alone grants no execution authority. No second transcript writer.

**Option A accepted: the originating human retains control.** A daemon-managed session can opt out locally. The daemon keeps tracking the existing job. Its originating human can still view the conversation, prompt, steer, abort and stop through the originating client, subject to current authorization. Opt-out neither grants new access nor overrides revocation. A delegated agent is not the originating human.

Opt-out removes the session from agent-facing live discovery, blocks incoming agent messages and targeted delegation, and disables that session's outbound mesh tools. Intercom-only sessions do not join automatically. Local Intercom and historical access remain separate. This is a collaboration setting, not a sandbox against a trusted machine operator.

## Accepted identity boundary — no mesh user accounts

Mesh authenticates the paired client, not the person at its screen. Pocket owns user authentication, sharing and per-conversation access. On each operation it must authorize the current viewer; the daemon separately verifies the client and current grant. A second human sharing a client is not a new mesh principal. Never send a human identifier as proof of authority. No Pocket dependency in M1.

## Accepted emergency control — option C

Opt-out does not change ADR 0025's emergency controls. Any authenticated swarm member with a known managed job ID can still call `session.abort` or `process.stop` without a spawn grant. This does not restore discovery, messaging or steering, or apply to unmanaged terminals. Keep dashboard token and transport checks. An opted-out session's own mesh tools stay disabled; this exception concerns incoming requests from other clients.

## Registration protocol — accepted (daemon and extension client implemented; visibility enforcement pending)

### Wire operation

Registration is one ungated local skill on the existing agent listener,
`session.presence`, reached through the existing signed A2A `message/send` path:

    input:  { action: "register" | "renew" | "withdraw",
              session_id: string, instance_id: string }
    output: { active: boolean }

No new listener, route, pairing flow or message envelope is added. The skill is
**local-only**: it is classified in the agent's one skill table but deliberately
excluded from `servedSkills`, the agent card and mDNS `caps`. It is therefore not
advertised on the LAN. (`docs/PROTOCOL.md` carries the exact contract.)

### Authenticated local path

A request is accepted only when **all** of these hold:

1. the TCP connection's actual remote address is loopback (`127.0.0.0/8`, `::1`
or IPv4-mapped `::ffff:127.x.x.x`), read from the socket rather than a header;
2. the request passed the existing swarm-key request proof and is therefore a
`peer` principal; and
3. the authenticated peer id is the agent's **own** local swarm identity.

A paired control credential over loopback is refused, a swarm member reaching
the agent from a non-loopback address is refused even with a valid proof, and an
absent/unauthenticated transport is refused. The refusal is `-32100`
(`PI_MESH_UNAUTHORIZED`). This is a trusted-host collaboration signal: the swarm
key is shared, so any key holder could claim the local id, but a remote holder
still cannot pass the actual-loopback check and the claim is not proof of process
ownership. Bind the Pi session ID to a fresh per-session-instance ID; never use
project, title or PID alone. No local Intercom change, no transcript writer and
no `JobRecord` are involved.

### Volatile bounded lease

The daemon holds one volatile, non-persisted in-memory map
`session_id -> { instance_id, expires_at }`. The lease lifetime is **45 seconds**
measured by the daemon's **monotonic** clock (`performance.now()`), never wall
clock time. The extension renews nominally every 15 seconds. The map has a hard
registration bound (default 1024 live leases); expired entries are pruned before
the bound is applied and excess *new* registrations are refused with
`{ active: false }` rather than evicting a live session. Updates are serialized in
the single-threaded daemon (each store operation is synchronous and atomic).

`active` means **this `instance_id` holds an active lease for `session_id` after
the call**:

- `register`: no live lease -> create it (`{active:true}`); same instance id ->
  idempotent refresh (`{active:true}`); a *different* live instance -> refused
  (`{active:false}`) and never displaced; table full of live leases -> refused
  (`{active:false}`), nothing evicted.
- `renew`: missing or expired lease -> `{active:false}` (the client may register
  again); matching instance -> extend to `now + 45s` (`{active:true}`); an active
  replacement with a different instance id -> `{active:false}` and unchanged.
- `withdraw`: matching instance -> delete the lease and return `{active:false}`;
  missing, expired or stale instance -> `{active:false}` and no change to any
  replacement. The successful HTTP response is the acknowledgement the extension
  waits for; if unreachable, withdrawal stays unconfirmed until expiry.

A lease is live while `now < expires_at`; at exactly 45 seconds from its last
refresh it is expired. Expired entries are removed lazily on the next operation.
A stale instance's renew or withdraw can never change a replacement because both
require the stored instance id to match. A daemon restart starts with an empty
map, so the first renew returns `{active:false}` and the client registers again.
A clean exit withdraws its own lease; a crash leaves at most 45 seconds of lease
to expire.

### Remaining decisions before enforcement (slice 3)

- **Opt-out:** disable outbound mesh tools immediately in the extension and
  withdraw the lease on opt-out or clean exit. No active lease means no
  agent-facing live contact. Opting back in starts a fresh registration. No local
  Intercom change.
- **Visibility (implemented, slice 3):** amend ADR 0023 so remote
  `intercom.list` exposes only registered live broker sessions. Resolve aliases
  before applying the same check to `intercom.send`; refuse unknown, ambiguous or
  hidden targets without delivery, pinning both broker id and `endpointEpoch`
  with the lease rechecked synchronously immediately before the broker write.
  This is pre-submission control: a submitted message is broker-owned and
  broker-side queued delivery can outlive a later withdraw/expiry. An existing
  Intercom-only installation stops appearing remotely. File-derived history is
  not presence. Filter live job data in `mesh.watch` (before diffing, so opt-out
  emits `job-removed` and re-entry emits `job` with no hidden payload queued) and
  `process.list` consistently; do not infer consent from a transcript. Malformed
  principal markers on these filtered skills are refused (`-32602`), never
  treated as an unfiltered local call.
- **Managed jobs (implemented, slice 4):** keep lifecycle tracking independent
  of leases. Job creation by `process.spawn`, `session.resume` and
  `mesh.handoff` records `originKind` (`control` or `peer`) alongside the exact
  `peerId`; a swarm label is never promoted to a paired origin. For an opted-out
  or expired job, remote known-id `session.steer` and `session.set_model` fail
  closed (`-32100`) unless the caller is the verified originating paired
  control with the exact stored id and the execution gate has already allowed
  it; an active lease retains ordinary authorized collaboration. The shared
  gate always runs first (`-32102` when closed). Visibility checks the stored
  origin kind as well as the exact id, never just a matching label. Credential
  removal is checked on each new request (`-32100`), with no alternate auth
  path. `session.abort` and `process.stop` stay ungated and job-id-scoped for
  authenticated peers, including repeated stop; a swarm-origin job has no
  authenticated human origin.

## Required before protocol acceptance

Identify how the caller is bound to the originating client and job. ADR 0025 does not provide per-human identities: a paired client ID alone cannot distinguish users sharing a client. Test that the authorized origin retains control, another agent cannot steer by a previously known job ID, and a revoked origin loses access. With the same job ID, verify an authenticated non-origin peer cannot steer but can abort and stop. Reject unauthenticated calls; repeated stop remains successful.

Decide how the daemon learns and expires participation, including clean exit, crash and session changes. Specify what existing `intercom.list` and `intercom.send` callers see for opted-out and legacy sessions, and whether a change to ADR 0023 is required. Compare broker-only discovery with explicit registration. Document compatibility, settings scope and the authenticated path in the decision before adding wire operations. Do not equate an absent extension with explicit consent.
