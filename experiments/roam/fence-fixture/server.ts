// SPDX-License-Identifier: GPL-3.0-or-later
// ADR 0049. Never install on a shared server: deliberately refuses ALL other workers.
import {
  contribute,
  obj,
  query,
  eq,
  allow,
  deny,
  constant,
  defineFacet,
  forbidden,
  str,
  bool,
  opt,
  uuidv7,
  type SessionId,
  type Context,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  WorkerRunnerWraps,
  serveRequestTypes,
  ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import {
  Progress,
  Cost,
  Review,
  Seal,
  Authority,
  PublishApproval,
  Claim,
  Fence,
  fixture,
  reference,
} from "./contract.ts";
const Slot = fixture.table("slot", {
  version: 1,
  columns: {
    slot: str(),
    session: reference.session,
    attempt: str(),
    peer: str(),
    stopped: bool(),
  },
  key: ["slot"],
});
const Target = fixture.table("target", {
  version: 1,
  columns: { slot: str(), conversation: str() },
  key: ["slot"],
});
const Accepted = fixture.table("accepted", {
  version: 1,
  columns: { slot: str(), delegation: str(), submission: str() },
  key: ["slot"],
});
const Reviews = fixture.table("settlement-review", {
  version: 1,
  columns: { slot: str(), delegation: str(), submission: str() },
  key: ["slot"],
});
const Reports = fixture.table("reports", {
  version: 1,
  columns: {
    slot: str(),
    delegation: str(),
    submission: str(),
    kind: str<"completed" | "failed" | "input-required">(),
    requestId: opt(str()),
  },
  key: ["slot"],
});
const Later = fixture.table("second-report", {
  version: 1,
  columns: {
    slot: str(),
    delegation: str(),
    submission: str(),
    decision: str(),
    requestId: str(),
    nextSubmission: str(),
    kind: str<"completed" | "input-required">(),
    nextDecision: opt(str()),
  },
  key: ["slot"],
});
const validRequest = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
    id,
  );
const validId = (value: string) =>
  /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
