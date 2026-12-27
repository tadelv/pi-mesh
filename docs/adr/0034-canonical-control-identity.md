# ADR 0034 — Canonical control identity

Status: **accepted** — maintainer-directed remediation of review finding #1.
Resolves the *Known limitation — identity normalization* in
[ADR 0025](0025-execution-authority.md); no other ADR is amended.

## Context

ADR 0025 recorded that credential lookup matched the stored `controlId`
exactly while the execution policy matched ids case-insensitively, so a
case-variant of a paired id could be classified differently by authentication
and authorization. The review that directed this ADR found the same root in
three more places: a failed credential reload cleared the list and downgraded a
paired id to swarm authentication; the authenticated control principal and
replay key kept the claimed spelling; and a decision grant stored the raw
`delegate_id`, so a legitimate grant written in another case failed to match
the delegate while a case-variant of the owner's id slipped past the
self-delegation guard.

A control id and a peer id are UUIDs, and a UUID is case-insensitive. One
principal cannot have two spellings in authentication and one in authorization.

## Decision

1. **One lowercase helper for identities.** `packages/agent/src/canonical-id.ts`
   is the single place an identity is normalized (lowercase). Credential
   storage and lookup, the spawn policy allow-list and decision grant
   delegation all call it; nothing else lowercases an id. It is internal and
   not re-exported from the package barrel.
2. **Storage, lookup and authorization agree.** Credentials are canonicalized
   when loaded and saved, including injected credentials, and keyed by their
   canonical id. Lookup lowercases the claim once. A paired control's
   authenticated principal id and replay key are its canonical id; a
   non-control peer keeps the exact spelling it claimed. The bytes verified in
   the request transcript are the caller's own, unchanged.
3. **Fail closed on an unusable credential file.** If the file generation
   cannot be read or parsed, the known bindings stay classified as control —
   the swarm key never authenticates a paired id — but every one of them is
   refused until a valid generation loads, and stale controls are not reported
   as paired for delegation. A legacy file that names one canonical id in two
   entries (the old save appended a cross-case rotation) is an ambiguity: both
   entries are refused, for file-backed and injected credentials alike, rather
   than picking one.
4. **Decision delegation is canonical.** `delegate_id` is normalized before the
   self-delegation rejection and before storage, so any casing names the same
   paired principal and any casing of the owner's id is rejected as
   self-delegation. Owner ids come from the authenticated principal, already
   canonical.
5. **Nothing else changes.** There is still one execution gate and one
   machine-wide opt-in (ADR 0008), the pairing scheme is unchanged (ADR 0011),
   the dashboard still needs its two independent grants (ADR 0013), no new
   grant or per-session authority is introduced, and ADR 0025 decisions 1 and 3
   stand as written.

## Consequences

- Credential lookup, policy allow-list matching and decision delegation treat
  every spelling of the same UUID as the same principal, in both directions:
  any listed or granted spelling works, and a swarm claim of any spelling of a
  paired id is refused.
- Existing exact-case behavior is unchanged; only the mismatch between
  authentication and authorization disappears. The paired-control guarantee of
  ADR 0025 decision 2 now applies to the canonical id rather than to an exact
  spelling.
- A credential file left with cross-case duplicates by an older save fails
  closed until the id appears once; the next pairing writes one canonical
  entry.
- Swarm peer identity is not strengthened: a swarm claim still keeps its
  claimed spelling and remains bounded by the machine-wide opt-in alone.
