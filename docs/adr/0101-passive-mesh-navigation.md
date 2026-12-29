# ADR 0101 — Separate saved-text navigation from interactive Coding

Use the unchanged public MeshNavigation v1 contract in a disposable,
independently staged app, not inside Coding's session frame. The test
operator pins the local participating source and one peer, origin and
session where the reader was provisioned. The current owner requests a
fresh roster. Require one available match and its exact canonical session
link. Do not infer a reader from a title, an arbitrary link or discovery.

Offer separate, explicit links: the owner's saved-text app at the pinned
origin with an exact session selector, or interactive Coding (may start a
worker). No redirect on missing history. Opening either requires the
receiving host's own login. A selector narrows the one ADR 0098 pin; it
cannot choose a file or grant access. No text, login, operating authority
or new protocol field crosses Mesh. Withdrawal removes a refreshed listing,
not the receiving owner's existing local read rights. Missing plugins,
unprovisioned destinations and arbitrary production sessions are not
supported. No change to the packaged Mesh plugin or live installations.
