// SPDX-License-Identifier: GPL-3.0-or-later
import {
  and,
  arr,
  bool,
  type Ctx,
  type Context,
  defineFacet,
  eq,
  forbidden,
  int,
  invalid,
  json,
  lit,
  method,
  nullable,
  obj,
  oneOf,
  opt,
  query,
  type Static,
  str,
  type Tx,
  union,
  uuidv7,
} from "@earendil-works/pi-roam/v1";
import { meshPlugin } from "./plugin.ts";

const Id = str({ min: 1, max: 256, pattern: "^[^\\s\\x00-\\x1f\\x7f]+$" });
const originFields = { originSessionId: Id, conversationId: Id };
const refFields = { delegationId: Id, attemptId: Id };
const Origin = obj(originFields);
const Ref = obj(refFields);
const Continuation = oneOf("automatic", "notification-only");
const Assignment = str({ max: 4096, pattern: "\\S" });
const Create = union([
  obj({
    requestId: Id,
    peerId: Id,
    assignment: Assignment,
    continuation: opt(Continuation),
  }),
  obj({ requestId: Id, retryOf: Ref }),
]);
const destination = (id: typeof Id) => ({
  sessionId: id,
  submissionId: id,
  jobId: opt(id),
});
const Binding = obj(destination(str()));
const receiptFields = { ...refFields, peerId: Id, ...destination(Id) };
const Receipt = obj(receiptFields);
const ReviewObservation = obj({
  ...refFields,
  peerId: Id,
  sessionId: Id,
  submissionId: Id,
  state: oneOf("needs-review"),
});
const outcomeSchema = (requestId: typeof Id) =>
  union([
    obj({ kind: oneOf("completed", "failed") }),
    obj({ kind: lit("input-required"), requestId }),
  ]);
const Outcome = outcomeSchema(str());
const OutcomeRevision = obj({ revision: int(), outcome: Outcome });
const Projection = obj({
  ...receiptFields,
  revision: int({ min: 1, max: Number.MAX_SAFE_INTEGER }),
  outcome: outcomeSchema(Id),
});
const Dispatch = oneOf("recorded", "uncertain", "bound");
const Attempt = obj({
  ...originFields,
  ...refFields,
  peerId: Id,
  assignment: Assignment,
  continuation: Continuation,
  retryOfAttemptId: opt(Id),
  dispatch: Dispatch,
  binding: opt(Binding),
  outcome: opt(OutcomeRevision),
});
const Page = obj({ rows: arr(Attempt), next: opt(str()) });

const Eligibility = oneOf("ready", "busy", "stopped", "revoked");
const DeliveryState = oneOf(
  "pending",
  "notification-only",
  "reserved",
  "accepted",
  "unknown",
  "suppressed",
);
const Notification = obj({
  ...refFields,
  requestId: Id,
  revision: int(),
  outcome: Outcome,
  state: DeliveryState,
});
const Reservation = obj({
  ...originFields,
  ...refFields,
  requestId: Id,
  reservationId: Id,
});
const Acceptance = obj({
  ...originFields,
  ...refFields,
  requestId: Id,
  submissionId: Id,
});
const Notice = obj({
  ...originFields,
  requestId: Id,
  notice: str({ max: 256 }),
});

export type AttemptOrigin = Static<typeof Origin>;
export type AttemptRef = Static<typeof Ref>;
export type AttemptRecord = Static<typeof Attempt>;
export type CreateAttempt = Static<typeof Create>;
export type VerifiedAttemptReceipt = Static<typeof Receipt>;
export type VerifiedOutcomeProjection = Static<typeof Projection>;
export type ContinuationEligibility = Static<typeof Eligibility>;
export type ContinuationNotification = Static<typeof Notification>;
export type ContinuationReservation = Static<typeof Reservation>;
export type VerifiedContinuationAcceptance = Static<typeof Acceptance>;