const key = { slot: "only" };
export default defineFacet((host) => {
  let permit: { session: SessionId; deadline: number } | undefined;
  let sealed = false,
    permissionRequired = false;
  let progressWorker: unknown, costWorker: unknown;
  let claim:
    | {
        session: SessionId;
        attempt: string;
        peer: string;
        conversation: string;
        deadline: number;
      }
    | undefined;
  let original:
    | {
        session: SessionId;
        attempt: string;
        conversation: string;
        peer: string;
        worker: unknown;
      }
    | undefined;
  host.serve(
    Claim,
    ({ session }, _principal, _admitted, self) => {
      const runtime = self.registry(ServerRuntime),
        progress = self.registry(Progress),
        cost = self.registry(Cost);
      return {
        cost: async ({ total }, ctx) => {
          const sink = cost.value;
          if (
            !sink ||
            !ctx.incarnation ||
            costWorker !== ctx.incarnation ||
            ctx.incarnation !== runtime.value.currentWorker(session) ||
            sealed ||
            !Number.isFinite(total) ||
            total < 0
          )
            return false;
          costWorker = undefined;
          try {
            await sink(total);
          } catch {
            return false;
          }
          return true;
        },
        progress: async (ref, ctx) => {
          if (
            sealed ||
            session !== ref.session ||
            !ctx.incarnation ||
            progressWorker !== ctx.incarnation ||
            ctx.incarnation !== runtime.value.currentWorker(session)
          )
            return false;
          progressWorker = undefined;
          return progress.value?.(ref, "claim") === true;
        },
        notice: async ({ attempt, conversation, requestId }, ctx) => {
          const slot = original;
          if (
            !slot ||
            slot.session !== session ||
            slot.attempt !== attempt ||
            slot.conversation !== conversation ||
            !ctx.incarnation ||
            slot.worker !== ctx.incarnation ||
            ctx.incarnation !== runtime.value.currentWorker(session) ||
            sealed
          )
            return false;
          original = undefined;
          const authority = await ctx.get(Authority, {});
          const allowed = await authority.check(
            { session, conversation, peer: slot.peer, attempt: requestId },
            ctx,
          );
          return (
            !sealed &&
            ctx.incarnation === runtime.value.currentWorker(session) &&
            allowed === "completed"
          );
        },
        consume: async ({ attempt, conversation }, ctx) => {
          if (
            !ctx.incarnation ||
            ctx.incarnation !== runtime.value.currentWorker(session) ||
            sealed ||
            permit ||
            !claim ||
            claim.session !== session ||
            claim.attempt !== attempt ||
            claim.conversation !== conversation ||
            performance.now() >= claim.deadline
          )
            return "denied";
          const current = claim;
          claim = undefined;
          const authority = await ctx.get(Authority, {});
          const allowed = await authority.check(
            { session, conversation, attempt, peer: current.peer },
            ctx,
          );
          if (
            sealed ||
            ctx.incarnation !== runtime.value.currentWorker(session) ||
            performance.now() >= current.deadline
          )
            return "denied";
          if (allowed === "task" && cost.value) {
            costWorker = ctx.incarnation;
            return "cost-task";
          }
          if (allowed === "cost-task") return "denied";
          if (allowed === "permission-task") permissionRequired = true;
          if (allowed === "progress-task") progressWorker = ctx.incarnation;
          if (allowed === "busy-origin" || allowed === "decision-origin")
            original = { ...current, worker: ctx.incarnation };
          return allowed;
        },
      };
    },
    {
      admit: ({ session }, principal) =>
        constant(
          principal.kind === "worker" && principal.session === session
            ? allow({})
            : deny("Worker mismatch"),
        ),
    },
  );
  contribute(host, fixture.id("worker-fence"), (self) => {
    serveRequestTypes(self, [PublishApproval]);
    self.contribute(WorkerRunnerWraps, (inner) => ({
      start: async (address, context) => {
        if (
          sealed ||
          !permit ||
          permit.session !== address.params.session ||
          performance.now() >= permit.deadline ||
          context.abortSignal?.aborted
        )
          throw forbidden("No fresh attempt permit");
        permit = undefined;
        return inner.start(address, context);
      },
      stop: inner.stop.bind(inner),
      retry: inner.retry.bind(inner),
      remove: inner.remove.bind(inner),
      stored: inner.stored.bind(inner),
      state: inner.state.bind(inner),
      pids: inner.pids.bind(inner),
      reload: inner.reload.bind(inner),
    }));
  });
  host.serve(Fence, (_params, self) => {
    const accepted = self.table(Accepted),
      seal = self.registry(Seal);
    async function exit(session: SessionId, ctx: Context) {
      const runner = await runtime.value.runner(ctx);
      if (!runner) throw forbidden("Missing runner");
      await runner.stop(session);
      const state = runner.state()[session];
      return (
        runner.pids().length === 0 && (!state || state.status === "failed")
      );
    }
    const later = self.table(Later),
      progress = self.registry(Progress);
    const reports = self.table(Reports),
      reviews = self.table(Reviews),
      review = self.registry(Review);
    const rows = self.table(Slot),
      targets = self.table(Target);
    const runtime = self.registry(ServerRuntime);
    const reportQueries = self.queries(
      reports,
      { map: ({ slot }) => ({ slot }) },
      {
        one: [
          obj({}),
          () => query(Reports).where((row) => eq(row.slot, key.slot)),
        ],
      },
    );
    const slotQueries = self.queries(
      rows,
      { map: ({ stopped }) => ({ stopped }) },
      {
        one: [
          obj({}),
          () => query(Slot).where((row) => eq(row.slot, key.slot)),
        ],
      },
    );
    const reportRows = self.liveQuery(reportQueries.one, {}, { first: 1 });
    const slotRows = self.liveQuery(slotQueries.one, {}, { first: 1 });
    const reviewStatus = (
      ref: Parameters<typeof inspect>[0],
      ctx: Context,
      generation?: string,
    ) =>
      self.tx(async (tx) => {
        const slot = await tx.get(rows, key),
          target = await tx.get(targets, key),
          binding = await tx.get(accepted, key),
          record = await tx.get(reviews, key),
          report = await tx.get(reports, key);
        if (
          sealed ||
          !slot ||
          slot.stopped ||
          slot.peer !== ref.peer ||
          slot.session !== ref.session ||
          slot.attempt !== ref.attempt ||
          target?.conversation !== ref.conversation ||
          binding?.delegation !== ref.delegation ||
          binding.submission !== ref.submission ||
          report
        )
          return false;
        if (generation === undefined)
          return (
            record?.delegation === ref.delegation &&
            record.submission === ref.submission
          );
        if (record || review.value?.check({ ...ref, generation }) !== true)
          return false;
        tx.put(reviews, {
          ...key,
          delegation: ref.delegation,
          submission: ref.submission,
        });
        return true;
      }, ctx);
    const inspect = (
      ref: {
        session: SessionId;
        peer: string;
        attempt: string;
        conversation: ConversationKey;
        delegation: string;
        submission: string;
      },
      ctx: Context,
    ) =>
      self.tx(async (tx) => {
        const binding = await tx.get(accepted, key);
        const slot = await tx.get(rows, key),
          target = await tx.get(targets, key),
          record = await tx.get(reports, key);
        if (
          !binding ||
          binding.delegation !== ref.delegation ||
          binding.submission !== ref.submission ||
          !slot ||
          slot.stopped ||
          slot.peer !== ref.peer ||
          slot.session !== ref.session ||
          slot.attempt !== ref.attempt ||
          target?.conversation !== ref.conversation ||
          sealed
        )
          return null;
        const next = await tx.get(later, key);
        if (!record) return next ? null : ("absent" as const);
        if (
          record.delegation !== ref.delegation ||
          record.submission !== ref.submission ||
          (record.kind === "input-required"
            ? typeof record.requestId !== "string" ||
              !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
                record.requestId,
              )
            : !["completed", "failed"].includes(record.kind) ||
              record.requestId !== undefined)
        )
          return null;
        if (next) {
          if (
            record.kind !== "input-required" ||
            next.decision !== record.requestId ||
            next.delegation !== ref.delegation ||
            next.submission !== ref.submission ||
            !validId(next.nextSubmission) ||
            next.nextSubmission === ref.submission ||
            !validRequest(next.requestId) ||
            next.requestId === ref.attempt ||
            (next.kind === "input-required"
              ? !next.nextDecision ||
                next.nextDecision === next.decision ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
                  next.nextDecision,
                )
              : next.kind !== "completed" || next.nextDecision !== undefined)
          )
            return null;
          return {
            revision: "2" as const,
            kind: next.kind,
            ...(next.nextDecision ? { requestId: next.nextDecision } : {}),
          };
        }
        return {
          revision: "1" as const,
          kind: record.kind,
          ...(record.requestId ? { requestId: record.requestId } : {}),
        };
      }, ctx);
    return {
      reserve: async (ref, ctx) => {
        const deadline = performance.now() + 5000;
        const reserved = await self.tx(async (tx) => {
          if (await tx.get(rows, key)) return false;
          tx.put(targets, { ...key, conversation: ref.conversation });
          tx.put(rows, {
            ...key,
            session: ref.session,
            attempt: ref.attempt,
            peer: ref.peer,
            stopped: false,
          });
          return true;
        }, ctx);
        if (
          !reserved ||
          sealed ||
          ctx.abortSignal?.aborted ||
          performance.now() >= deadline
        )
          return false;
        claim = { ...ref, deadline };
        permit = { session: ref.session, deadline };
        return true;
      },
      terminal: async (ref, ctx) => {
        await self.tx(async (tx) => {
          const row = await tx.get(rows, key);
          if (
            !row ||
            (await tx.get(targets, key))?.conversation !== ref.conversation ||
            row.peer !== ref.peer ||
            row.attempt !== ref.attempt ||
            row.session !== ref.session
          )
            throw forbidden("Attempt mismatch");
          sealed = true;
          claim = undefined;
          permit = undefined;
          if (!row.stopped) tx.update(rows, key, { stopped: true });
          return null;
        }, ctx);
        return exit(ref.session, ctx);
      },
      bind: async (ref, ctx) =>
        self.tx(async (tx) => {
          const row = await tx.get(rows, key);
          if (
            !row ||
            row.stopped ||
            row.peer !== ref.peer ||
            row.attempt !== ref.attempt ||
            row.session !== ref.session ||
            (await tx.get(targets, key))?.conversation !== ref.conversation ||
            (await tx.get(accepted, key))
          )
            return false;
          tx.put(accepted, {
            ...key,
            delegation: ref.delegation,
            submission: ref.submission,
          });
          return true;
        }, ctx),
      stopAccepted: async (ref, ctx) => {
        await self.tx(async (tx) => {
          const slot = await tx.get(rows, key),
            target = await tx.get(targets, key),
            bound = await tx.get(accepted, key);
          if (
            !slot ||
            slot.peer !== ref.peer ||
            slot.session !== ref.session ||
            slot.attempt !== ref.attempt ||
            target?.conversation !== ref.conversation ||
            bound?.delegation !== ref.delegation ||
            bound.submission !== ref.submission ||
            seal.value?.(ref) !== true
          )
            throw forbidden("Stop not authorized");
          sealed = true;
          permit = undefined;
          claim = undefined;
          if (!slot.stopped) tx.update(rows, key, { stopped: true });
          return null;
        }, ctx);
        try {
          return (await exit(ref.session, ctx)) ? "exit-confirmed" : "fenced";
        } catch {
          return "fenced";
        }
      },
      markReview: (ref, ctx) => reviewStatus(ref, ctx, ref.generation),
      needsReview: (ref, ctx) => reviewStatus(ref, ctx),
      advance: ({ kind, nextSubmission, ...ref }, ctx) =>
        self.tx(async (tx) => {
          const binding = await tx.get(accepted, key),
            slot = await tx.get(rows, key),
            target = await tx.get(targets, key),
            prior = await tx.get(reports, key),
            existing = await tx.get(later, key);
          if (
            sealed ||
            !binding ||
            binding.delegation !== ref.delegation ||
            binding.submission !== ref.submission ||
            !slot ||
            slot.stopped ||
            slot.peer !== ref.peer ||
            slot.session !== ref.session ||
            slot.attempt !== ref.attempt ||
            target?.conversation !== ref.conversation ||
            existing ||
            prior?.kind !== "input-required" ||
            prior.requestId !== ref.decision ||
            prior.submission !== ref.submission ||
            prior.delegation !== ref.delegation ||
            !validId(nextSubmission) ||
            nextSubmission === ref.submission ||
            !validRequest(ref.requestId) ||
            ref.requestId === ref.attempt ||
            progress.value?.({ ...ref, kind, nextSubmission }, "publish") !==
              true
          )
            return false;
          tx.put(later, {
            ...key,
            kind,
            nextSubmission,
            delegation: ref.delegation,
            submission: ref.submission,
            decision: ref.decision,
            requestId: ref.requestId,
            ...(kind === "input-required" ? { nextDecision: uuidv7() } : {}),
          });
          return true;
        }, ctx),
      publish: async (ref, ctx) =>
        self.tx(async (tx) => {
          const binding = await tx.get(accepted, key);
          const slot = await tx.get(rows, key),
            target = await tx.get(targets, key);
          if (
            !binding ||
            binding.delegation !== ref.delegation ||
            binding.submission !== ref.submission ||
            !slot ||
            slot.stopped ||
            slot.peer !== ref.peer ||
            slot.session !== ref.session ||
            slot.attempt !== ref.attempt ||
            target?.conversation !== ref.conversation ||
            (await tx.get(reports, key))
          )
            return false;
          const authorize = review.value?.publication;
          if ((permissionRequired || authorize) && authorize?.(ref) !== true)
            return false;
          // Any in-flight review must fail closed even if commit later fails.
          review.value?.invalidate();
          tx.put(reports, {
            ...key,
            delegation: ref.delegation,
            submission: ref.submission,
            kind: ref.kind,
            ...(ref.kind === "input-required" ? { requestId: uuidv7() } : {}),
          });
          return true;
        }, ctx),
      reportHint: self.derive(
        [reportRows, slotRows],
        ([{ rows: reports }, { rows: slots }]) =>
          !slots[0] || slots[0].stopped
            ? ("closed" as const)
            : reports.length
              ? ("ready" as const)
              : ("empty" as const),
      ),
      reportState: async (ref, ctx) => {
        const result = await inspect(ref, ctx);
        return result === null
          ? "unavailable"
          : result === "absent"
            ? "absent"
            : "ready";
      },
      readReport: async (ref, ctx) => {
        const result = await inspect(ref, ctx);
        return result === "absent" ? null : result;
      },
      phase: async (_input, ctx) => {
        const row = await rows.get(key, ctx);
        return !row ? "empty" : row.stopped ? "stopped" : "reserved";
      },
    };
  });
});
