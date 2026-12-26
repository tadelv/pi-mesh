# ADR 0031 — Keep a second local Intercom broker separate

Pocket runs Pi with its own agent directory, broker and job owner. Sharing its
socket directory with terminal Pi would merge local channels; opening the
Pocket service to swarm requests would change who can control its jobs.
Instead, let the regular mesh agent explicitly opt into one additional trusted
local broker. No new listener, transcript reader, credential or execution grant.

The existing local-only presence request may select `broker: "secondary"`,
never a path. Keep one lease per session ID and bind it to both instance and
broker. Secondary leases authorize Intercom visibility only, never primary job
visibility or control. Resolve sends across the startup-probed brokers, refuse
ambiguity or incomplete lookups, and pin the broker as well as ID and epoch.
Direct local calls stay on the primary broker. Same-UID trust is unchanged.
