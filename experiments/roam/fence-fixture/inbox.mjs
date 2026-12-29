// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  BACKGROUND_CONTEXT as c,
  Question,
  until,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import {
  Things,
  raiseAsServer,
  RequestOutcomeOf,
} from "@earendil-works/pi-roam/v1/server";
import { attemptsForOrigin } from "../mesh-plugin/attempts.ts";
import { agent, controlReceipt } from "./transport.mjs";
import { fixture } from "./contract.ts";
import { assignment, stagedIntent } from "./intent.mjs";
import { verifyPrivateTarget } from "./destination.mjs";

export const startChoice = "Start this isolated attempt once";
export const refuseChoice = "Do not start";
export async function inboxIntent(
  origin,
  attempt,
  caller,
  link,
  permissions,
  cancel,
  lasts = 60000,
) {
  if (!Number.isSafeInteger(lasts) || lasts < 1 || lasts > 60000)
    throw RangeError("Invalid approval deadline");
  attempt = { ...attempt };
  const { server, session, conversation } = origin;
  const { peerId, delegationId, attemptId, continuation } = attempt;
  if (
    attempt.assignment !== assignment ||
    attempt.dispatch !== "recorded" ||
    attempt.originSessionId !== session ||
    attempt.conversationId !== conversation ||
    attempt.retryOfAttemptId ||
    peerId !== link.peer.id ||
    caller !== link.options.identity.peerId
  )
    throw Error("Invalid staged intent");
  const live = () => origin.server === server && !cancel.aborted;
  const scheduled = permissions.scheduled === true;
  const coordinator = stagedIntent(origin, { ...attempt }, caller, link, {
    scheduled,
    execute: () => live() && permissions.execute() === true,
    observe: () => live() && permissions.observe() === true,
    continue: () => live() && permissions.continue() === true,
  });
  const decision = await askOnce(
    origin,
    cancel,
    lasts,
    `${assignment} From ${caller}, session ${session}, main ${conversation}, to ${peerId}. Delegation ${delegationId}, attempt ${attemptId}. Follow-up: ${continuation}.${scheduled ? " One observation scheduled after 18 seconds." : ""}`,
    startChoice,
    refuseChoice,
    () => coordinator.start(cancel),
  );
  return { ...decision, authority: coordinator.authority };
}

// No callable answer or retry surface: exactly one observer owns the action.
export function askOnce(origin, cancel, lasts, question, yes, no, act) {
  return askChoice(origin, cancel, lasts, question, [yes], no, (current) =>
    act(current),
  );
}
export async function askChoice(
  origin,
  cancel,
  lasts,
  question,
  actions,
  no,
  act,
) {
  const choices = [...actions, no];
  if (
    !actions.length ||
    new Set(choices).size !== choices.length ||
    choices.some((c) => typeof c !== "string" || !c.trim())
  )
    throw Error("Invalid Inbox choices");
  const { server, session } = origin;
  const live = () => origin.server === server && !cancel.aborted;
  await verifyPrivateTarget(origin);
  const person = await origin.root(
    async (ctx) => (await owner(server, ctx)).person,
  );

  const end = performance.now() + lasts;
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(lasts)]);
  const current = () => live() && !signal.aborted && performance.now() < end;
  const { request, status } = await origin.root(async (ctx) => {
    const things = await ctx.get(Things, {});
    if (!current()) throw Error("Closed intent");
    return raiseAsServer(
      things,
      Question,
      {
        workspace: session,
        by: { kind: "plugin", plugin: origin.inboxPlugin ?? fixture.name },
        key: randomUUID(),
        lasts,
        to: [person],
        why: "One isolated test only; no external actions.",
        input: { question, choices },
      },
      ctx,
    );
  });
  if (status !== "open") throw Error("Expected fresh question");
  const done = (async () => {
    let outcome;
    try {
      outcome = await server.host.root(
        async (ctx) =>
          until(
            (await ctx.get(RequestOutcomeOf, { request })).outcome,
            (value) => value.kind !== "open",
            ctx,
          ),
        withAbortSignal(signal, c),
      );
      if (
        !current() ||
        outcome.kind !== "resolved" ||
        outcome.request !== request ||
        outcome.answers.length !== 1 ||
        outcome.answers[0].person !== person ||
        !choices.includes(outcome.result?.text) ||
        outcome.result.text === no ||
        outcome.answers[0].answer?.text !== outcome.result.text
      )
        return "denied";
      await verifyPrivateTarget(origin);
      if (
        (await origin.root(
          async (ctx) => (await owner(server, ctx)).person,
        )) !== person ||
        !current()
      )
        return "denied";
    } catch {
      return "denied";
    }
    return act(current, outcome.result.text);
  })();
  return { request, done };
}

