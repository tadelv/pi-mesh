// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { attemptsForOrigin } from "../mesh-plugin/attempts.ts";
import { Fence, Placement } from "./contract.ts";
import { verifyPrivateTarget } from "./destination.mjs";
import { reconcile, watchContinuation } from "./reconcile.ts";
import {
  agent,
  delegationAcceptance,
  observeOnce,
  verifiedOutcome,
} from "./transport.mjs";

// ADR 0085: only an isolated, pre-staged assignment. No resume or retry API.
export const assignment = "Report the isolated test decision.";
const grants = new Map([
  ["A delegated attempt completed.", "completed"],
  ["A delegated attempt needs input.", "continuation"],
  ["A delegated attempt failed.", "failed"],
]);
export function stagedIntent(
  origin,
  attempt,
  caller,
  link,
  permissions,
  budgetMs = permissions.scheduled === true ? 28000 : 15000,
) {
  const scheduled = permissions.scheduled === true;
  if (
    !Number.isSafeInteger(budgetMs) ||
    budgetMs < 1 ||
    budgetMs > (scheduled ? 28000 : 15000)
  )
    throw RangeError("Invalid intent deadline");
  const { session, conversation } = origin;
  const scope = { originSessionId: session, conversationId: conversation };
  const { delegationId, attemptId, peerId, continuation } = attempt;
  const ref = { delegationId, attemptId };
  const tuple = { delegation_id: delegationId, attempt_id: attemptId };
  const { peer, options } = link;
  const use = (fn) =>
    origin.root((ctx) =>
      fn(
        attemptsForOrigin(ctx, async () => {
          await verifyPrivateTarget(origin);
          return scope;
        }),
      ),
    );
  const matches = (row) =>
    row?.originSessionId === session &&
    row.conversationId === conversation &&
    row.delegationId === delegationId &&
    row.attemptId === attemptId &&
    row.peerId === peerId &&
    !row.retryOfAttemptId &&
    row.assignment === assignment &&
    row.continuation === continuation;
  const pinned = () =>
    peer.transport === "roam-tls" &&
    peer.id === peerId &&
    options.identity.peerId === caller &&
    caller !== peerId;
  const { authority, delivery } = noticeFence(origin, peerId);
  async function start(cancel) {
    const end = performance.now() + budgetMs;
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(budgetMs)]);
    const active = () => !signal.aborted && performance.now() < end && pinned();
    const execution = () =>
      active() && permissions.execute() === true && active();
    const requestOptions = () => {
      const remaining = Math.floor(end - performance.now());
      if (!active() || remaining < 1) throw Error("Intent expired");
      return {
        ...options,
        timeoutMs: Math.min(remaining, 8000, options.timeoutMs ?? 8000),
      };
    };
    if (!pinned() || !matches(attempt) || !execution()) return "denied";
    const staged = await use((store) => store.get(ref));
    if (!matches(staged) || staged.dispatch !== "recorded") return "spent";
    if (!execution()) return "denied";
    if (!(await use((store) => store.claimDispatch(ref)))) return "spent";
    if (!execution()) return "uncertain";
    let receipt;
    try {
      receipt = delegationAcceptance(
        await agent.sendSkill(
          peer,
          "roam.delegate",
          { ...tuple },
          requestOptions(),
        ),
        tuple,
      );
    } catch {
      return "uncertain";
    }
    const binding = {
      ...ref,
      peerId,
      sessionId: receipt.session_id,
      submissionId: receipt.submission_id,
    };
    await use((store) => store.bind(binding));
    const row = await use((store) => store.get(ref));
    if (
      !matches(row) ||
      row.dispatch !== "bound" ||
      row.binding?.jobId !== undefined ||
      row.binding?.sessionId !== binding.sessionId ||
      row.binding?.submissionId !== binding.submissionId
    )
      return "unverified";
    const observe = () =>
      active() && permissions.observe() === true && active();
    const proceed = () =>
      observe() &&
      permissions.continue() === true &&
      continuation === "automatic" &&
      active();
    const read = async (target) => {
      if (
        !observe() ||
        target.peerId !== peerId ||
        Object.entries(receipt).some(([k, v]) => target[k] !== v)
      )
        return;
      let report;
      try {
        report = verifiedOutcome(
          await agent.sendSkill(
            peer,
            "roam.outcome",
            { ...receipt },
            requestOptions(),
          ),
          receipt,
        );
      } catch (error) {
        if (!scheduled) throw error;
        return;
      }
      if (!observe()) return;
      const { kind } = report.outcome;
      return {
        ...binding,
        revision: report.revision,
        outcome:
          kind === "input-required"
            ? { kind, requestId: report.outcome.request_id }
            : { kind },
      };
    };
    const { eligible, place } = delivery(proceed);
    if (!observe()) return "bound";
    if (scheduled) {
      // Never arm the remote wait in this profile, including when a sample misses.
      const due = performance.now() + 18000;
      try {
        while (performance.now() < due)
          await delay(Math.ceil(due - performance.now()), undefined, {
            signal,
          });
      } catch {
        return "closed";
      }
      if (!observe()) return "closed";
      return use(async (store) => {
        const page = await store.list();
        if (
          !observe() ||
          page.next !== undefined ||
          page.rows.length !== 1 ||
          !matches(page.rows[0])
        )
          return "closed";
        return reconcile(store, scope, read, eligible, place, observe, ref);
      });
    }
    return observeOnce(
      { peer, options: requestOptions() },
      binding,
      signal,
      () =>
        observe()
          ? watchContinuation(use, scope, read, eligible, place, signal, ref)
          : "closed",
    );
  }
  return { start, authority };
}

