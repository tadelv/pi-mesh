# ADR 0036 — Admit only live Roam endpoints to mesh federation

Status: **proposed — blocks M6 runtime implementation; no change to deployed policy.**
[ADR 0035](0035-roam-session-host.md) sets the direction; it does not decide how
Roam sharing maps to mesh consent, how to reach a worker without starting it, or
which web origin may be used for a peer. M5 authorizes isolated evaluation only.

## Why a decision is needed

- **Worker starts:** Stock Roam 1.12.0 `SessionControl.send` resolves a routed
  worker and can start it after retirement, even for an existing session. A
  `WorkerRunner.state()` check before calling it races retirement. Roam's native
  `pi.agent-to-agent` uses this path and also offers steering and stop under
  Roam's own network policy, not the mesh grant. Neither is an M6 transport.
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

## Proposed decision for isolated M6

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
2. **Delivery belongs to the running worker.** Have the Roam worker facet
   attach to a trusted local Intercom broker as an already-running endpoint.
   Use the pinned `/v1/worker` `WorkerRuntime` identity and `/v1/worker/harness`
   `SessionHarness` in that worker, not a server call routed to the session.
   Recheck exact endpoint identity, consent, harness readiness and the closing
   state on receipt, before a labelled, text-only follow-up. A turn in an
   existing worker is permitted by `intercom.send`'s current execution grant;
   starting, restarting, steering or stopping a worker is not. A missing or
   rebound endpoint is a refusal, never a request to create or wake anything.
   Enabling participation, listing, lease renewal and expiry do not open workers
   or keep them busy. No second conversation writer, new listener or remote
   lifecycle API.
3. **Keep the endpoint distinct from job ownership.** For the disposable trial,
   use [ADR 0031](0031-secondary-intercom-broker.md)'s existing secondary broker
   capability on an isolated agent that has no Pocket broker. Reuse the local
   signed presence lease and pin broker, session ID and endpoint epoch. Do not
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
- With a warm worker and an open destination grant, the chat test proves a
  labelled message reaches the same session, with a recorded original worker.
  Close the grant, retire the worker, and separately interleave retirement
  between target selection and delivery. A rebound ID, a stale broker queue
  delivery after opt-out, and a same-name decoy must deliver nothing; prove no
  replacement worker starts. Prove presence/chat cannot call control even if a
  grant exists, without changing existing emergency-control skills.
- Open the exact destination as a Viewer; revoke or omit access and follow the
  same link to a refusal. Stop the destination with a same-name session still
  open elsewhere and prove no fallback. Assert link origin, path and absence
  of credentials; verify no transcript is fetched by the source.

The stock compatibility checks in
[`experiments/roam`](../../experiments/roam/README.md) prove the first-hop Roam
contracts only. A maintainer must accept the disclosure, admission and origin
binding above before the plugin or A2A changes are implemented. If the existing
broker cannot support a worker-owned endpoint with a safe liveness fence,
stop and decide whether to pursue a non-starting upstream API. Do not use the
stock routed send as a fallback. No M7 or production cutover is approved here.