// The local object is never served as a remote or imported by the web facet.
const Store = meshPlugin.local("attempt-store", {
  version: 6,
  params: {},
  members: {
    create: method(
      obj({ origin: Origin, input: Create }),
      obj({ created: bool(), attempt: Attempt }),
    ),
    get: method(obj({ origin: Origin, ref: Ref }), nullable(Attempt)),
    list: method(obj({ origin: Origin, after: opt(str()) }), Page),
    evidence: method(
      obj({ origin: Origin, after: opt(str()) }),
      obj({
        rows: arr(
          obj({
            attempt: Attempt,
            delivery: opt(DeliveryState),
            review: opt(bool()),
            recordedAt: opt(int()),
          }),
        ),
        next: opt(str()),
      }),
    ),
    recordReview: method(
      obj({ origin: Origin, observation: ReviewObservation }),
      oneOf("recorded", "duplicate", "outcome"),
    ),
    bind: method(
      obj({ origin: Origin, receipt: Receipt }),
      oneOf("bound", "duplicate"),
    ),
    claimDispatch: method(obj({ origin: Origin, ref: Ref }), bool()),
    markDispatchUncertain: method(
      obj({ origin: Origin, ref: Ref }),
      oneOf("marked", "duplicate", "bound"),
    ),
    reviseOutcome: method(
      obj({ origin: Origin, projection: Projection }),
      oneOf("applied", "duplicate", "stale"),
    ),
    currentNotification: method(
      obj({ origin: Origin, ref: Ref }),
      nullable(Notification),
    ),
    listNotifications: method(
      obj({ origin: Origin, after: opt(str()) }),
      obj({ rows: arr(Notification), next: opt(str()) }),
    ),
    reserveContinuation: method(
      obj({
        origin: Origin,
        requestId: Id,
        projection: Projection,
        eligibility: Eligibility,
      }),
      nullable(Reservation),
    ),
    recheckContinuation: method(
      obj({
        origin: Origin,
        reservation: Reservation,
        projection: Projection,
        eligibility: Eligibility,
      }),
      nullable(Notice),
    ),
    recordContinuationUnknown: method(
      obj({ origin: Origin, reservation: Reservation }),
      bool(),
    ),
    recordContinuationAccepted: method(
      obj({ origin: Origin, receipt: Acceptance }),
      bool(),
    ),
  },
});

// ADR 0080. Revision zero is reserved for a historical review.
const EvidenceTimes = meshPlugin.table("evidence-times", {
  version: 1,
  columns: {
    originSessionId: str(),
    conversationId: str(),
    delegationId: str(),
    attemptId: str(),
    revision: int(),
    recordedAt: int(),
  },
  key: ["originSessionId", "conversationId", "delegationId", "attemptId"],
});
// ADR 0075. Presence means historical evidence only. Never read by dispatch.
const ReviewHistory = meshPlugin.table("review-history", {
  version: 1,
  columns: {
    originSessionId: str(),
    conversationId: str(),
    delegationId: str(),
    attemptId: str(),
    peerId: str(),
    sessionId: str(),
    submissionId: str(),
  },
  key: ["originSessionId", "conversationId", "delegationId", "attemptId"],
});
const Attempts = meshPlugin.table("attempts", {
  version: 1,
  columns: {
    originSessionId: str(),
    conversationId: str(),
    delegationId: str(),
    attemptId: str(),
    requestId: str(),
    retryOfAttemptId: opt(str()),
    peerId: str(),
    assignment: str(),
    continuation: str<Static<typeof Continuation>>(),
    dispatch: str<Static<typeof Dispatch>>(),
    bindingKey: str(),
    binding: opt(json(Binding, { version: 1 })),
    outcome: opt(json(OutcomeRevision, { version: 1 })),
  },
  key: ["originSessionId", "conversationId", "delegationId", "attemptId"],
  indexes: {
    by_request: [
      "originSessionId",
      "conversationId",
      "requestId",
      "delegationId",
      "attemptId",
    ],
    by_binding: [
      "bindingKey",
      "originSessionId",
      "conversationId",
      "delegationId",
      "attemptId",
    ],
  },
});

