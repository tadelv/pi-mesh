# ADR 0028 — Inspect and enqueue on a paired owner's live Pi job

Status: accepted

## Context

`session.steer` is a prompt that can start a turn on an idle job. Existing
clients depend on that behaviour and on its raw RPC reply. A client choosing
between steering an active turn and following it needs the actual queue, not
an optimistic local list or an inference from transcript activity.

## Decision

- Add `session.queue` and `session.enqueue` as gated job skills. Require the
  existing execution grant, TLS or actual loopback, and the job's authenticated
  paired control origin (exact kind and id). Neither a presence lease nor a
  decision grant conveys this access. No change to `session.steer`.
- Pi 1.3.0's `dist/modes/rpc/rpc-mode.js` returns `data.isStreaming`,
  `data.sessionId` and `data.pendingMessageCount` from `get_state`, **not**
  message text. `dist/core/agent-session.js` emits `queue_update` with complete
  `steering` and `followUp` string arrays. Keep only the latest bounded pair
  per live control job. Intercept these events before ADR 0009's public live
  stream and replay; pending input is private, not a transcript entry. Once
  consumed, ordinary Pi messages still have the existing transcript visibility.
- For both skills check fresh state against the job's Pi session id and the
  combined count against the snapshot. Before any update, only zero confirms
  empty. Refuse inconsistent or unavailable evidence, never truncate or guess.
  This is a point-in-time observation, not an atomic read or a delivery receipt.
- `busy` means `isStreaming`, the predicate Pi's `prompt` uses to queue. Reject
  a non-streaming precheck. Send one `prompt` with the requested
  `streamingBehavior` and return only Pi's actual `data.disposition`. The turn
  can end before submission (`started`), or an extension can intercept the
  input (`handled`). `queued` does not mean consumed. Never retry an uncertain
  submission or fall back to another command.
- No cancellation: Pi's `clear_queue` clears **both** queues, including unrelated
  work. The snapshot supplies neither stable item ids nor ownership per item.
