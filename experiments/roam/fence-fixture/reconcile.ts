// SPDX-License-Identifier: GPL-3.0-or-later
// One disposable origin per trial. Recovery reconstructs the exact tuple from
// the durable binding; it never receives a dispatch capability or prompt.
import { setTimeout as delay } from "node:timers/promises";
import type {
  attemptsForOrigin,
  AttemptOrigin,
  AttemptRecord,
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
) {
  // This is a one-delegation test origin. Refuse extra rows instead of
  // choosing a candidate by recency, project or a convenient first page.
  const page = await store.list();
  const row = page.rows[0];
  if (
    !row ||
    page.next !== undefined ||
    page.rows.length !== 1 ||
    row.originSessionId !== scope.originSessionId ||
    row.conversationId !== scope.conversationId
  )
    return "unavailable";
  const binding = tuple(row);
  if (!binding) return "unbound";
  const projection = await read({ ...binding });
  if (!projection) return "unverified";
  const applied = await store.reviseOutcome(projection);
  if (applied === "stale") return "stale";
  const notices = await store.listNotifications();
  const notice = notices.rows[0];
  if (
    notices.next !== undefined ||
    notices.rows.length !== 1 ||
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
      const current = await read({ ...binding });
      if (!current || !active()) return undefined;
      const eligibility = await eligible();
      if (!active()) return undefined;
      busy = eligibility === "busy";
      return { projection: current, eligibility };
    },
    place,
  );
  if (!busy || result !== "not-reserved" || !active()) return result;
  // A concurrent suppression or reservation also returns null.
  const after = await store.listNotifications();
  return !after.next &&
    after.rows.length === 1 &&
    after.rows[0]?.requestId === notice.requestId &&
    after.rows[0].state === "pending"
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
  scope: AttemptOrigin,
  read: Parameters<typeof reconcile>[2],
  eligible: Parameters<typeof reconcile>[3],
  place: Parameters<typeof reconcile>[4],
  signal: AbortSignal,
) {
  const deadline = performance.now() + 30_000;
  const active = () => !signal.aborted && performance.now() < deadline;
  for (let pass = 0; pass < 8; pass++) {
    if (!active()) return "closed";
    const result = await open((store) =>
      reconcile(
        store,
        scope,
        (target) => (active() ? read(target) : Promise.resolve(undefined)),
        eligible,
        (offer) => (active() ? place(offer) : Promise.resolve(undefined)),
        active,
      ),
    );
    if (result !== "busy") return result;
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
