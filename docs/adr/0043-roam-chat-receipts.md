# ADR 0043 — Confirm Roam chat at the destination, not at the broker

**Accepted for post-M6 implementation.** This does not authorize deployment.

[ADR 0037](0037-roam-m6-relay-admission.md) admits input, but neither a claim
nor a broker response proves Roam accepted it. The exact sender may see
`accepted` only when the current destination facet acknowledges a successful,
awaited Roam `SessionControl.send`. This is not a turn-start or completion
receipt. No proof means `unknown` after submission, not cancellation or retry.

The opt-in local claim returns a separate random one-use capability in addition
to the existing input. `intercom.ack` requires the same authenticated actual
loopback boundary as claim and the same exact notice, endpoint and private
instance. Only the claim capability can acknowledge; the agent binds it to the
active export generation and broker epoch and rechecks the original sender's
current grant. The ack handler never places input. None of the claim/ack
payload travels through the broker, remote-only TLS or the browser. Terminal
and Pocket delivery, legacy Roam claims and the remote-only allowlist are
unchanged.

Keep proof and waiters in the admission's bounded volatile state. Keep the
30-second admission TTL separate from the shorter synchronous receipt budget;
losing the reply cannot undo an already submitted input. Expiry, withdrawal,
rebind, gate revocation and agent close fail closed. Record proof even if it
arrives before the sender begins waiting; consume the capability once and
never use another send to resolve uncertainty.
