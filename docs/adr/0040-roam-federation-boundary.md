# ADR 0040 — Share navigation, not mesh authority

**Accepted for M6 implementation.** Keep the separate `pi-roam-federation` product out of the mesh dependency graph. A future human-facing navigator should not need a broker connection, credentials, execution grant or copy of the M6 chat panel to show permitted destinations.

## What exists

The trial's `mesh.federation` is a plugin identifier, not the proposed human-facing product. `experiments/roam/mesh-plugin/contract.ts` combines participation, status, list and send. Its `contract.server.ts` exposes a `Bridge` implementation. `bridge.ts` uses a transient endpoint ID for chat, a separate `roam_session_id` for navigation and a locally pinned HTTPS origin. It currently folds failed host queries into an empty list. **Do not publish that interface as the federation API.**

## Decision

1. Keep the existing owner controls, opt-in and chat in the mesh plugin. Put its privileged bridge behind a private implementation boundary. Publish a small versioned, read-only Roam contract in a separate import path, backed by the same server checks. No new A2A method is needed for this projection. Roam binds named contracts across plugin copies; use its contract mechanism, not an imported singleton or shared mutable object.
2. The caller supplies the **local session context**, not an arbitrary network target. Enforce current installation ownership, session access and active export, as today. Deny when withdrawn, including during an outstanding request. No automatic export. If an installation-wide list independent of session participation is wanted later, decide its consent model separately. Do not silently relax ADR 0036 to populate a sidebar.
3. Return only eligible Roam destinations: exact peer ID, stable destination session ID, exported title, and optional credential-free arrival link. Key rows by `(peer ID, Roam session ID)`, not a display name, chat endpoint, job or PID. A re-export may change the endpoint, not the conversation identity. A terminal session remains chat-capable in Mesh but never acquires a Roam link. Exclude transcript, cwd, tokens, private keys, internal broker identifiers and raw transport errors.
4. Distinguish an unavailable peer from a successful empty listing. Do not preserve withdrawn rows as clickable stale results. Use the existing pinned origin resolver; the destination still authenticates and authorizes the viewer. No cross-host sign-in forwarding, automatic retries of commands or substitution on host loss.
5. The future web plugin consumes only this read contract. The provider does not depend on that UI. Test with a minimal consumer, not a second production panel. A contract narrows coupling, **not** the privileges of arbitrary installed server code: Roam server plugins are trusted. Keep policy enforcement in the provider and destination.

## Consequences

No centralized index, synchronized logins, remote transcript search or session creation in M6. M7's per-conversation delegation records and execution controls stay private to their own authorized surface. Another plugin can be removed without disrupting chat or the terminal mesh. Incompatible versions or missing providers must show unavailable, not fall back to direct mesh calls.

References: [ADR 0035](0035-roam-session-host.md), [ADR 0036](0036-roam-m6-admission.md), [ADR 0037](0037-roam-m6-relay-admission.md), [Roam 1.12.0 plugin contracts](https://github.com/earendil-works/pi/blob/v1.12.0/apps/roam/docs/plugins.md) (`pi:plugins`, §1 in the installed distribution).
