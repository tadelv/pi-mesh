# ADR 0037 — Carry chat admission across the local Roam relay

Status: **proposed — blocks Roam delivery in isolated M6.** The accepted
[ADR 0036](0036-roam-m6-admission.md) still permits stock Roam to wake the exact
existing, opted-in session after an authorized send. This proposal is about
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

## Proposed decision

1. Keep the existing authenticated A2A `intercom.send` and its execution gate.
   For a Roam export only, allocate a bounded, short-lived, single-use local
   admission record immediately before broker submission. Bind it to the
   authenticated principal kind and exact ID, destination session, current
   export instance and endpoint epoch, and exact message bytes. Do not accept
   any of these claims from broker sender labels.
2. Give the broker only an opaque correlation ID with the message. Roam's server
   facet claims the corresponding record on the existing agent listener
   through a new local-only authenticated skill. Apply the same actual-loopback
   plus local-swarm-identity rule as `session.presence`. Check the current gate
   and lease at claim; consume the exact record once, without reissuing it.
   No new listener, credential, cross-host envelope or browser-visible token.
3. Roam checks current export consent, existence and explicit stop before
   calling the stock send. Use the admitted principal as labelled plugin
   authorship and a stable Roam request ID derived from the correlation ID.
   An unsolicited, mismatched, expired or reused delivery refuses before
   routing. A lost acknowledgement after submission is unknown, not a retry.
4. No change to terminal/Pocket Intercom. Keep remote callers on the old
   grant, and run the entire proof on disposable state and confidential
   transport as required by ADR 0036. No M7 or production coexistence work.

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
wrong export/same id, expired record, revoked grant/lease, duplicate claim,
explicit stop and lost reply. Each refusal must preserve a same-session
positive control, zero replacement sessions/jobs and no fallback. Verify stock
Roam destination login and viewer authorization independently of mesh chat.
