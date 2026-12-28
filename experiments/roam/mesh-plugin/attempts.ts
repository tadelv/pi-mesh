// SPDX-License-Identifier: GPL-3.0-or-later
import {
  and,
  arr,
  bool,
  type Ctx,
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

export type AttemptOrigin = Static<typeof Origin>;
export type AttemptRef = Static<typeof Ref>;
export type AttemptRecord = Static<typeof Attempt>;
export type CreateAttempt = Static<typeof Create>;
export type VerifiedAttemptReceipt = Static<typeof Receipt>;
export type VerifiedOutcomeProjection = Static<typeof Projection>;

// The local object is never served as a remote or imported by the web facet.
const Store = meshPlugin.local("attempt-store", {
  version: 1,
  params: {},
  members: {
    create: method(
      obj({ origin: Origin, input: Create }),
      obj({ created: bool(), attempt: Attempt }),
    ),
    get: method(obj({ origin: Origin, ref: Ref }), nullable(Attempt)),
    list: method(obj({ origin: Origin, after: opt(str()) }), Page),
    bind: method(
      obj({ origin: Origin, receipt: Receipt }),
      oneOf("bound", "duplicate"),
    ),
    markDispatchUncertain: method(
      obj({ origin: Origin, ref: Ref }),
      oneOf("marked", "duplicate", "bound"),
    ),
    reviseOutcome: method(
      obj({ origin: Origin, projection: Projection }),
      oneOf("applied", "duplicate", "stale"),
    ),
  },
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

function project({
  requestId: _requestId,
  bindingKey: _bindingKey,
  ...row
}: AttemptRecord & {
  requestId: string;
  bindingKey: string;
}): AttemptRecord {
  return row;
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

type RoamFacetHost = Parameters<Parameters<typeof defineFacet>[0]>[0];

export function serveAttemptStore(host: RoamFacetHost): void {
  host.serve(Store, (_params, self) => {
    const rows = self.table(Attempts);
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
          if (
            !row?.binding ||
            row.peerId !== projection.peerId ||
            !sameBinding(row.binding, projection)
          ) {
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
          tx.update(rows, at, { outcome: { revision, outcome } });
          return "applied";
        }, ctx),
    };
  });
}

/**
 * Trusted server code supplies a fresh, passive authorization check for the
 * exact stable origin on every call. Return null to deny; never trust a scope
 * selected by the browser or model. The local store itself grants nothing.
 */
export function attemptsForOrigin<C extends Ctx>(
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
    /** Pass only a receipt that trusted server code already verified for this origin and attempt. */
    bind: (receipt: VerifiedAttemptReceipt) =>
      run((store, origin) => store.bind({ origin, receipt }, ctx)),
    markDispatchUncertain: (ref: AttemptRef) =>
      run((store, origin) => store.markDispatchUncertain({ origin, ref }, ctx)),
    /** Pass only an explicit projection already verified and authorized by trusted server code. */
    reviseOutcome: (projection: VerifiedOutcomeProjection) =>
      run((store, origin) => store.reviseOutcome({ origin, projection }, ctx)),
  };
}
