// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortController, AbortSignal */
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import { RequestOutcomeOf } from "@earendil-works/pi-roam/v1/server";
import {
  BACKGROUND_CONTEXT as c,
  Request,
  until,
  Workspace,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
  SessionWorkspace,
  SessionControl,
} from "@earendil-works/pi-roam/v1/sessions";
import { Fence, Placement, fixture, PublishApproval } from "./contract.ts";
import { makeHost, reopenHost, sessionAgent } from "./host.mjs";

// ADR 0050. One immutable approval in one disposable installation, never a
// caller-selected session or prompt. No browser, env var or plugin entrypoint.
export async function makeDestination(
  t,
  { peer, destinationId, delegation_id, attempt_id },
  script,
  recovery,
  probe = {},
) {
  if (!destinationId || !peer || peer === destinationId)
    throw Error("Distinct pinned peers required");
  const inference = probe.inference;
  if (
    inference &&
    (script || recovery || probe.permission || probe.progress || probe.cost)
  )
    throw Error("Inference requires fresh isolated task");
  if (
    probe.correctionModel &&
    (script ||
      recovery ||
      inference ||
      probe.permission ||
      probe.progress ||
      probe.cost)
  )
    throw Error("Correction needs its own disposable provider");
  const requirePermission = probe.permission === true;
  let publication;
  let withdrawn = false,
    consumed = false,
    check;
  const checks = new Map();
  let waiting, progressGrant, progressWindow;
  let outcomeGeneration = 0;
  let stopGeneration, turnApproval, route, action, reviewGrant, reviewClaim;
  let consumedControl = false;
  const host = recovery
    ? await reopenHost(t, recovery.target)
    : await makeHost(
        t,
        async (target) => {
          const recheck = check;
          if (
            !recheck ||
            withdrawn ||
            target.session !== session ||
            target.conversation !== conversation ||
            target.attempt !== attempt_id ||
            target.peer !== peer
          )
            return "denied";
          check = undefined;
          await verifyTarget();
          if (withdrawn) return "denied";
          recheck();
          return requirePermission
            ? "permission-task"
            : probe.progress
              ? "progress-task"
              : "task";
        },
        script ?? [
          '\u0001call report_attempt {"kind":"input-required"}',
          "Isolated report finished",
        ],
        (target) => {
          const recheck = checks.get(target.generation);
          if (!recheck) return false;
          recheck();
          if (
            !stopGeneration ||
            target.generation !== stopGeneration ||
            target.peer !== peer ||
            target.session !== session ||
            target.conversation !== conversation ||
            target.delegation !== delegation_id ||
            target.attempt !== attempt_id ||
            target.submission !== accepted?.submission_id
          )
            return false;
          stopGeneration = undefined;
          withdrawn = true;
          check = undefined;
          grant = undefined;
          waiting?.abort();
          progressWindow?.abort();
          return true;
        },
        {
          inference,
          correctionModel: probe.correctionModel,
          ...(inference ? { idleMs: 120000 } : {}),
          progress: (target, phase) => {
            const current = progressGrant;
            if (
              !current ||
              current.phase !== phase ||
              current.signal.aborted ||
              Object.entries(current.ref).some(
                ([field, value]) => target[field] !== value,
              )
            )
              return false;
            current.recheck();
            if (
              current.active() !== true ||
              withdrawn ||
              consumedControl ||
              progressGrant !== current ||
              !current.worker ||
              host.currentWorker(session) !== current.worker ||
              performance.now() >= current.until
            )
              return false;
            if (phase === "publish") outcomeGeneration++;
            current.phase = phase === "claim" ? "claimed" : "spent";
            return true;
          },
          review: {
            ...(requirePermission
              ? {
                  publication: (target) => {
                    const grant = publication;
                    publication = undefined;
                    if (
                      !grant ||
                      withdrawn ||
                      consumedControl ||
                      !grant.worker ||
                      host.currentWorker(session) !== grant.worker ||
                      target.kind !== "completed" ||
                      target.delegation !== delegation_id ||
                      target.submission !== accepted?.submission_id ||
                      Object.entries(ref).some(([k, v]) => target[k] !== v)
                    )
                      return false;
                    grant.recheck();
                    return !withdrawn && !grant.signal.aborted;
                  },
                }
              : {}),
            invalidate: () => {
              reviewGrant = undefined;
            },
            check: (target) => {
              const claim = reviewClaim;
              if (
                !claim ||
                claim.generation !== target.generation ||
                target.peer !== peer ||
                target.session !== session ||
                target.conversation !== conversation ||
                target.delegation !== delegation_id ||
                target.attempt !== attempt_id ||
                target.submission !== accepted?.submission_id
              )
                return false;
              claim.recheck();
              return (
                !withdrawn &&
                !consumedControl &&
                claim.sameMain() &&
                !!claim.worker &&
                host.currentWorker(session) === claim.worker
              );
            },
          },
        },
      );
  const { root, session, conversation } = host;
  const approver = requirePermission
    ? (await owner(host.server, c)).person
    : undefined;
  const ref = { peer, session, conversation, attempt: attempt_id };
  const refuse = () => {
    throw Error("Destination approval unavailable");
  };
  async function verifyTarget() {
    if (withdrawn) return refuse();
    await verifyPrivateTarget(host);
  }
  let pendingGrant;
  let decisionEpoch = 0;
  let observation,
    accepted,
    grant,
    decision,
    confirmationReceipt,
    expectedMarker;
  const turn = () => ({
    conversation,
    attempt: attempt_id,
    submission: accepted.submission_id,
  });
  const matches = (a, b) =>
    a &&
    b &&
    a.delegation_id === b.delegation_id &&
    a.attempt_id === b.attempt_id &&
    a.session_id === b.session_id &&
    a.submission_id === b.submission_id;
  const destination = {
    host,
    // Operator actions only, never on the wire. Replace rather than mutate
    // the grant so revoke-and-regrant cannot authorize an in-flight read.
    allowReview(caller, receipt) {
      if (withdrawn || caller !== peer || !matches(accepted, receipt))
        return refuse();
      reviewGrant = { ...accepted };
    },
    revokeReview() {
      reviewGrant = undefined;
    },
    async readReview(caller, receipt, recheck) {
      const current = reviewGrant;
      if (withdrawn || caller !== peer || !matches(current, receipt))
        return refuse();
      recheck();
      await verifyTarget();
      const marked = await root(async (ctx) =>
        (await ctx.get(Fence, {})).needsReview(
          {
            ...ref,
            delegation: delegation_id,
            submission: current.submission_id,
          },
          ctx,
        ),
      );
      recheck();
      const authorizeRelease = () => !withdrawn && current === reviewGrant;
      if (!marked || !authorizeRelease()) return refuse();
      return {
        projection: { ...current, state: "needs-review" },
        authorizeRelease,
      };
    },
    allowRead(caller, receipt) {
      if (withdrawn || caller !== peer || !matches(accepted, receipt))
        return refuse();
      waiting?.abort();
      grant = { ...accepted };
    },
    revokeRead() {
      waiting?.abort();
      grant = undefined;
    },
    // ADR 0071: local operator only. Never return the hint as evidence.
    async observeReport(caller, request, recheck, signal) {
      const current = grant;
      if (
        waiting ||
        withdrawn ||
        caller !== peer ||
        !matches(current, request) ||
        signal.aborted
      )
        return refuse();
      const controller = new AbortController();
      waiting = controller;
      const deadline = performance.now() + 2000;
      const bound = AbortSignal.any([
        controller.signal,
        signal,
        AbortSignal.timeout(2000),
      ]);
      const live = () =>
        !bound.aborted &&
        performance.now() < deadline &&
        !withdrawn &&
        grant === current;
      const check = () => {
        recheck();
        if (!live()) return refuse();
      };
      try {
        check();
        await verifyTarget();
        check();
        await root(async (ctx) => {
          const fence = await ctx.get(Fence, {});
          const status = await fence.reportState(
            {
              ...ref,
              delegation: delegation_id,
              submission: current.submission_id,
            },
            ctx,
          );
          if (status === "unavailable") return refuse();
          await probe.beforeAttach?.(status);
          check();
          const watch = await fence.reportHint.watch(
            withAbortSignal(bound, ctx),
          );
          try {
            check();
            if (watch.value === "ready") return;
            if (watch.value !== "empty" || status === "ready") return refuse();
            const change = Promise.withResolvers();
            watch.start(async (frame) =>
              change.resolve(
                frame.kind === "value" &&
                  !frame.retired &&
                  frame.value === "ready",
              ),
            );
            probe.attached?.();
            if (
              !(await Promise.race([
                change.promise,
                watch.closed.then(() => false),
              ]))
            )
              return refuse();
          } finally {
            await watch.stop();
            probe.detached?.();
          }
        });
        check();
        const result = await destination.readOutcome(caller, current, check);
        check();
        if (!result.authorizeRelease()) return refuse();
        return {
          projection: result.projection,
          authorizeRelease: () => live() && result.authorizeRelease(),
        };
      } finally {
        waiting = undefined;
      }
    },
    async readOutcome(caller, request, recheck) {
      const current = grant,
        generation = outcomeGeneration;
      if (!matches(current, request)) return refuse();
      const report = await destination.read(
        caller,
        request,
        request.submission_id,
        recheck,
      );
      if (!report || withdrawn || grant !== current) return refuse();
      const { kind, requestId } = report.outcome;
      return {
        authorizeRelease: () =>
          !withdrawn && current === grant && generation === outcomeGeneration,
        projection: {
          ...current,
          revision: report.revision,
          outcome:
            kind === "input-required"
              ? { kind, request_id: requestId }
              : { kind },
        },
      };
    },
    // Local test barrier only. No worker request, grant or answer handle.
    async waitForHeldEvidence() {
      const current = route;
      if (!current?.placement.held) return refuse();
      const evidence = await until(
        current.placement.held,
        (value) => value !== null,
        current.ctx,
      );
      if (
        !evidence ||
        current !== route ||
        evidence.submission !== accepted.submission_id
      )
        return refuse();
    },
    allowPending(caller, receipt) {
      if (withdrawn || caller !== peer || !matches(accepted, receipt))
        return refuse();
      pendingGrant = { ...accepted };
    },
    revokePending() {
      pendingGrant = undefined;
    },
    async readPending(caller, receipt, recheck) {
      const current = route,
        approval = pendingGrant;
      if (
        !current ||
        !approval ||
        caller !== peer ||
        !matches(approval, receipt)
      )
        return refuse();
      const valid = () => {
        // Unlike a durable report, the original held grant cannot move to
        // another listener, even if it admits the very same peer identity.
        if (current.recheck.generation !== recheck.generation) return false;
        try {
          current.recheck();
        } catch {
          return false;
        }
        if (
          withdrawn ||
          consumedControl ||
          current !== route ||
          current.ctx.abortSignal?.aborted ||
          pendingGrant !== approval ||
          performance.now() >= current.until ||
          !current.worker ||
          host.currentWorker(session) !== current.worker
        )
          return false;
        const held = current.placement.held?.value;
        return (
          !!held &&
          held.attempt === attempt_id &&
          held.conversation === conversation &&
          held.submission === approval.submission_id
        );
      };
      if (!valid()) return refuse();
      recheck();
      await verifyTarget();
      recheck();
      if (!valid()) return refuse();
      return {
        authorizeRelease: valid,
        projection: { ...approval, state: "confirmation-pending" },
      };
    },
    async pendingConfirmation() {
      const current = route;
      if (!current || withdrawn || consumedControl) return null;
      const handle = await current.placement.pending(turn(), current.ctx);
      return current === route && !withdrawn && !consumedControl
        ? handle
        : null;
    },
    async allowConfirmation(caller, receipt, handle, value) {
      if (
        caller !== peer ||
        !matches(accepted, receipt) ||
        typeof value !== "boolean" ||
        !handle
      )
        return refuse();
      const epoch = ++decisionEpoch;
      decision = undefined;
      if (
        handle !== (await destination.pendingConfirmation()) ||
        epoch !== decisionEpoch ||
        withdrawn ||
        consumedControl
      )
        return refuse();
      decision = { id: randomUUID(), handle, value };
    },
    revokeConfirmation() {
      decisionEpoch++;
      decision = undefined;
    },
    confirmationReceipt: () =>
      confirmationReceipt && { ...confirmationReceipt },
    async confirm(caller, { handle, answer, ...receipt }, recheck) {
      await destination.answerConfirmation(
        caller,
        receipt,
        handle,
        answer,
        recheck,
      );
      return { ...receipt, state: "confirmed" };
    },
    async answerConfirmation(caller, receipt, handle, value, recheck) {
      const current = route,
        approval = decision;
      const valid = () =>
        !withdrawn &&
        !consumedControl &&
        current === route &&
        decision === approval;
      if (
        !current ||
        !approval ||
        caller !== peer ||
        !matches(accepted, receipt) ||
        handle !== approval.handle ||
        value !== approval.value ||
        !valid()
      )
        return refuse();
      await verifyTarget();
      if (!valid() || handle !== (await destination.pendingConfirmation()))
        return refuse();
      (recheck ?? current.recheck)();
      if (!valid()) return refuse();
      consumedControl = true;
      decision = undefined;
      expectedMarker = value ? "test-allowed" : "test-declined";
      confirmationReceipt = {
        actor: caller,
        authority: "exact-local-grant",
        grantId: approval.id,
        handle,
        at: Date.now(),
        disposition: "unknown",
      };
      action = current.placement.answer(
        { ...turn(), handle, value },
        current.ctx,
      );
      if (!(await action)) throw Error("Unconfirmed answer");
      await observation;
      if (confirmationReceipt.disposition !== "confirmed")
        throw Error("Unconfirmed answer");
      return { ...confirmationReceipt };
    },
    allowTurn(caller, receipt, operation) {
      if (
        withdrawn ||
        consumedControl ||
        caller !== peer ||
        !matches(accepted, receipt) ||
        !["abort", "steer"].includes(operation)
      )
        return refuse();
      turnApproval = { operation };
    },
    revokeTurn() {
      turnApproval = undefined;
    },
    async act(caller, receipt, operation, recheck) {
      const approval = turnApproval,
        current = route;
      if (
        withdrawn ||
        consumedControl ||
        !current ||
        !approval ||
        approval.operation !== operation ||
        caller !== peer ||
        !matches(accepted, receipt)
      )
        return refuse();
      const valid = () =>
        !withdrawn &&
        current === route &&
        turnApproval === approval &&
        !consumedControl;
      await verifyTarget();
      if (!valid()) return refuse();
      const turn = {
        attempt: attempt_id,
        submission: accepted.submission_id,
        conversation,
      };
      if (!(await current.placement.active(turn, current.ctx)) || !valid())
        return refuse();
      if (operation === "steer" && (await destination.pendingConfirmation()))
        return refuse();
      (recheck ?? current.recheck)();
      if (!valid()) return refuse();
      consumedControl = true;
      action = (async () => {
        if (operation === "steer")
          return {
            submission: await current.placement.steer(turn, current.ctx),
          };
        const result = await current.control.stop(
          { conversation },
          current.ctx,
        );
        if (!result.stopped) return refuse();
        const reason = await current.placement.verifyAbort(turn, current.ctx);
        if (reason !== "aborted") throw Error("Abort unconfirmed");
        return { reason };
      })();
      return action;
    },
    allowStop(caller, receipt) {
      if (caller !== peer || !matches(accepted, receipt)) return refuse();
      stopGeneration = randomUUID();
    },
    revokeStop() {
      stopGeneration = undefined;
    },
    async stopAccepted(caller, receipt, recheck = () => {}) {
      const generation = stopGeneration;
      if (
        !generation ||
        checks.has(generation) ||
        caller !== peer ||
        !matches(accepted, receipt)
      )
        return refuse();
      const request = {
        ...ref,
        delegation: delegation_id,
        submission: receipt.submission_id,
        generation,
      };
      checks.set(generation, recheck);
      try {
        return await root(async (ctx) =>
          (await ctx.get(Fence, {})).stopAccepted(request, ctx),
        );
      } finally {
        checks.delete(generation);
      }
    },
    controls: {
      "roam.stop": async (caller, receipt, recheck) => ({
        ...receipt,
        state: await destination.stopAccepted(caller, receipt, recheck),
      }),
      "roam.abort": async (caller, receipt, recheck) => {
        await destination.act(caller, receipt, "abort", recheck);
        return { ...receipt, state: "aborted" };
      },
      "roam.steer": async (caller, receipt, recheck) => {
        await destination.act(caller, receipt, "steer", recheck);
        return { ...receipt, state: "steered" };
      },
    },
    observed: () => observation,
    async read(caller, request, submission, recheck) {
      if (
        withdrawn ||
        caller !== peer ||
        request.delegation_id !== delegation_id ||
        request.attempt_id !== attempt_id
      )
        return refuse();
      recheck();
      await verifyTarget();
      const report = await root(async (ctx) =>
        (await ctx.get(Fence, {})).readReport(
          { ...ref, delegation: delegation_id, submission },
          ctx,
        ),
      );
      if (withdrawn) return refuse();
      recheck();
      return (
        report && {
          delegationId: delegation_id,
          attemptId: attempt_id,
          peerId: destinationId,
          sessionId: session,
          submissionId: submission,
          revision: Number(report.revision),
          outcome: {
            kind: report.kind,
            ...(report.requestId ? { requestId: report.requestId } : {}),
          },
        }
      );
    },
    withdraw() {
      waiting?.abort();
      progressWindow?.abort();
      withdrawn = true;
      check = undefined;
    },
    async stop() {
      waiting?.abort();
      progressWindow?.abort();
      withdrawn = true;
      check = undefined;
      return root(async (ctx) => (await ctx.get(Fence, {})).terminal(ref, ctx));
    },
    async place(caller, request, recheck) {
      if (
        withdrawn ||
        consumed ||
        caller !== peer ||
        request.delegation_id !== delegation_id ||
        request.attempt_id !== attempt_id
      )
        return refuse();
      consumed = true;
      await verifyTarget();
      const { promise, resolve, reject } = Promise.withResolvers();
      const auditRoot =
        requirePermission || inference
          ? (fn) =>
              host.server.host.root(
                fn,
                withAbortSignal(
                  AbortSignal.timeout(
                    inference ? 135000 : probe.correctionModel ? 30000 : 65000,
                  ),
                  c,
                ),
              )
          : root;
      observation = auditRoot(async (ctx) => {
        const fence = await ctx.get(Fence, {});
        if (withdrawn) return refuse();
        recheck();
        if (!(await fence.reserve(ref, ctx))) return refuse();
        if (withdrawn) {
          await fence.terminal(ref, ctx);
          return refuse();
        }
        check = recheck;
        try {
          const placement = await ctx.get(Placement, { session });
          const worker = host.currentWorker(session),
            routeDeadline = performance.now() + 4000;
          const receipt = await placement.place(
            { conversation, attempt: attempt_id },
            ctx,
          );
          if (
            receipt.requestId !== `mesh.fence-fixture:${attempt_id}` ||
            receipt.session !== session ||
            receipt.conversation !== conversation ||
            !["queued", "placed", "done"].includes(receipt.status)
          )
            return refuse();
          if (
            !(await fence.bind(
              {
                ...ref,
                delegation: delegation_id,
                submission: receipt.submissionId,
              },
              ctx,
            ))
          )
            return refuse();
          accepted = {
            delegation_id,
            attempt_id,
            session_id: session,
            submission_id: receipt.submissionId,
          };
          const control = await ctx.get(SessionControl, { session });
          route = {
            control,
            placement,
            ctx,
            recheck,
            worker,
            until: routeDeadline,
          };
          resolve({ ...accepted });
          // Retain original demand only; no status read can start a worker.
          const evidence = await placement.audit({ conversation }, ctx);
          probe.audited?.({ ...evidence });
          if (
            confirmationReceipt &&
            evidence.text === "Report the isolated test decision." &&
            evidence.confirmed === confirmationReceipt.handle &&
            evidence.marker === expectedMarker &&
            evidence.submissionId === accepted.submission_id &&
            evidence.plugin === fixture.name &&
            evidence.inputs === "1"
          )
            confirmationReceipt.disposition = "confirmed";
          if (
            evidence.submissionId !== receipt.submissionId ||
            evidence.plugin !== fixture.name ||
            evidence.text !== "Report the isolated test decision."
          )
            return false;
          await verifyTarget();
          if (withdrawn) return false;
          if (evidence.outcome === "unknown") {
            if (
              evidence.reportFree === true &&
              evidence.inputs === "1" &&
              evidence.answers === "1" &&
              evidence.queued === "0" &&
              !consumedControl
            ) {
              const generation = randomUUID();
              const main = await (
                await sessionAgent(session, ctx)
              ).main.watch(ctx);
              let valid = main.value === conversation;
              try {
                main.start(async (frame) => {
                  if (
                    frame.kind !== "value" ||
                    frame.retired ||
                    frame.value !== conversation
                  )
                    valid = false;
                });
                void main.closed.then(() => {
                  valid = false;
                });
                await probe.beforeReview?.();
                await verifyTarget();
                reviewClaim = {
                  generation,
                  worker,
                  recheck,
                  sameMain: () =>
                    valid &&
                    main.value === conversation &&
                    host.conversation === conversation,
                };
                await fence.markReview(
                  {
                    ...ref,
                    delegation: delegation_id,
                    submission: receipt.submissionId,
                    generation,
                  },
                  ctx,
                );
              } finally {
                reviewClaim = undefined;
                await main.stop();
              }
            }
            return false;
          }
          if (
            inference &&
            (evidence.outcome !== "input-required" ||
              !evidence.modelSettled ||
              evidence.queued !== "0" ||
              (await inference.witnessed()) !== true)
          )
            return false;
          await probe.beforePublish?.();
          if (requirePermission) {
            if (evidence.outcome !== "completed" || !evidence.permission)
              return false;
            const admin = await owner(host.server, ctx);
            if (admin.person !== approver) return false;
            const client = await host.server.client(admin, ctx);
            const view = await client.root(
              async (read) =>
                (
                  await read.get(Request, { request: evidence.permission })
                ).read({}, read),
              ctx,
            );
            const auth = await until(
              (
                await ctx.get(RequestOutcomeOf, {
                  request: evidence.permission,
                })
              ).outcome,
              () => true,
              ctx,
            );
            if (
              !verifiedPublication(
                { session, conversation, attempt: attempt_id, approver },
                evidence,
                view,
                auth,
              )
            )
              return false;
            await verifyTarget();
            publication = { worker, recheck, signal: ctx.abortSignal };
          }
          if (withdrawn) return false;
          recheck();
          const published = await fence.publish(
            {
              ...ref,
              delegation: delegation_id,
              submission: receipt.submissionId,
              kind: evidence.outcome,
            },
            ctx,
          );
          if (
            !published ||
            !probe.progress ||
            evidence.outcome !== "input-required"
          )
            return published;
          // The operator owns this barrier. Holding the worker is bounded;
          // the notification and the read grant cannot authorize a new input.
          const bound = {
            ...ref,
            delegation: delegation_id,
            submission: receipt.submissionId,
          };
          const first = await fence.readReport(bound, ctx);
          if (
            first?.revision !== "1" ||
            first.kind !== "input-required" ||
            !first.requestId
          )
            return false;
          const limit = performance.now() + 2000;
          progressWindow = new AbortController();
          const timer = AbortSignal.any([
            progressWindow.signal,
            AbortSignal.timeout(2000),
            ...(ctx.abortSignal ? [ctx.abortSignal] : []),
          ]);
          const bounded = withAbortSignal(timer, ctx);
          if (timer.aborted) return false;
          const expired = new Promise((resolve) =>
            timer.addEventListener("abort", () => resolve(undefined), {
              once: true,
            }),
          );
          const offer = await Promise.race([
            probe.progress({ ...accepted }, first.requestId),
            expired,
          ]);
          if (
            !offer ||
            withdrawn ||
            !matches(accepted, offer.receipt) ||
            offer.decision !== first.requestId ||
            offer.peer !== peer ||
            offer.revision !== 1 ||
            typeof offer.active !== "function" ||
            performance.now() >= limit
          )
            return false;
          const ready = async () => {
            await verifyTarget();
            return root(host.inspect);
          };
          const state = await Promise.race([ready(), expired]);
          if (
            !state ||
            timer.aborted ||
            state.main !== conversation ||
            state.turn !== "idle" ||
            !worker ||
            host.currentWorker(session) !== worker ||
            withdrawn ||
            consumedControl ||
            performance.now() >= limit
          )
            return false;
          const step = {
            ...bound,
            decision: first.requestId,
            requestId: randomUUID(),
          };
          progressGrant = {
            ref: step,
            phase: "claim",
            signal: timer,
            until: limit,
            worker,
            active: offer.active,
            recheck,
          };
          const next = await Promise.race([
            placement.progress(step, bounded),
            expired,
          ]);
          if (!next || timer.aborted || progressGrant.phase !== "claimed")
            return false;
          await Promise.race([
            probe.beforeAdvance?.({ ...next }, { ...step }),
            expired,
          ]);
          if (timer.aborted) return false;
          const settled = await Promise.race([ready(), expired]);
          if (
            !settled ||
            settled.main !== conversation ||
            timer.aborted ||
            performance.now() >= limit
          )
            return false;
          progressGrant.ref = { ...step, ...next };
          progressGrant.phase = "publish";
          return await fence.advance({ ...step, ...next }, bounded);
        } finally {
          publication = undefined;
          progressGrant = undefined;
          progressWindow?.abort();
          route = undefined;
          if (action) await action.catch(() => {});
          check = undefined;
        }
      }).catch((error) => {
        reject(error);
        return false;
      });
      return promise;
    },
  };
  if (recovery) {
    const receipt = recovery.receipt;
    if (
      !matches(receipt, {
        delegation_id,
        attempt_id,
        session_id: session,
        submission_id: receipt.submission_id,
      }) ||
      typeof receipt.submission_id !== "string" ||
      !Number.isSafeInteger(Number(receipt.submission_id)) ||
      !/^[1-9][0-9]*$/.test(receipt.submission_id)
    )
      return refuse();
    accepted = {
      delegation_id,
      attempt_id,
      session_id: session,
      submission_id: receipt.submission_id,
    };
    const { allowRead, revokeRead, readOutcome } = destination;
    return { host, allowRead, revokeRead, readOutcome };
  }
  return destination;
}
export async function verifyPrivateTarget(host) {
  const { root, project, session, conversation, folder, machine, provider } =
    host;
  const refuse = () => {
    throw Error("Destination approval unavailable");
  };
  if ((await realpath(folder)) !== folder) return refuse();
  await root(async (ctx) => {
    const projectRef = await ctx.get(Workspace, { workspace: project });
    const entries = await until(projectRef.children, () => true, ctx);
    const matches = entries.rows.filter(
      (r) => r.workspace === session && r.kind === SessionWorkspace.name,
    );
    const presence = matches[0]?.presence;
    if (
      matches.length !== 1 ||
      presence?.kind !== "present" ||
      presence.access.private !== true ||
      presence.access.count !== 0 ||
      presence.access.elevated !== 0
    )
      return refuse();
    const current = await host.inspect(ctx);
    if (
      current.main !== conversation ||
      current.model?.provider !== provider ||
      current.model?.model !== (host.inference ? "gemma4:12b" : "faux-1") ||
      current.model?.thinking !== "off" ||
      current.location?.machine !== machine ||
      current.location?.folder !== folder
    )
      return refuse();
  });
}

// ADR 0088: one authenticated request read plus the stored server resolution.
export function verifiedPublication(
  { session, conversation, attempt, approver },
  evidence,
  view,
  auth,
) {
  return (
    !!approver &&
    !!evidence.permissionCall &&
    !!evidence.permission &&
    view?.request === evidence.permission &&
    view.type === PublishApproval.name &&
    view.workspace === session &&
    view.input?.attempt === attempt &&
    view.conversation?.session === session &&
    view.conversation.key === conversation &&
    view.conversation.toolCall === evidence.permissionCall &&
    auth?.kind === "resolved" &&
    auth.request === evidence.permission &&
    auth.answers.length === 1 &&
    auth.answers[0].person === approver &&
    auth.answers[0].answer?.allow === true &&
    auth.result?.allow === true
  );
}
