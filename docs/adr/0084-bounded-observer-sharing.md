# ADR 0084 — Explicit, bounded sharing while the owner watches

Extend ADR 0047 only on the private owner contract. Keep one-shot sharing.
A separate owner click may publish a fresh session report every five seconds
while the page remains visible, for at most a minute (12 starts). This is
not consent to a daemon, background publication, attempt correlation or any
worker demand. No navigation or observer request can start or extend it.

Each pulse is a new, serial, authorized local publication. The first captures
the caller, session, agent thing, main, bridge and exact export generation.
A random single-use continuation token pins these through the original
monotonic deadline. Consume before awaiting publication, rotate only on
success, retain at most 128 volatile references. The token grants no access.
Never persist it. End on page hide, unmount, access loss, withdrawal, reload,
refusal, uncertainty, timeout or explicit stop. No automatic retry or rearm.
Stop cancels future sends from that pane; an already issued publication may
finish. Each report still expires independently within 15 seconds of receipt.
No change to the audience, local agent API, wire, report contents or control.

Require the main displayed when the owner clicks, including on the first
pulse. Prune expired references before processing new pulses. The owner UI
paces updates; the server caps count and duration, not minimum separation.