const Outbox = meshPlugin.table("continuation-outbox", {
  version: 1,
  columns: {
    originSessionId: str(),
    conversationId: str(),
    requestId: str(),
    delegationId: str(),
    attemptId: str(),
    transition: str(),
    revision: int(),
    outcome: json(Outcome, { version: 1 }),
    state: str<Static<typeof DeliveryState>>(),
    reservation: opt(
      json(obj({ id: Id, epoch: Id, checked: bool() }), { version: 1 }),
    ),
    acceptedSubmissionId: opt(str()),
  },
  key: ["originSessionId", "conversationId", "requestId"],
  indexes: {
    by_transition: [
      "originSessionId",
      "conversationId",
      "delegationId",
      "attemptId",
      "transition",
      "requestId",
    ],
  },
});

const key = (
  origin: AttemptOrigin,
  { delegationId, attemptId }: AttemptRef,
) => ({
  ...origin,
  delegationId,
  attemptId,
});
const originRows = ({ originSessionId, conversationId }: AttemptOrigin) =>
  query(Attempts).where((row) =>
    and(
      eq(row.originSessionId, originSessionId),
      eq(row.conversationId, conversationId),
    ),
  );

// Keep storage-only fields out of both point lookups and list projections.
function project({
  originSessionId,
  conversationId,
  delegationId,
  attemptId,
  peerId,
  assignment,
  continuation,
  dispatch,
  retryOfAttemptId,
  binding,
  outcome,
}: AttemptRecord): AttemptRecord {
  return {
    originSessionId,
    conversationId,
    delegationId,
    attemptId,
    peerId,
    assignment,
    continuation,
    dispatch,
    ...(retryOfAttemptId === undefined ? {} : { retryOfAttemptId }),
    ...(binding ? { binding } : {}),
    ...(outcome ? { outcome } : {}),
  };
}
function projectNotification({
  delegationId,
  attemptId,
  requestId,
  revision,
  outcome,
  state,
}: ContinuationNotification): ContinuationNotification {
  return { delegationId, attemptId, requestId, revision, outcome, state };
}

function sameBinding(
  a: Static<typeof Binding>,
  b: Static<typeof Binding>,
): boolean {
  return (
    a.sessionId === b.sessionId &&
    a.submissionId === b.submissionId &&
    a.jobId === b.jobId
  );
}

function sameOutcome(
  a: Static<typeof Outcome>,
  b: Static<typeof Outcome>,
): boolean {
  return a.kind === "input-required" && b.kind === "input-required"
    ? a.requestId === b.requestId
    : a.kind === b.kind;
}

function exactBinding(
  row: AttemptRecord | undefined,
  projection: VerifiedAttemptReceipt,
): boolean {
  return (
    !!row?.binding &&
    row.peerId === projection.peerId &&
    sameBinding(row.binding, projection)
  );
}

const outboxKey = (origin: AttemptOrigin, requestId: string) => ({
  ...origin,
  requestId,
});
const notificationRows = ({ originSessionId, conversationId }: AttemptOrigin) =>
  query(Outbox).where((row) =>
    and(
      eq(row.originSessionId, originSessionId),
      eq(row.conversationId, conversationId),
    ),
  );
const transitionId = (outcome: Static<typeof Outcome>) =>
  outcome.kind === "input-required"
    ? `decision:${outcome.requestId}`
    : "terminal";
const noticeByOutcome = {
  completed: "A delegated attempt completed.",
  failed: "A delegated attempt failed.",
  "input-required": "A delegated attempt needs input.",
};

function sameOrigin(a: AttemptOrigin, b: AttemptOrigin): boolean {
  return (
    a.originSessionId === b.originSessionId &&
    a.conversationId === b.conversationId
  );
}

function sameRef(a: AttemptRef, b: AttemptRef): boolean {
  return a.delegationId === b.delegationId && a.attemptId === b.attemptId;
}

