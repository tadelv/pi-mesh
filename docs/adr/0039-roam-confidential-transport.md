# ADR 0039 — Preserve remote origin on confidential mesh calls

**Proposed for the next M6 trial.** No new service, wire change or live install is approved by this note. [ADR 0037](0037-roam-m6-relay-admission.md) still governs local claims.

## Problem

The [two-Mac proof](../../tasks/roam-m6-phobos-verification.md) used disposable SSH forwards. The destination sees the tunnel exit as a local TCP connection. The real agent uses that fact **and** the local swarm identity for `session.presence` and `intercom.claim`. A shared swarm secret authenticates membership, not individual peer IDs. A general tunnel to the live listener would erase one of those checks. Browser HTTPS and the agent transport are separate.

## Proposal

- Add an optional **remote-only** mutually authenticated TLS binding to the same agent, disabled by default. Terminate TLS in the agent using established Node TLS facilities. Share the existing A2A handshake, proof validation, registry, presence table, admission records and execution gate. No new application envelope, browser-facing credentials, second agent identity or control plane dependency.
- Give the binding a server-owned remote classification before dispatch, including on loopback. Allow only the authenticated A2A flows needed for the handshake, `intercom.list` and exact `intercom.send`. Deny everything else, including streaming, alias sends, local registration, claims and lifecycle control. Apply the same restrictions to every supported invocation path. TLS grants confidentiality, not execution or a local identity. Never trust forwarded headers or user input to set transport attributes.
- Start with an operator-managed map from exact mesh ID to approved TLS endpoint and certificate identity. Verify both ends and require consistency with the A2A identity. Use current authenticated peer discovery for membership; no new mDNS fields for this trial. A missing, conflicting, expired or untrusted binding yields unavailable, never HTTP fallback. Keep this map separate from the HTTPS **browser** origins in ADR 0036. Do not reuse Traefik or browser keys.
- Keep the regular agent and terminal clients compatible. Restrict the optional listener to intended interfaces and hosts; do not publish it through public DNS, Traefik or WAN forwarding. Do not add a generic proxy into the local agent. No changes to `--allow-execution` as part of setup.

## Alternatives

- Keep SSH port forwarding: useful for disposable evidence, not for admitting real local-only requests.
- Switch the entire existing listener to TLS at once: breaks the existing HTTP fleet and changes more than the M6 proof needs.
- Use network encryption alone: the current client is HTTP and the destination has no application-level evidence of confidentiality on a non-loopback HTTP socket. Do not weaken that check.

## Before acceptance

Review the cost of a second binding versus a fleet-wide migration, certificate issuance, peer mapping, rotation and rollback. Specify the exact transport and rejection behavior in `docs/PROTOCOL.md` and the trust boundary in `docs/SECURITY.md` before shipping. Prove a valid local claim succeeds while that same claimed identity on the remote binding cannot register or claim, even from loopback. Require positive and negative tests in [the M6 plan](../../tasks/roam-m6-completion.md). If the additional binding cannot reuse the existing gates, stop rather than duplicating policy.
