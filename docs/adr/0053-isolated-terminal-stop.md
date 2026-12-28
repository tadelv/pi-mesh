# ADR 0053 — Bind terminal stop independently of a work report

Isolated local controller only. Do not expose a wire or browser method yet.
ADRs 0049–0052 do not give stop authority. The old fixture's `terminal` is
trusted local cleanup, not authenticated control. Keep cleanup available even
on failed placement. Do not reuse it as a requester interface.

1. Persist the acceptance tuple at the destination before releasing the
   receipt. Use a new table under the existing server-local owner. Join the
   exact delegation and submission to the one durable slot's peer, attempt,
   session and main conversation. No control by job name, PID or outcome.
2. The operator can allow and revoke **terminal stop only**, for one accepted
   tuple and the original principal. Keep authority volatile and independent
   of placement, chat, outcome access and future turn controls. Require the
   same current grant generation and exact durable tuple at the irreversible
   decision. No automatic retry of an uncertain command.
3. Fence first, stop second. Seal the permit and active claim, persist the
   irreversible stop, then await the composed runner. Fail closed on a store
   error. Never report exit from a tombstone alone. Return `exit-confirmed`
   only after observing no live worker; `fenced` if exit remains uncertain.
   A separately authorized duplicate is idempotent. Recovery reads must not
   start or stop anything. No report publication or release after stop.
4. Exercise a real pending worker action, grant withdrawal, mismatches,
   settlement before stop, duplicate stop, lost response and retained-store
   restart. A terminal stop is not a decision, outcome or ordinary abort.
