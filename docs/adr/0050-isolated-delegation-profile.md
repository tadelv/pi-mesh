# ADR 0050 — Isolated, preauthorized delegation profile

Accepted only for the disposable M7.2 experiment. ADR 0049 established a
single-use required worker fence, not authority to run on a shared installation.
Use an injected agent option only. No CLI, environment, dashboard, discovery
advertisement, live opt-in, control-plane or plugin activation. No live agent
restart. A third, operator-pinned native mTLS profile, explicitly configured
with a destination adapter, serves only its own handshake and authenticated
A2A `message/send` skill `roam.delegate`. No routes, aliases, streams, paired
credentials, identity fallback or plaintext. Even loopback is remote. Keep
M6 and observer unchanged. Bind both handshake steps to the exact profile.

Request: exactly `{delegation_id, attempt_id}` (canonical lowercase UUIDs).
No prompt, path, model, tools, origin override or callback. The principal is
the authenticated pinned peer. All assignment data and a one-attempt opt-in
are already installed by the isolated destination operator, bound to that
principal and tuple, exact project, machine, folder, model and a fresh private
Roam session. This tests a scoped grant, not general remote creation. No
relationship, presence, observation or chat implies permission.

Classify as gated, register via `registerExecution`, never advertise. Pass
through the real execution gate and recheck the original principal's grant
before handing off to the destination and at the worker claim, using the
same policy. An injected destination-local adapter receives the authenticated
peer, exact tuple and revocable grant check. The destination must independently
verify and consume its own approval once, persist reservation before starting,
and fence all recovery per ADR 0049. Refuse mismatches and replays. No new
agent storage. A failed or uncertain send must not cause another attempt.

A successful result contains exactly `{delegation_id, attempt_id, session_id,
submission_id}`: echoed request tuple, the destination's canonical session
UUID, and a positive safe decimal Durable submission ID string. No transcript
or approval material. Validate before returning; failures after dispatch are
unknown and not retryable. Only verified acceptance can bind the origin. No
outcome, steering, stop or approval semantics on this channel. Those require
separate design and proof; remote execution remains disabled outside the test.
