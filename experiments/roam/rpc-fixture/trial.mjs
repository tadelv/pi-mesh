// SPDX-License-Identifier: GPL-3.0-or-later
import { attemptsForOrigin } from "../mesh-plugin/attempts.ts";
import { noticeFence } from "../fence-fixture/intent.mjs";
import { askChoice } from "../fence-fixture/inbox.mjs";
import { verifyPrivateTarget } from "../fence-fixture/destination.mjs";
import { continueOnce } from "../fence-fixture/continue.ts";
import { observe } from "./agent.mjs";

import { codecFlow } from "./flow.mjs";
export async function stage(
  origin,
  agent,
  signal,
  continuation = "automatic",
  view,
  phone,
) {
  const { session, conversation } = origin;
  const { peerId } = agent;
  const scope = { originSessionId: session, conversationId: conversation };
  const use = (fn) =>
    origin.root((ctx) =>
      fn(
        attemptsForOrigin(ctx, async () => {
          await verifyPrivateTarget(origin);
          return scope;
        }),
      ),
    );
  return codecFlow({
    origin,
    agent,
    signal,
    continuation,
    view,
    phone,
    askChoice,
    use,
    gate: origin.planGate ?? noticeFence(origin, peerId),
    continueOnce,
    observe,
  });
}
