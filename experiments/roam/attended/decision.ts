// SPDX-License-Identifier: GPL-3.0-or-later
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  BACKGROUND_CONTEXT as c,
  Question,
  until,
  withAbortSignal,
  type SessionId,
} from "@earendil-works/pi-roam/v1";
import {
  Things,
  raiseAsServer,
  RequestOutcomeOf,
  type ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import { trial } from "./contract.ts";
import { requireTrial, type Link } from "./channel.ts";
export async function ask(
  runtime: ServerRuntime,
  link: Link,
  question: string,
  yes: string,
  lasts: number,
  session?: SessionId,
) {
  const end = performance.now() + lasts;
  const signal = AbortSignal.any([link.signal, AbortSignal.timeout(lasts)]);
  return runtime.host.root(
    async (ctx) => {
      const things = await ctx.get(Things, {});
      const person = await things.owner({}, ctx);
      const { request, status } = await raiseAsServer(
        things,
        Question,
        {
          workspace: session ?? (await things.pi({}, ctx)),
          key: randomUUID(),
          by: { kind: "plugin", plugin: trial.name },
          lasts,
          to: [person],
          why: "One isolated M8 attempt only. No account or transcript sharing.",
          input: { question, choices: [yes, "Decline"] },
        },
        ctx,
      );
      requireTrial(status === "open");
      const outcome = await until(
        (await ctx.get(RequestOutcomeOf, { request })).outcome,
        (v) => v.kind !== "open",
        ctx,
      );
      const matches = (value: unknown) =>
        !!value &&
        typeof value === "object" &&
        "text" in value &&
        value.text === yes;
      requireTrial(
        outcome.kind === "resolved" &&
          outcome.request === request &&
          outcome.answers.length === 1 &&
          outcome.answers[0]?.person === person &&
          matches(outcome.answers[0].answer) &&
          matches(outcome.result) &&
          (await things.owner({}, ctx)) === person &&
          link.live() &&
          performance.now() < end,
      );
      return request;
    },
    withAbortSignal(signal, c),
  );
}
