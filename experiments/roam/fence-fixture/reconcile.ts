// SPDX-License-Identifier: GPL-3.0-or-later
// One disposable origin per trial. Recovery reconstructs the exact tuple from
// the durable binding; it never receives a dispatch capability or prompt.
import { setTimeout as delay } from "node:timers/promises";
import type {
  attemptsForOrigin,
  AttemptOrigin,
  AttemptRecord,
  AttemptRef,
  VerifiedOutcomeProjection,
  ContinuationEligibility,
} from "../mesh-plugin/attempts.ts";
import { continueOnce } from "./continue.ts";
export type Bound = {
  peerId: string;
  delegation_id: string;
  attempt_id: string;
  session_id: string;
  submission_id: string;
};
function tuple(row: AttemptRecord): Bound | undefined {
  if (row.dispatch !== "bound" || !row.binding) return undefined;
  return {
    peerId: row.peerId,
    delegation_id: row.delegationId,
    attempt_id: row.attemptId,
    session_id: row.binding.sessionId,
    submission_id: row.binding.submissionId,
  };
}
export async function reconcile(
  store: ReturnType<typeof attemptsForOrigin>,
  scope: AttemptOrigin,
  read: (target: Bound) => Promise<VerifiedOutcomeProjection | undefined>,
  eligible: () => Promise<ContinuationEligibility>,
  place: Parameters<typeof continueOnce>[4],
  active: () => boolean = () => true,
  selected?: AttemptRef,
) {
  const page = selected ? undefined : await store.list();
  const row = selected ? await store.get(selected) : page?.rows[0];
  if (
    !row ||
    (page && (page.next !== undefined || page.rows.length !== 1)) ||
    row.originSessionId !== scope.originSessionId ||
    row.conversationId !== scope.conversationId ||
    (selected &&
      (row.delegationId !== selected.delegationId ||
        row.attemptId !== selected.attemptId))
  )
    return "unavailable";
  const binding = tuple(row);
  if (!binding || row.binding?.jobId !== undefined) return "unbound";
  const ref = { delegationId: row.delegationId, attemptId: row.attemptId };
  const observe = async () => {
    if (!active()) return undefined;
    const result = await read({ ...binding });
    if (
      !result ||
      !active() ||
      result.delegationId !== binding.delegation_id ||
      result.attemptId !== binding.attempt_id ||
      result.peerId !== binding.peerId ||
      result.sessionId !== binding.session_id ||
      result.submissionId !== binding.submission_id ||
      result.jobId !== undefined
    )
      return undefined;
    return result;
  };
  const projection = await observe();
  if (!projection) return "unverified";
  const applied = await store.reviseOutcome(projection);
  if (applied === "stale") return "stale";
  const notice = await store.currentNotification(ref);
  if (
    !notice ||
    notice.delegationId !== row.delegationId ||
    notice.attemptId !== row.attemptId ||
    notice.state !== "pending"
  )
    return "not-reserved";
  let busy = false;
  const result = await continueOnce(
    store,
    scope,
    notice.requestId,
    async () => {
      const current = await observe();
      if (!current || !active()) return undefined;
      const eligibility = await eligible();
      if (!active()) return undefined;
      busy = eligibility === "busy";
      return { projection: current, eligibility };
    },
    // The store recheck can yield after the final eligibility check.
    // Fence dispatch here even for single-pass callers, never the receipt.
    (offer) => (active() ? place(offer) : Promise.resolve(undefined)),
  );
  if (!busy || result !== "not-reserved" || !active()) return result;
  // A concurrent suppression or reservation also returns null.
  const after = await store.currentNotification(ref);
  return after?.requestId === notice.requestId && after.state === "pending"
    ? "busy"
    : result;
}

// ADR 0056. The controller owns one watch per disposable origin. Never hold
// a Chord context across sleeps or derive retryability from a transport error.
const watching = new Set<string>();
export async function watchContinuation(...args: Parameters<typeof drain>) {
  const { originSessionId, conversationId } = args[1];
  const key = JSON.stringify([originSessionId, conversationId]);
  if (watching.has(key)) return "running";
  watching.add(key);
  try {
    return await drain(...args);
  } finally {
    watching.delete(key);
  }
}
async function drain(
  open: (
    pass: (store: ReturnType<typeof attemptsForOrigin>) => Promise<string>,
  ) => Promise<string>,
  origin: AttemptOrigin,
  read: Parameters<typeof reconcile>[2],
  eligible: Parameters<typeof reconcile>[3],
  place: Parameters<typeof reconcile>[4],
  signal: AbortSignal,
  event?: AttemptRef,
  readiness?: (scope: AttemptOrigin, signal: AbortSignal) => Promise<boolean>,
) {
  // Pin identifiers across the busy delay; the caller may reuse its event object.
  const scope = {
    originSessionId: origin.originSessionId,
    conversationId: origin.conversationId,
  };
  const selected = event
    ? { delegationId: event.delegationId, attemptId: event.attemptId }
    : undefined;
  if (readiness && !selected) return "unavailable";
  const deadline = performance.now() + 30_000;
  const active = () => !signal.aborted && performance.now() < deadline;
  for (let pass = 0; pass < 8; pass++) {
    if (!active()) return "closed";
    const result = await open((store) =>
      reconcile(store, scope, read, eligible, place, active, selected),
    );
    if (result !== "busy") return result;
    if (readiness) {
      if (pass !== 0 || !active()) return "deferred";
      const bound = AbortSignal.any([
        signal,
        AbortSignal.timeout(
          Math.max(1, Math.ceil(deadline - performance.now())),
        ),
      ]);
      // Even if the independent settlement witness never replies, the
      // origin-wide lock must not outlive this observation window.
      let close!: () => void;
      const closed = new Promise<false>((resolve) => {
        close = () => resolve(false);
      });
      bound.addEventListener("abort", close, { once: true });
      try {
        if (
          bound.aborted ||
          !(await Promise.race([readiness({ ...scope }, bound), closed])) ||
          bound.aborted
        )
          return signal.aborted ? "closed" : "deferred";
      } catch (error) {
        if (!bound.aborted) throw error;
        return "closed";
      } finally {
        bound.removeEventListener("abort", close);
      }
      continue;
    }
    if (pass === 7) break;
    try {
      await delay(Math.min(100 * 2 ** pass, 2000), undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
      return "closed";
    }
  }
  return "deferred";
}