type RoamFacetHost = Parameters<Parameters<typeof defineFacet>[0]>[0];

export function serveAttemptStore(host: RoamFacetHost): void {
  const epoch = uuidv7();
  host.serve(Store, (_params, self) => {
    const rows = self.table(Attempts);
    const times = self.table(EvidenceTimes);
    const reviews = self.table(ReviewHistory);
    const outbox = self.table(Outbox);

    async function isActive(tx: Tx, origin: AttemptOrigin, ref: AttemptRef) {
      const delegation = originRows(origin).where((row) =>
        eq(row.delegationId, ref.delegationId),
      );
      const parents = new Set<string>();
      let after: string | undefined;
      do {
        const page = await tx.page(
          rows,
          delegation,
          50,
          after === undefined ? {} : { after },
        );
        for (const { retryOfAttemptId } of page.items) {
          if (retryOfAttemptId === undefined) continue;
          // Refuse to choose a head for a fork already recorded by the old store.
          if (
            retryOfAttemptId === ref.attemptId ||
            parents.has(retryOfAttemptId)
          )
            return false;
          parents.add(retryOfAttemptId);
        }
        after = page.next;
      } while (after !== undefined);
      return true;
    }

    async function findTransition(
      tx: Tx,
      origin: AttemptOrigin,
      ref: AttemptRef,
      transition: string,
    ) {
      const page = await tx.page(
        outbox,
        notificationRows(origin).where((row) =>
          and(
            eq(row.delegationId, ref.delegationId),
            eq(row.attemptId, ref.attemptId),
            eq(row.transition, transition),
          ),
        ),
        1,
      );
      return page.items[0];
    }

    async function currentTransition(
      tx: Tx,
      origin: AttemptOrigin,
      row: AttemptRecord | undefined,
    ) {
      if (!row?.outcome) return null;
      const found = await findTransition(
        tx,
        origin,
        row,
        transitionId(row.outcome.outcome),
      );
      if (!found || !sameOutcome(found.outcome, row.outcome.outcome))
        return null;
      return projectNotification(found);
    }

    function addTransition(
      tx: Tx,
      origin: AttemptOrigin,
      ref: AttemptRef,
      value: Static<typeof OutcomeRevision>,
      state: Static<typeof DeliveryState>,
    ) {
      tx.put(outbox, {
        ...key(origin, ref),
        ...value,
        requestId: uuidv7(),
        transition: transitionId(value.outcome),
        state,
      });
    }

    async function suppressPrevious(
      tx: Tx,
      origin: AttemptOrigin,
      row: AttemptRecord,
      rememberV1 = false,
    ) {
      if (!row.outcome) return;
      const previous = await findTransition(
        tx,
        origin,
        row,
        transitionId(row.outcome.outcome),
      );
      if (!previous) {
        // Remember the known v1 outcome, without making old work sendable.
        if (rememberV1)
          addTransition(tx, origin, row, row.outcome, "suppressed");
      } else if (
        previous.state === "pending" ||
        previous.state === "reserved"
      ) {
        tx.update(outbox, outboxKey(origin, previous.requestId), {
          state: "suppressed",
        });
      }
    }

    async function eligible(
      tx: Tx,
      origin: AttemptOrigin,
      projection: VerifiedOutcomeProjection,
      notification: ContinuationNotification,
      eligibility: ContinuationEligibility,
    ) {
      const attempt = await tx.get(rows, key(origin, projection));
      if (
        !sameRef(notification, projection) ||
        !exactBinding(attempt, projection) ||
        attempt?.continuation !== "automatic" ||
        attempt.outcome?.revision !== projection.revision ||
        !sameOutcome(attempt.outcome.outcome, projection.outcome) ||
        !sameOutcome(notification.outcome, projection.outcome)
      )
        return false;
      if (
        eligibility === "stopped" ||
        eligibility === "revoked" ||
        !(await isActive(tx, origin, projection))
      ) {
        tx.update(outbox, outboxKey(origin, notification.requestId), {
          state: "suppressed",
        });
        return false;
      }
      return eligibility === "ready";
    }

    // One Chord owner serializes the read/check/write, including across origins.
    return {
      create: ({ origin, input }, ctx) =>
        self.tx(async (tx) => {
          const {
            items: [existing],
          } = await tx.page(
            rows,
            originRows(origin).where((row) =>
              eq(row.requestId, input.requestId),
            ),
            1,
          );
          if (existing) {
            const same =
              "retryOf" in input
                ? existing.delegationId === input.retryOf.delegationId &&
                  existing.retryOfAttemptId === input.retryOf.attemptId
                : existing.retryOfAttemptId === undefined &&
                  existing.peerId === input.peerId &&
                  existing.assignment === input.assignment &&
                  existing.continuation === (input.continuation ?? "automatic");
            if (!same)
              throw invalid(
                "args",
                "Attempt creation request conflicts with its recorded intent",
              );
            return { created: false, attempt: project(existing) };
          }
          let pinned;
          if ("retryOf" in input) {
            const previous = await tx.get(rows, key(origin, input.retryOf));
            if (!previous)
              throw forbidden("Attempt not found in authorized origin");
            if (!(await isActive(tx, origin, previous)))
              throw invalid(
                "args",
                "Cannot retry a superseded or ambiguous attempt",
              );
            await suppressPrevious(tx, origin, previous);
            pinned = {
              delegationId: previous.delegationId,
              retryOfAttemptId: previous.attemptId,
              peerId: previous.peerId,
              assignment: previous.assignment,
              continuation: previous.continuation,
            };
          } else {
            pinned = {
              delegationId: uuidv7(),
              peerId: input.peerId,
              assignment: input.assignment,
              continuation: input.continuation ?? ("automatic" as const),
            };
          }
          const row = {
            ...origin,
            ...pinned,
            attemptId: uuidv7(),
            requestId: input.requestId,
            dispatch: "recorded" as const,
            bindingKey: "",
          };
          tx.put(rows, row);
          return { created: true, attempt: project(row) };
        }, ctx),
      get: async ({ origin, ref }, ctx) => {
        const row = await rows.get(key(origin, ref), ctx);
        return row ? project(row) : null;
      },
      list: async ({ origin, after }, ctx) => {
        const page = await rows.page(
          originRows(origin),
          50,
          ctx,
          after === undefined ? {} : { after },
        );
        return {
          rows: page.items.map(project),
          ...(page.next === undefined ? {} : { next: page.next }),
        };
      },
      evidence: ({ origin, after }, ctx) =>
        self.tx(async (tx) => {
          const page = await tx.page(
            rows,
            originRows(origin),
            50,
            after === undefined ? {} : { after },
          );
          const items = [];
          for (const row of page.items) {
            const notice = await currentTransition(tx, origin, row);
            const history =
              !row.outcome && row.dispatch === "bound"
                ? await tx.get(reviews, key(origin, row))
                : undefined;
            const reviewed = history && exactBinding(row, history);
            const stamp =
              row.outcome || reviewed
                ? await tx.get(times, key(origin, row))
                : undefined;
            items.push({
              attempt: project(row),
              ...(reviewed ? { review: true } : {}),
              ...(stamp && stamp.revision === (row.outcome?.revision ?? 0)
                ? { recordedAt: stamp.recordedAt }
                : {}),
              ...(notice ? { delivery: notice.state } : {}),
            });
          }
          return {
            rows: items,
            ...(page.next === undefined ? {} : { next: page.next }),
          };
        }, ctx),
      recordReview: ({ origin, observation }, ctx) =>
        self.tx(async (tx) => {
          const at = key(origin, observation);
          const row = await tx.get(rows, at);
          if (
            !row ||
            row.dispatch !== "bound" ||
            row.binding?.jobId !== undefined ||
            !exactBinding(row, observation)
          )
            throw forbidden("Review requires the exact bound destination");
          if (row.outcome) return "outcome";
          const prior = await tx.get(reviews, at);
          if (prior) {
            if (!exactBinding(row, prior))
              throw forbidden("Review history conflicts with binding");
            return "duplicate";
          }
          const { peerId, sessionId, submissionId } = observation;
          tx.put(times, { ...at, revision: 0, recordedAt: Date.now() });
          tx.put(reviews, { ...at, peerId, sessionId, submissionId });
          return "recorded";
        }, ctx),
      bind: ({ origin, receipt }, ctx) =>
        self.tx(async (tx) => {
          const at = key(origin, receipt);
          const row = await tx.get(rows, at);
          if (!row || row.peerId !== receipt.peerId)
            throw forbidden("Attempt or pinned peer mismatch");
          if (row.binding) {
            if (!sameBinding(row.binding, receipt))
              throw invalid("args", "Attempt already has a different binding");
            return "duplicate";
          }
          const { sessionId, submissionId, jobId } = receipt;
          // A different job claim cannot turn the same accepted input into another submission.
          const bindingKey = JSON.stringify([
            receipt.peerId,
            sessionId,
            submissionId,
          ]);
          const collision = await tx.page(
            rows,
            query(Attempts).where((r) => eq(r.bindingKey, bindingKey)),
            1,
          );
          if (collision.items.length)
            throw invalid("args", "Destination submission is already bound");
          const binding = {
            sessionId,
            submissionId,
            ...(jobId === undefined ? {} : { jobId }),
          };
          tx.update(rows, at, { bindingKey, binding, dispatch: "bound" });
          return "bound";
        }, ctx),
      // ADR 0085: unlike recording an uncertain past send, prospective
      // dispatch must reject a superseded or ambiguous branch atomically.
      claimDispatch: ({ origin, ref }, ctx) =>
        self.tx(async (tx) => {
          const at = key(origin, ref);
          const row = await tx.get(rows, at);
          if (
            !row ||
            row.dispatch !== "recorded" ||
            !(await isActive(tx, origin, ref))
          )
            return false;
          tx.update(rows, at, { dispatch: "uncertain" });
          return true;
        }, ctx),
      markDispatchUncertain: ({ origin, ref }, ctx) =>
        self.tx(async (tx) => {
          const at = key(origin, ref);
          const row = await tx.get(rows, at);
          if (!row) throw forbidden("Attempt not found in authorized origin");
          if (row.dispatch === "bound") return "bound";
          if (row.dispatch === "uncertain") return "duplicate";
          tx.update(rows, at, { dispatch: "uncertain" });
          return "marked";
        }, ctx),
      reviseOutcome: ({ origin, projection }, ctx) =>
        self.tx(async (tx) => {
          const at = key(origin, projection);
          const row = await tx.get(rows, at);
          if (!row || !exactBinding(row, projection)) {
            throw forbidden("Outcome requires the exact bound destination");
          }
          const { revision, outcome } = projection;
          const current = row.outcome;
          if (current && revision < current.revision) return "stale";
          if (current && revision === current.revision) {
            if (!sameOutcome(current.outcome, outcome))
              throw invalid(
                "args",
                "Outcome revision conflicts with the recorded outcome",
              );
            return "duplicate";
          }
          const changed = !current || !sameOutcome(current.outcome, outcome);
          if (changed) {
            if (current && current.outcome.kind !== "input-required")
              throw invalid(
                "args",
                "Projection conflicts with the recorded terminal outcome",
              );
            if (
              await findTransition(
                tx,
                origin,
                projection,
                transitionId(outcome),
              )
            )
              throw invalid("args", "Projection reopens a recorded decision");
            await suppressPrevious(tx, origin, row, true);
          }
          tx.put(times, { ...at, revision, recordedAt: Date.now() });
          tx.update(rows, at, { outcome: { revision, outcome } });
          if (changed) {
            const state =
              row.continuation === "notification-only"
                ? "notification-only"
                : (await isActive(tx, origin, projection))
                  ? "pending"
                  : "suppressed";
            addTransition(tx, origin, projection, { revision, outcome }, state);
          }
          return "applied";
        }, ctx),
      currentNotification: ({ origin, ref }, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, key(origin, ref));
          return currentTransition(tx, origin, row);
        }, ctx),
      listNotifications: async ({ origin, after }, ctx) => {
        const page = await outbox.page(
          notificationRows(origin),
          50,
          ctx,
          after === undefined ? {} : { after },
        );
        return {
          rows: page.items.map(projectNotification),
          ...(page.next === undefined ? {} : { next: page.next }),
        };
      },
      reserveContinuation: (
        { origin, requestId, projection, eligibility },
        ctx,
      ) =>
        self.tx(async (tx) => {
          const at = outboxKey(origin, requestId);
          const row = await tx.get(outbox, at);
          if (
            row?.state !== "pending" ||
            !(await eligible(tx, origin, projection, row, eligibility))
          )
            return null;
          const reservationId = uuidv7();
          tx.update(outbox, at, {
            state: "reserved",
            reservation: { id: reservationId, epoch, checked: false },
          });
          return { ...key(origin, row), requestId, reservationId };
        }, ctx),
      recheckContinuation: (
        { origin, reservation, projection, eligibility },
        ctx,
      ) =>
        self.tx(async (tx) => {
          if (!sameOrigin(origin, reservation)) return null;
          const at = outboxKey(origin, reservation.requestId);
          const row = await tx.get(outbox, at);
          if (
            row?.state !== "reserved" ||
            !sameRef(row, reservation) ||
            row.reservation?.id !== reservation.reservationId
          )
            return null;
          if (!(await eligible(tx, origin, projection, row, eligibility)))
            return null;
          // The durable reservation never becomes pending again. Only its original
          // host lifetime can take the one pre-submission notice.
          if (row.reservation.epoch !== epoch || row.reservation.checked)
            return null;
          tx.update(outbox, at, {
            reservation: { ...row.reservation, checked: true },
          });
          return { ...at, notice: noticeByOutcome[row.outcome.kind] };
        }, ctx),
      recordContinuationUnknown: ({ origin, reservation }, ctx) =>
        self.tx(async (tx) => {
          if (!sameOrigin(origin, reservation)) return false;
          const at = outboxKey(origin, reservation.requestId);
          const row = await tx.get(outbox, at);
          if (
            !row ||
            !sameRef(row, reservation) ||
            row.reservation?.id !== reservation.reservationId
          )
            return false;
          if (row.state === "unknown") return true;
          if (
            row.state !== "reserved" &&
            !(row.state === "suppressed" && row.reservation.checked)
          )
            return false;
          tx.update(outbox, at, { state: "unknown" });
          return true;
        }, ctx),
      recordContinuationAccepted: ({ origin, receipt }, ctx) =>
        self.tx(async (tx) => {
          if (!sameOrigin(origin, receipt)) return false;
          const at = outboxKey(origin, receipt.requestId);
          const row = await tx.get(outbox, at);
          if (!row?.reservation?.checked || !sameRef(row, receipt))
            return false;
          if (row.state === "accepted") {
            if (row.acceptedSubmissionId !== receipt.submissionId)
              throw invalid(
                "args",
                "Acceptance conflicts with the recorded submission",
              );
            return true;
          }
          tx.update(outbox, at, {
            state: "accepted",
            acceptedSubmissionId: receipt.submissionId,
          });
          return true;
        }, ctx),
    };
  });
}

