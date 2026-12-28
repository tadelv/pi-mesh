# ADR 0042 — Hold the two existing brokers open, not their sessions

**Accepted for isolated implementation under the post-M6 approval.** The
[canary](../../tasks/roam-m6-phobos-verification.md) proved that an empty
stock Intercom 0.19.0 broker exits five seconds after even a temporary listing
sender disconnects. Health probes alone cannot keep it running. An unavailable
broker is not an authoritative empty roster ([ADR 0031](0031-secondary-intercom-broker.md)).

Use an explicit agent opt-in, `PI_MESH_ROAM_HOLD_BROKERS=1`, only with the
Roam TLS binding. Require two distinct healthy local sockets before listening.
Keep a real mesh transport registration in a fresh private scope on each.
Require exact-send support and verify each registration is absent from the
ordinary listing. No fake Pi, presence, session file, chat, authority, receipt,
worker or job. Scopes are not a security boundary: never dispatch incoming
frames. Keep ordinary operations on fresh connections and require both lists.

Monitor both registrations. On loss close the failed registration and reconnect
only to its original path with bounded backoff. Never spawn, unlink or replace
a broker. Require revalidation before resuming combined reads and sends; never
repeat chat or restore an export. Shutdown releases both registrations, including
on partial startup failure. Real clients continue unaffected. Only the broker's
owner may restore a missing process. This solves idle exits, not cold boot or
crash supervision; deploy with both owners' agreement and test the installed
broker version. The default profile and [attended rollout](0041-roam-broker-lifetime.md)
remain unchanged. No live cutover or change to Pocket ownership.
