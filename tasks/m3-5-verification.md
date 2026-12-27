# M3.5 — Managed cross-host round trip, 2026-12-26

[ADR 0033](../docs/adr/0033-cross-host-cooperation.md) · [Roadmap](pi-pocket-roadmap.md)

Tested the same cooperation bundle on Artemis (Pocket Pi 1.11.0) and Phobos
(regular Pi 1.10.0), SHA-256 `d73cd41c78c0b17d3c3eab0fb112e239e95f93e790dce177ad05aa2e851a277f`.
The Phobos daemon predated `session.presence`; the updated build kept the
existing execution policy. The separate chat service stayed messaging-only.

1. A fresh client connected to the existing paired Pocket service and started
   one interactive planner in a disposable project. Its Pi registered both
   commands. An independent signed listing on Phobos initially showed no jobs.
2. The planner discovered the regular Phobos ID and called `handoff` once.
   The initiating client exited. A new client recovered the same planner,
   including the returned task, session and job IDs. The destination reported
   exactly one running job, and its chat session ID and PID matched the job.
3. The first `follow` preview contained the UUID in a file created only on
   Phobos. Steering that job for a second file and reading from the saved
   cursor produced a different UUID and advanced the cursor. Both answers
   matched the files and appeared in the planner's assistant messages.
4. A separate `mesh_chat` request to that running session returned a third
   UUID to the planner. The send receipt and the correlated reply were
   distinct. No second job was started. None of the three UUIDs appeared in
   the planner's user prompts.
5. `/mesh off` removed the planner from chat discovery. A Phobos sender refused
   that address before submission; the planner's `peers` action refused locally.
   The paired owner still controlled the planner. `/mesh-chat on` restored the
   same session. Two stops of the same worker both returned `exited`. The OS
   process and live listing disappeared. The test planner was stopped and
   the pre-existing Pocket session remained active.

The client was a short-lived signed Pocket service client, not the phone UI.
SSH was used for setup, independent fixture checks and cleanup, not delegation
or result delivery. Gate denial, rejection, uncertain start, no fallback and
lease boundaries are covered by local tests, not by changing LAN grants or
interrupting live machines. No DevPi execution, daemon restart recovery or
interactive approval transfer was tested.
