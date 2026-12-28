# ADR 0054 — Prove controls during a held turn only

Experiment only. No new remote transport or installed plugin. ADR 0053's
terminal stop is irreversible. A turn abort instead ends only the current
work and must not kill the worker or imply a delegation outcome. A steer
must not create a replacement turn. Both require independent single-action
approval for the exact accepted tuple and authenticated original peer.

Use a disposable dedicated session. The model enters a test-only tool which
holds the admitted turn until cancellation or a controlled release, never a
timer that races the action. The controller retains the original placement
route and worker incarnation. Match its durable submission, main, request ID
and active tool; recheck current approval immediately before use. Consume
before action; do not retry an uncertain call. No other writers, multiple
controls or active-session adoption. Reject after release, stop, settlement,
worker loss or host restart. Never acquire a new worker to control a turn.

- Abort: use stock `SessionControl.stop` while the tool is held. Require the
  original submission to be terminal unanswered due to abort. Verify worker
  survival, zero additional admitted inputs, no follow-up or outcome.
- Steer: submit only the approved fixed test message through stock harness
  placement with `whenBusy: steer`, while the tool blocks completion. Release
  only after admission. Check both submission records, the new input and one
  answer covering both. Refuse a control on idle instead of issuing a prompt.

`SessionControl.stop` acts on whatever runs when applied. Even Durable's
`whenIdle: reject` can queue after the answer during after-run tasks. The
hold is therefore essential. Passing this trial does not give a race-free
active-turn control primitive on ordinary live sessions. No queued input is
carried to another job or conversation, and no new work follows an abort.
