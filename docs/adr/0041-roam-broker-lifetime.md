# ADR 0041 — Keep broker recovery separate from session participation

**Proposed for the M6 canary, not deployment approval.** Stock Intercom 0.19.0
can exit normally after its last registration disconnects. A temporary listing
sender counts as a registration. With an idle primary and an active Roam
secondary, the next request can therefore lose the primary after a successful
list. After final withdrawal the secondary can also exit. A startup probe is
not a lifetime guarantee. See the [physical evidence](../../tasks/roam-m6-phobos-verification.md).

## Proposed bounded trial

- Keep a real, operator-owned terminal Pi connected to the primary broker on
  each Mac during the attended trial. It need not export a session. Do not
  install a replacement primary, impersonate a session or change Pocket.
- Run a private, disposable secondary for Roam only, under operator supervision.
  Verify the existing slot is unused, both sockets answer and the agent probes
  both at startup. Stop if ownership, a socket or the expected grants are unclear.
- If either broker disappears, preserve [ADR 0031](0031-secondary-intercom-broker.md):
  no partial roster or delivery. Restore only the trial-owned secondary at its
  original path, or ask the primary's owner to restore it. Check both again.
  Do not auto-export or retry chat. A lost export needs a new opt-in; its old
  endpoint must stay unusable. Abort the trial if the original paths cannot be
  restored. Never unlink another process's socket.
- Withdraw, disable the plugin and optional binding, restore original launch
  configuration and verify terminal, Pocket and HTTPS before ending the trial.
  Do not restart an agent with live jobs. Do not remove sessions or credentials.

## Not decided

This does not make an attended terminal a normal deployment requirement.
Unattended operation needs a separate lifecycle decision. In particular,
blindly restarting stock brokers on every clean exit can cause churn after
read-only discovery and conflict with a terminal launching its own broker.
Skipping a missing broker would discard the ambiguity check that protects
exact delivery. Neither is an acceptable implicit fallback.