export const stopChoice = "Permanently stop this isolated attempt";
export const keepChoice = "Leave it running";
export async function inboxStop(
  origin,
  caller,
  link,
  accepted,
  allowStop,
  cancel,
) {
  return turnQuestion(origin, caller, link, accepted, allowStop, cancel, false);
}

export const steerChoice = "Send the fixed correction once";
export const skipSteer = "Do not steer";
const offered = new WeakSet();
export async function inboxSteer(
  origin,
  caller,
  link,
  accepted,
  allowSteer,
  cancel,
) {
  // One disposable origin per task. Claim before the first asynchronous check.
  if (offered.has(origin.server)) throw Error("Steer offer spent");
  offered.add(origin.server);
  return turnQuestion(origin, caller, link, accepted, allowSteer, cancel, true);
}
async function turnQuestion(
  origin,
  caller,
  link,
  accepted,
  allowed,
  cancel,
  steer,
) {
  const { session, conversation, server } = origin;
  const { peer, options } = link;
  const peerId = peer.id;
  const { delegation_id, attempt_id, session_id, submission_id } = accepted;
  const receipt = { delegation_id, attempt_id, session_id, submission_id };
  const pinned = () =>
    origin.server === server &&
    !cancel.aborted &&
    origin.session === session &&
    origin.conversation === conversation &&
    link.peer === peer &&
    link.options === options &&
    peer.transport === "roam-tls" &&
    peer.id === peerId &&
    caller !== peerId &&
    options.identity.peerId === caller;
  const read = async () =>
    origin.root(async (ctx) => {
      const store = attemptsForOrigin(ctx, async () => {
        await verifyPrivateTarget(origin);
        return { originSessionId: session, conversationId: conversation };
      });
      const { rows, next } = await store.list();
      const [row] = rows;
      if (
        next !== undefined ||
        rows.length !== 1 ||
        row.retryOfAttemptId ||
        row.assignment !== assignment ||
        row.dispatch !== "bound" ||
        row.delegationId !== delegation_id ||
        row.attemptId !== attempt_id ||
        row.peerId !== peerId ||
        row.binding?.jobId !== undefined ||
        row.binding?.sessionId !== session_id ||
        row.binding?.submissionId !== submission_id
      )
        return;
      if (steer) return row.outcome === undefined ? "bound" : undefined;
      if (row.outcome?.outcome.kind === "completed")
        return row.outcome.revision;
    });
  const revision = await read();
  if (!revision || !pinned() || allowed() !== true)
    throw Error(
      steer ? "No eligible steer binding" : "No eligible completed binding",
    );
  const target = `From ${caller}, session ${session}, main ${conversation}. Destination ${peerId}, session ${session_id}, submission ${submission_id}. Delegation ${delegation_id}, attempt ${attempt_id}.`;
  const skill = steer ? "roam.steer" : "roam.stop";
  return askOnce(
    origin,
    cancel,
    steer ? 30000 : 60000,
    steer
      ? `Send “Apply the isolated correction.” only to the original held turn. No replacement turn or retry. ${target}`
      : `Irreversible terminal stop after completion. ${target} The worker will be stopped and this attempt cannot resume.`,
    steer ? steerChoice : stopChoice,
    steer ? skipSteer : keepChoice,
    async (current) => {
      try {
        if (
          !current() ||
          (await read()) !== revision ||
          allowed() !== true ||
          !pinned() ||
          !current()
        )
          return "denied";
      } catch {
        return "denied";
      }
      try {
        const response = await agent.sendSkill(
          peer,
          skill,
          { ...receipt },
          options,
        );
        return controlReceipt(response, receipt, skill).state;
      } catch {
        return "unknown";
      }
    },
  );
}