// Same one-use origin gate for both isolated destination profiles.
export function noticeFence(origin, peerId) {
  const { session, conversation } = origin;
  let permit;
  const authority = async (target) => {
    const current = permit;
    permit = undefined;
    if (
      !current ||
      target.session !== session ||
      target.conversation !== conversation ||
      target.peer !== peerId ||
      target.attempt !== current.requestId
    )
      return "denied";
    await verifyPrivateTarget(origin);
    const state = await origin.root(origin.inspect);
    return current.allowed() &&
      state.main === conversation &&
      (state.turn === undefined || state.turn === "idle")
      ? current.kind
      : "denied";
  };
  function delivery(proceed) {
    const eligible = async () => {
      if (!proceed()) return "revoked";
      await verifyPrivateTarget(origin);
      return origin.root(async (ctx) => {
        const phase = await (await ctx.get(Fence, {})).phase({}, ctx);
        if (phase === "stopped") return "stopped";
        if (phase !== "empty" || !proceed()) return "revoked";
        const state = await origin.inspect(ctx);
        return state.main === conversation &&
          (state.turn === undefined || state.turn === "idle") &&
          proceed()
          ? "ready"
          : "revoked";
      });
    };
    const place = async (offer) => {
      const kind = grants.get(offer.notice);
      if (
        !kind ||
        offer.originSessionId !== session ||
        offer.conversationId !== conversation ||
        (await eligible()) !== "ready"
      )
        return;
      return origin.root(async (ctx) => {
        const fence = await ctx.get(Fence, {});
        const target = {
          session,
          conversation,
          attempt: offer.requestId,
          peer: peerId,
        };
        if (!proceed() || !(await fence.reserve(target, ctx)) || !proceed())
          return;
        permit = { requestId: offer.requestId, kind, allowed: proceed };
        try {
          const placement = await ctx.get(Placement, { session });
          if (!proceed()) return;
          const ack = await placement.place(
            { conversation, attempt: offer.requestId },
            ctx,
          );
          const proof = await placement.audit({ conversation }, ctx);
          if (
            ack.session !== session ||
            ack.conversation !== conversation ||
            ack.requestId !== `mesh.fence-fixture:${offer.requestId}` ||
            proof.plugin !== "mesh.fence-fixture" ||
            proof.text !== offer.notice ||
            proof.submissionId !== ack.submissionId ||
            proof.inputs !== "1" ||
            proof.answers !== "1" ||
            proof.queued !== "0" ||
            proof.outcome !== "unknown"
          )
            return;
          return { ...ack, requestId: offer.requestId };
        } finally {
          permit = undefined;
        }
      });
    };
    return { eligible, place };
  }
  return { authority, delivery };
}
