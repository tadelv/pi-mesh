# ADR 0079 — Measure one worker-originated session cost observation

Extend ADR 0062's disposable experiment only. A server callback installed
before admission opts in to one session total from its admitted `task`
worker. No agent, browser, file, store, observer, new execution permission
or general worker acquisition. Require the exact current original worker,
an unsealed slot and a single consumed permission before invoking the sink.
No replay, retry or permission restoration. Reject invalid numbers. Send
no conversation names, IDs, answers, entries or token data as payload.

Require a positive main answer in the stock worker-local spend report and
sum all conversation totals. The scripted faux provider charges zero; this
proves a real observation arrived, not accurate nonzero pricing. Do not
attribute a session total to an attempt or infer budget or failure warnings.

Compare the four stock activity counters before, during and after a blocked
reverse delivery, and require natural idle retirement and no restart replay.
The test may instrument a worker it already holds. If the reverse call adds
retirement-relevant demand or matching evidence is unavailable, keep the
projection unsupported. This is not an automatic subscription or a change
to the Overseer pane.

Require retirement in a separate case with the inbound instrumentation
released but the reverse sink still blocked. Only the original task grant
with an explicitly installed receiver arms this one-shot probe. The worker
must not discover authority by trying to send and observing refusal.

Review clarification: normalize the opt-in designation to ordinary task
behavior before submission. Count worker sends separately from sink success.
Challenge the consumed permission using a synthetic constant, never a second
observation, while the callback is blocked and after explicit sink failure.
Validate the stock main `last.entry` and `last.cost` and each total. Synthetic
multi-conversation arithmetic is separate from the real zero-price delivery.
Require clean process exit, the idle grace and no failed runner state, not
just an absent PID. These are lifecycle observations, not an idle reason code.
