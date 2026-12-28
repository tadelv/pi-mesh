# ADR 0036 — Let authorized chat wake an existing Roam session

Status: **Accepted for isolated M6 only.** No deployment or M7 approval.

[ADR 0035](0035-roam-session-host.md) gives Roam ownership of worker lifetime.
A session can outlive its worker. Chat addresses an existing session; delegation
requests new work under a separate grant. The missing-recipient rule in
[ADR 0033](0033-cross-host-cooperation.md) still forbids creating a replacement.

## Why not require an already-running worker?

Stock Roam 1.12.0 `SessionControl.send` can start the destination session's
worker after idle retirement. This is expected, not a failed-chat fallback.
Requiring a live worker makes reachability depend on an idle timer and a
pre-send state check races retirement. Keep the session addressable through
retirement without keeping its worker alive. Roam owns the wake and the writer.

- **Disclosure and authority:** [ADR 0024](0024-mesh-session-presence.md) ties
  terminal participation to an authenticated lease. It does not say whether
  installing a Roam plugin publishes existing Private or shared sessions to the
  swarm, or whether a signed-in Roam Participant may act as the local swarm
  identity. Roam's normal viewer rights do not answer either question.
- **Identity and navigation:** [ADR 0033](0033-cross-host-cooperation.md) calls
  for the host and full session ID. Current `intercom.send` also matches names:
  passing an ID as `to` is not an exact-ID contract if that ID is absent and a
  different endpoint has that exact string as its name. Peer discovery also does
  not supply an operator-approved Roam web origin. Stock `/at/w/<session-id>`
  resolves a session on the destination, but cannot select the destination.

## Decision for isolated M6

1. **Explicit export, owner only.** Default all Roam sessions to not exported.
   The local Roam installation owner explicitly enables participation per
   session, with a warning that other authenticated mesh members can see its
   exported metadata. On every Roam request, check the current installation
   owner before using the local mesh client. Do not derive a mesh identity from
   a browser identity or give mesh authority to someone solely because they
   hold a role on a shared session. Opt-out blocks inbound and outbound mesh
   operations for the session; it does not change Roam sharing or local chat.
   Keep the terminal opt-out defaults and the existing destination execution
   gate unchanged.
2. **Deliver to the exact existing session.** The destination checks the
   authenticated caller's current `intercom.send` execution grant, binding,
   export consent and session existence before routing a labelled text input
   via Roam. Attribute the mesh sender; never impersonate a local owner. Idle
   retirement is not opt-out. Only the admitted send may cause a wake, never
   discovery, listing, lease renewal or a denied send. Respect explicit stops.
   No create, resume-by-file, handoff, steer, abort or stop authority follows
   from chat. A lost reply may follow a wake; report unknown, do not resend.
3. **Keep the endpoint distinct from job ownership.** For the disposable trial,
   use [ADR 0031](0031-secondary-intercom-broker.md)'s existing secondary broker
   capability on an isolated agent that has no Pocket broker. Use a server-side endpoint with a signed presence
   lease; bind the epoch to the export, not the ephemeral worker PID. Do not
   move or replace a Pocket broker or allow a Roam lease to unlock primary job
   visibility or control. Extend the existing gated A2A `intercom.send` with an
   explicit exact-ID selector if stock broker interoperability requires it;
   preserve legacy `to` semantics for existing clients. Never fall back by
   name, peer or capability when the exact target is absent or outcome unknown.
   Do not design production broker coexistence in M6.
4. **Pin browser destinations locally.** Keep an operator-configured mapping
   of exact verified peer IDs to distinct Roam HTTPS origins. This is browser
   routing, not another source of mesh peer addresses. Never take origins from
   chat, mDNS, display names or remote responses. A link contains that origin
   and only the encoded session ID in the stock arrival path; no sign-in tokens,
   credentials, invitations, query or fragment. A terminal row has no Roam link.
   Roam makes its usual destination login and session-role checks. Missing or
   ambiguous binding means no link; a host going offline never selects another.
   HTTP loopback is for the disposable test harness only; no plaintext LAN.

## Acceptance before any runtime work is claimed complete

- Two independent isolated hosts, authenticated A2A, plus a manually started
  terminal Pi: positive discovery and chat, then withdraw and refuse both
  directions without changing local chat. An unsigned request and a signed-in
  non-owner must not obtain the mesh listing through Roam.
- For a warm, idle-retired and concurrently retiring worker, prove one
  authorized send reaches the same session and history exactly once. Observe
  the retired worker gone first, then its replacement. No new session or job.
- Close the grant, withdraw consent, remove the recipient, rebind an endpoint
  and present a same-name decoy in separate tests. Verify refusal before wake
  and no delivery or fallback. Test stale queued delivery and a lost reply.
  Prove presence and chat cannot invoke control, even with an execution grant.
- Open the exact destination as a Viewer; revoke or omit access and follow the
  same link to a refusal. Stop the destination with a same-name session still
  open elsewhere and prove no fallback. Assert link origin, path and absence
  of credentials; verify no transcript is fetched by the source.

The stock compatibility checks in
[`experiments/roam`](../../experiments/roam/README.md) prove the first-hop Roam
contracts only. If a safe sender identity or admission boundary cannot be
implemented, report that gap rather than weakening the checks.
