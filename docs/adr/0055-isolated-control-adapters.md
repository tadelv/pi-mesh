# ADR 0055 — Exact actions on the disposable delegation binding

For the isolated ADR 0049 experiment **only**, supersede the no-wire limits of
ADRs 0053–0054 for three independently injected callbacks. No CLI, service,
production adapter, UI switch, agent storage, navigation capability, generic
session targeting, arbitrary input or other listener. Retain all defaults.

Use the ADR 0052 authenticated binding and its exact acceptance tuple as input
for three distinct A2A `message/send` skills. Require the exact action's adapter
or refuse the method. Check the original pinned caller, listener lifetime and
policy before dispatch, and recheck in the destination at the actual action.
Never infer control authority from a relationship, presence, read or placement.

- `roam.steer`: gated execution, preapproved fixed test correction only.
  Exact held route and one-use action approval. Verify distinct Durable
  submission ID and the same final answer before confirming `steered`.
- `roam.abort`: active held turn only, independently approved. Verify
  correlated cancellation before confirming `aborted`.
- `roam.stop`: independent single-use terminal approval. Check the original
  transport inside the destination fence transaction. Confirm only `fenced`
  or `exit-confirmed` according to ADR 0053. No new work, even on duplicate.

As for existing reducing actions (ADR 0008), abort and stop are not spawn
skills. This never removes the destination's mandatory action-specific grant.
Each response echoes the four exact fields plus `state`, and nothing else.
After dispatch a malformed result or lost response means unknown. Never
repeat an uncertain action to recover state. No decision answering or general
live control. A fresh explicit grant is required even for an idempotent stop.
