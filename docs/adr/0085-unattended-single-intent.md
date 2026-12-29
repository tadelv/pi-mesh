# ADR 0085 — One staged intent through automatic follow-up

Only the isolated sole-writer profile of ADR 0050. Before execution, the
origin records one fixed assignment and continuation mode with a locally
issued request ID. The destination independently stages that exact peer,
delegation and attempt on one fresh private main. No other attempts, retry
writers, external tools or shared installations. One local operator action
starts the coordinator. No manual dispatch, status polling, read approval
step, wake or follow-up command after that action.

1. Pin both peers, original origin session and main, and exact staged attempt.
   Reauthorize the private target. Require a separate execution permission.
   Only the winner of `claimDispatch`, which checks the active branch and
   changes `recorded` to `uncertain` in one transaction, may send. Spend
   before sending, verify the live permission again and never retry. A crash
   or cancellation in that gap can conservatively lose work.
2. Verify the exact ADR 0050 receipt and bind even if cancellation arrived
   in flight. Reread the complete durable binding before observation. No
   job, partial lookup, substitution, or wait after lost placement receipt.
3. Independently of execution, the operator may preapprove one observation
   of the resulting tuple. Install this only on a trusted destination
   callback which sees its own verified placement, never a caller-provided
   receipt. Retain the exact read generation only in this trial. The origin
   cannot grant itself access. Consume one ADR 0072 wait; success triggers
   targeted fresh reconciliation, not direct continuation. Never poll,
   fallback or rearm on a missed window. A later coordinator invocation
   cannot recover a lost wait by repeating dispatch.
4. Check the original empty worker slot, exact private main and current
   permission before admission and at the worker claim. Use only ADR 0048
   fixed notices and verify the actual input and settlement. Notification-only
   never arms a worker. Cancellation and refusal prevent new operations but
   do not erase verified receipts. Bound the intent to 15 seconds, with
   each transport timeout capped by the remaining budget. A shorter
   test budget is allowed. Stock calls have independent bounds. No additional dispatch
   after expiry, even if an in-flight call completes later.

This proves one unattended transition for a fresh origin, not sustained
scheduling, arbitrary assignments, a standing grant, or shared-host recovery.
No CLI, live listener configuration, browser execution route or new wire.
