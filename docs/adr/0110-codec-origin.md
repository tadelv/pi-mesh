# ADR 0110 — One live tool call, not a new conversation input

Limit the first production adapter to the ADR 0109 fixed codec check. An
existing **private** main in the designated Phobos project may ask its
owner via native Inbox to start. Worker identity, current main, owner,
private workspace and access are verified afresh. A shared planning session
cannot execute. No role changes or session creation by the plugin. No
activation by navigation, provisioning on startup or recall of other jobs.

Return the verified fixed result in the original tool call, not an idle
check racing a second submit. Store the attempt with notification-only
outbox semantics: no new model input, no second automatic continuation.
The current model sees one tool answer if still running. No later delivery
or retry after interruption. Mark the originating session spent before
asking, durably, even for rejection or lost delivery. No recursive runs.

After explicit Start only, protected operator staging provisions fresh
credentials and a short-lived isolated service under a fixed supervisor on
Artemis. SSH only provisions and supervises that process. No port forwarding,
Mesh calls over SSH, shell selection, job result or user content on this path.
Use signed paired calls over pinned mutual TLS directly. Every action has
its own owner decision. No credential, remote free text or arbitrary command
in browser or model output. End the supervisor on loss of origin or deadline.
This does not change stock Apply/recovery or enable Roam-native remote jobs.