/**
 * Trusted server code supplies a fresh, passive authorization check for the
 * exact stable origin on every call. Return null to deny; never trust a scope
 * selected by the browser or model. The local store itself grants nothing.
 */
export function attemptsForOrigin<C extends Context & Pick<Ctx, "get">>(
  ctx: C,
  authorizeOrigin: (ctx: C) => Promise<AttemptOrigin | null>,
) {
  async function run<T>(
    use: (
      store: Awaited<ReturnType<typeof open>>,
      origin: AttemptOrigin,
    ) => Promise<T>,
  ): Promise<T> {
    const origin = await authorizeOrigin(ctx);
    if (!origin) throw forbidden("Current attempt origin access is required");
    ctx.abortSignal?.throwIfAborted();
    const store = await open();
    try {
      return await use(store, origin);
    } finally {
      store.release();
    }
  }
  const open = () => ctx.get(Store, {});
  return {
    /** requestId is locally issued for one intent. Nothing here authorizes dispatch. */
    create: (
      input: CreateAttempt,
      authorizeRetry?: (
        origin: AttemptOrigin,
        previous: AttemptRef,
      ) => Promise<boolean>,
    ) =>
      run(async (store, origin) => {
        if (
          "retryOf" in input &&
          (await authorizeRetry?.(origin, input.retryOf)) !== true
        ) {
          throw forbidden("A new attempt requires explicit authorization");
        }
        ctx.abortSignal?.throwIfAborted();
        return store.create({ origin, input }, ctx);
      }),
    get: (ref: AttemptRef) =>
      run((store, origin) => store.get({ origin, ref }, ctx)),
    list: (after?: string) =>
      run((store, origin) =>
        store.list({ origin, ...(after === undefined ? {} : { after }) }, ctx),
      ),
    evidence: (after?: string) =>
      run((store, origin) =>
        store.evidence(
          { origin, ...(after === undefined ? {} : { after }) },
          ctx,
        ),
      ),
    /** Pass only a receipt that trusted server code already verified for this origin and attempt. */
    bind: (receipt: VerifiedAttemptReceipt) =>
      run((store, origin) => store.bind({ origin, receipt }, ctx)),
    /** Only an already verified ADR 0074 release. Never infer from an empty read. */
    recordReview: (observation: Static<typeof ReviewObservation>) =>
      run((store, origin) => store.recordReview({ origin, observation }, ctx)),
    claimDispatch: (ref: AttemptRef) =>
      run((store, origin) => store.claimDispatch({ origin, ref }, ctx)),
    markDispatchUncertain: (ref: AttemptRef) =>
      run((store, origin) => store.markDispatchUncertain({ origin, ref }, ctx)),
    /** Pass only an explicit projection already verified and authorized by trusted server code. */
    reviseOutcome: (projection: VerifiedOutcomeProjection) =>
      run((store, origin) => store.reviseOutcome({ origin, projection }, ctx)),
    currentNotification: (ref: AttemptRef) =>
      run((store, origin) => store.currentNotification({ origin, ref }, ctx)),
    listNotifications: (after?: string) =>
      run((store, origin) =>
        store.listNotifications(
          { origin, ...(after === undefined ? {} : { after }) },
          ctx,
        ),
      ),
    /** Only trusted server code supplies the freshly verified projection and current eligibility. */
    reserveContinuation: (
      requestId: string,
      projection: VerifiedOutcomeProjection,
      eligibility: ContinuationEligibility,
    ) =>
      run((store, origin) =>
        store.reserveContinuation(
          { origin, requestId, projection, eligibility },
          ctx,
        ),
      ),
    /** Reverify both inputs; a successful recheck consumes the reservation's one local handoff. */
    recheckContinuation: (
      reservation: ContinuationReservation,
      projection: VerifiedOutcomeProjection,
      eligibility: ContinuationEligibility,
    ) =>
      run((store, origin) =>
        store.recheckContinuation(
          { origin, reservation, projection, eligibility },
          ctx,
        ),
      ),
    recordContinuationUnknown: (reservation: ContinuationReservation) =>
      run((store, origin) =>
        store.recordContinuationUnknown({ origin, reservation }, ctx),
      ),
    /** Only pass independently verified acceptance of this request in this exact origin. */
    recordContinuationAccepted: (receipt: VerifiedContinuationAcceptance) =>
      run((store, origin) =>
        store.recordContinuationAccepted({ origin, receipt }, ctx),
      ),
  };
}
