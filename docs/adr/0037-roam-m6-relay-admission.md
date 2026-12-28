# ADR 0037 — Carry chat admission across the local Roam relay

Status: **accepted for isolated M6 only.** The accepted
[ADR 0036](0036-roam-m6-admission.md) still permits stock Roam to wake the exact
existing, opted-in session after an authorized send. This decision is about
proving that authorization at the Roam endpoint, not changing when it may wake.

## Gap

The existing agent authenticates and gates `intercom.send` before writing to
the secondary broker. The broker does not authenticate the agent's send as a
new command admission: it accepts local clients subject to same-UID filesystem
permissions, echoes client-chosen sender labels, and carries no proof of the
original A2A caller or gate result. A signed `session.presence` lease proves
which endpoint is exported, not who sent a message to it. Exact live delivery
prevents substitution; it does not prove sender authority.

[ADR 0023](0023-intercom-as-a-local-channel.md) treats broker messages as
untrusted and gives them no authority. The installed stock Roam
`SessionControl.send` is a trusted-server call: it does not check the mesh
caller and can wake the worker before a turn is placed. Calling it from a
broker callback based on a claimed sender name, PID or broker endpoint ID would
create an alternate wake path outside the existing agent gate.

## Decision

1. **The destination agent admits; the broker only notifies.** Use the
   existing authenticated A2A `intercom.send` execution gate. Only for a
   currently exported Roam session, require the exact selector and a distinct
   Roam binding established via authenticated local registration, never a
   broker flag or display name. No legacy alias or plaintext fallback into a
   Roam endpoint. Leave terminal and Pocket delivery unchanged.
2. **Keep the authoritative input in the agent.** Immediately before exact
   submission create a bounded, volatile, single-use record: original principal
   kind and ID from the gate, destination session, broker, export generation,
   endpoint epoch, original text and deadline. Peer IDs remain swarm claims,
   not individually authenticated identities ([ADR 0007](0007-per-request-hmac.md)).
   Use an unpredictable, unique correlation ID. Send only the opaque notice
   via Intercom, never the text, claimed author or a bearer grant. Reject on
   capacity exhaustion; expire within 30 seconds. Invalidate on withdrawal,
   rebind or restart. No persistence or logging of pending contents.
3. **Claim over the existing authenticated agent path.** Roam's server facet
   uses a local-only A2A claim skill over actual loopback with the local swarm
   identity, as for `session.presence`. Verify the configured local agent,
   not an address supplied in a notice. Bind the claim to the current export
   using independent registration evidence kept off the broker, not merely
   knowledge of the correlation ID. Reject paired, remote, unsigned, malformed
   and stale claims. Do not expose this capability to the browser or a model.
   No new listener or cross-host envelope. Document the skill in PROTOCOL.
4. **Revalidate and consume before returning data.** Match the exact current
   lease, export generation, broker and endpoint epoch. Recheck the original
   principal's current `intercom.send` gate, not the local claimant's grant.
   Check expiry and consume atomically: two racing claims yield at most one
   successful result. Return only the stored text and attribution to the
   admitted facet. All other outcomes disclose neither. Ignore unsolicited
   broker text. A copied notification can never choose a target or payload.
5. **Route once, fail closed.** Immediately before stock `SessionControl.send`,
   the facet rechecks the exact session, current export consent and explicit
   stop. Label input as mesh text, never as the local owner. Use a stable
   request ID for the admission. No second writer, job, session or fallback.
   Broker delivery is not proof of injection. A lost reply or crash after
   claim can lose a message: report unknown, never automatically retry or
   recreate an admission. Do not claim exactly-once delivery.

This limits what an untrusted broker can authorize, not what a compromised
local account with access to mesh credentials can do. Keep the trial isolated
and follow ADR 0036. No M7 or production changes.

## Alternatives

- **Trust the secondary broker's labels:** reject. Its filesystem boundary
  does not prove an original caller or an execution grant. The [stock broker
  probe](../../experiments/roam/README.md#stock-intercom-check) shows two local
  connections can legitimately send under the same label.
- **Call a new Roam HTTP endpoint from the agent:** not proposed. It requires a
  new authenticated cross-product endpoint and handling a second request path,
  instead of using the existing broker and agent listener.

## Acceptance

An admitted exact send with an open grant can wake the same retired session.
Inject an otherwise identical broker frame without an available admission
record and verify it wakes nothing. Test wrong principal, altered bytes,
wrong export/same id, expired record, revoked grant/lease, concurrent claims,
capacity exhaustion, agent restart, wrong claimant, replay, legacy alias,
explicit stop and lost reply. Each refusal must preserve a same-session
positive control, zero replacement sessions/jobs and no fallback. Verify stock
Roam destination login and viewer authorization independently of mesh chat.

Check the broker capture contains neither message text nor grant material.
Mutate the gate recheck and atomic consume independently; require the named
revocation and duplicate-delivery assertions to fail. Retain the stock terminal
and Pocket delivery tests as positive controls.
