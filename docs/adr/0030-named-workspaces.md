# ADR 0030 — Named workspace roots on a dedicated Pocket node

Status: accepted. Amends [ADR 0027](0027-workspace-selection.md).

## Context

Projects can live in unrelated directories. Choosing their common ancestor
would also expose intervening directories. A saved path or session is still
an observation, not a grant.

## Decision

- Configure the dedicated service with exactly one of `workspaceRoot` (the
  existing single directory) or `workspaces` (a nonempty ordered array of
  `{ name, path }`). Names are distinct, nonblank display labels, not path
  components or selectors. Paths are absolute existing directories. Reject
  duplicate filesystem identities and equal or nested canonical roots at
  startup. Never substitute the environment, home or a common parent.
- `workspace.list {}` returns the existing `directories` array in configuration
  order with the given names and canonical paths. Check every pin or refuse
  the listing. Child entries still use their actual directory names.
- In named mode require an explicit canonical absolute path, even for one
  entry. Select its unique root **before** following links; never try a
  different root after a refusal. This applies to browsing, creation, spawn
  (including handoff) and the saved header cwd of both resume modes. Only the
  selected pin is needed for a targeted request. Retain the original spelling,
  canonical path and startup identity of each root. A redirected configuration
  symlink or replaced directory cannot grant access to its new target.
- Retain ADR 0027's checked-parent helper and per-registry concurrency bound,
  and recheck cwd in the Pi spawner. No new grant, route, CLI option or job
  ownership rule. The final launch check and Pi's chdir are not atomic; this
  remains a project selector, not isolation from a running Pi.
- Restart to change the set. Removing a root then prevents using an old path
  or resuming a session there; it does not delete or hide session history.
  The legacy single-root and ordinary CLI defaults are unchanged.
