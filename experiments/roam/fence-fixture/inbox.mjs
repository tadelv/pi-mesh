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
  await verifyPrivateTarget(origin);
  const person = await origin.root(
    async (ctx) => (await owner(server, ctx)).person,
  );

  const end = performance.now() + lasts;
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(lasts)]);
  const current = () => live() && !signal.aborted && performance.now() < end;
  const coordinator = stagedIntent(origin, { ...attempt }, caller, link, {
    execute: () => live() && permissions.execute() === true,
    observe: () => live() && permissions.observe() === true,
    continue: () => live() && permissions.continue() === true,
  });
  const { request, status } = await origin.root(async (ctx) => {
    const things = await ctx.get(Things, {});
    if (!current()) throw Error("Closed intent");
    return raiseAsServer(
      things,
      Question,
      {
        workspace: session,
        by: { kind: "plugin", plugin: fixture.name },
        key: randomUUID(),
        lasts,
        to: [person],
        why: "One isolated test only; no external actions.",
        input: {
          question: `${assignment} From ${caller}, session ${session}, main ${conversation}, to ${peerId}. Delegation ${delegationId}, attempt ${attemptId}. Follow-up: ${continuation}.`,
          choices: [startChoice, refuseChoice],
        },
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
        outcome.answers[0].answer?.text !== startChoice ||
        outcome.result?.text !== startChoice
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
    return coordinator.start(cancel);
  })();
  return { authority: coordinator.authority, request, done };
}
