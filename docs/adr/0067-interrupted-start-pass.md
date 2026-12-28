# ADR 0067 — Discriminate a blocked automatic start from no demand

Following the [recovery boundary review](../research/roam-recovery-boundary.md),
exercise stock startup on an interrupted private `testServer` only. The seed
child admits one scripted `hold_test` with no external action. Require the exact
active submission and a durable busy/pending main before the test controller
exits abruptly. Verify worker disappearance before copying the private data.

Reopen matched independent copies. The protected case uses the original
required fixture with no fresh permit; require the exact start-pass refusal
and zero observed worker forks through shutdown. For the positive control
only, stage a separate intentionally inert same-name test facet before boot.
The scripted worker must actually start from the pending row without any
caller demanding a worker. That is a control for automatic recovery demand,
not approval to resume a real task. Never load an altered fence on a shared
installation, retry a placement, or exercise any real credentials or tools.

This is not the OS policy deployment trial. It distinguishes a required
plugin name from an enforcing facet, not the behavior of broken builds,
Apply, plugin-source policy, server upgrades or production recovery.
