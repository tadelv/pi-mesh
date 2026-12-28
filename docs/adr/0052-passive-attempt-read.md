# ADR 0052 — Optional passive outcome on the isolated delegation binding

For the isolated trial only, supersede ADR 0050's single-skill restriction and
ADR 0051's local-only read restriction **only when a separate read adapter is
present**. Retain all other boundaries and defaults. No CLI, browser, discovery,
M6, observer, new listener or ordinary skill surface. The two independent
reviews preferred the dedicated delegation binding with explicit read opt-in
over a fourth profile or reinterpreting short-lived `tasks/get` identities.

Use A2A `message/send`, exact `roam.outcome`, no options or extra parts. Input
is exactly the four validated acceptance fields from ADR 0050. A lost receipt
cannot be repaired through this interface. Never adopt work by partial tuple,
issue a substitute job or resubmit an uncertain placement. Transport replay is
not a fresh observation. Repeated reads with fresh proofs are non-consuming.

The original pinned principal must have an explicit, revocable destination
read grant scoped to the exact tuple; never infer that from permission to
place. Validate the authenticated binding, peer, destination grant and terminal
fence at read and before releasing the result. Use only the server-side durable
projection; no worker route or other demand even after restart. A refusal,
missing projection or inconsistent tuple is unavailable, not an outcome. No
leak of paths, private errors, transcript, model output or permission details.

A successful result echoes all four exact fields plus `revision` (positive
safe integer) and `outcome`, exactly `{kind:'completed'}`, `{kind:'failed'}`
or `{kind:'input-required',request_id:<canonical lowercase UUID>}`. Revalidate
on both sides. The origin binds the authenticated destination peer, not the
caller, and reconciles via ADR 0048. Reading alone cannot start continuation.
The ADR 0051 fixture still supports only revision 1. This grants no approval,
steer, abort, stop or unattended production access.
