# ADR 0094 — Separate a bound Start from a cold notice in M8

For one new disposable run only, stage ADR 0093 under a distinct namespace.
The origin operator stops after binding. Its slot cannot connect twice.
Preserve the origin identity pins, exact attempt reference and time of binding,
not a transferable Start grant. Leave the Artemis owner question open and the
Artemis controller alive. Stop only the temporary idle Phobos Roam.

A trial supervisor may provision one **different** socket, secrets and
read-only controller while Phobos is stopped, after witnessing the open
question and successful bind. The newly started server must prove the same
private origin, original main and single untouched bound attempt from its
store. No Start path on this connection. The controller rebuilds discovery
and can only ask for that bound outcome at the original 240 s sample. Use
same-host monotonic time across processes; no host reboot. Changes, missing
proof, timeouts, an uncertain receipt or another restart burn the opportunity.
The phone owner retains the sole release decision. A single fixed notice is
subject to the usual fresh authorizations and empty-worker checks.

This is a supervised restart of a disconnected origin, not physical network
loss, interrupted model recovery, automatic recovery of authority, steering,
or a phone answer to the worker. Operator provisioning counts as such.
