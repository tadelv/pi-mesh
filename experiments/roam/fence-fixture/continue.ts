// SPDX-License-Identifier: GPL-3.0-or-later
// Isolated controller, NOT a plugin entrypoint. A live adapter needs a fresh
// projection verifier and a serialized, stop-aware idle handoff (ADR 0048).
import type {
  attemptsForOrigin,
  AttemptOrigin,
  ContinuationEligibility,
  VerifiedOutcomeProjection,
} from "../mesh-plugin/attempts.ts";

type Check = {
  projection: VerifiedOutcomeProjection;
  eligibility: ContinuationEligibility;
};
type Offer = AttemptOrigin & { requestId: string; notice: string };
export async function continueOnce(
  store: ReturnType<typeof attemptsForOrigin>,
  origin: AttemptOrigin,
  requestId: string,
  verify: () => Promise<Check | undefined>,
  place: (offer: Offer) => Promise<
    | {
        requestId: string;
        submissionId: string;
        session: string;
        conversation: string;
      }
    | undefined
  >,
) {
  const first = await verify();
  if (!first) return "unverified";
  const reservation = await store.reserveContinuation(
    requestId,
    first.projection,
    first.eligibility,
  );
  if (!reservation) return "not-reserved";
  // A failed second observation must not return this reservation to pending.
  try {
    if (
      reservation.originSessionId !== origin.originSessionId ||
      reservation.conversationId !== origin.conversationId
    )
      return "wrong-origin";
    const last = await verify();
    if (!last) return "unverified";
    const offer = await store.recheckContinuation(
      reservation,
      last.projection,
      last.eligibility,
    );
    if (!offer) return "withheld";
    const receipt = await place(offer);
    if (
      receipt &&
      receipt.requestId === requestId &&
      receipt.session === offer.originSessionId &&
      receipt.conversation === offer.conversationId &&
      receipt.submissionId
    ) {
      const accepted = await store.recordContinuationAccepted({
        ...origin,
        requestId,
        attemptId: reservation.attemptId,
        delegationId: reservation.delegationId,
        submissionId: receipt.submissionId,
      });
      if (accepted) return "accepted";
    }
  } catch {
    // The input may already have reached Durable. A lost store response is
    // equally ambiguous; a committed acceptance cannot be downgraded.
  }
  await store.recordContinuationUnknown(reservation);
  return "unknown";
}
