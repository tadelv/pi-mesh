// SPDX-License-Identifier: GPL-3.0-or-later
// One disposable origin per trial. Recovery reconstructs the exact tuple from
// the durable binding; it never receives a dispatch capability or prompt.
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
  return continueOnce(
    store,
    scope,
    notice.requestId,
    async () => {
      const current = await read({ ...binding });
      if (!current) return undefined;
      return { projection: current, eligibility: await eligible() };
    },
    place,
  );
}
