// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { env } from "node:process";
import { BACKGROUND_CONTEXT as c, Request } from "@earendil-works/pi-roam/v1";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import test from "node:test";
import assert from "node:assert/strict";
import { PHONE, DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import { makePlan } from "./planner/origin.mjs";
import { choose } from "./fence-fixture/inbox-browser.mjs";
import { freshAgent, auditDestination } from "./rpc-fixture/agent.mjs";
import { stage } from "./rpc-fixture/trial.mjs";
import { inspect } from "./rpc-fixture/overseer.mjs";
const browser = env.MESH_PLAN_SERVER_ONLY !== "1";
async function reply(origin, request, choice) {
  const client = await origin.server.client(await owner(origin.server, c), c);
  return client.root(
    async (context) =>
      (await context.get(Request, { request })).answer(
        { answer: { text: choice } },
        context,
      ),
    c,
  );
}
test(
  `ADR 0107 ${browser ? "desktop" : "server-only"} plan, reconnect and continue same native main`,
  { timeout: 75000 },
  async (t) => {
    const origin = await makePlan(t, { browser });
    const agent = await freshAgent(t);
    const flow = await stage(origin, agent, AbortSignal.timeout(50000));
    const steps = Array.from({ length: 3 }, () => Promise.withResolvers());
    let offers = 0;
    const finished = flow
      .run((id) => steps[offers++].resolve(id))
      .then(
        (value) => ({ value }),
        (error) => ({ error }),
      );
    for (const [i, choice] of [
      "Start once",
      "Steer once",
      "Run tests once",
    ].entries()) {
      const request = await Promise.race([
        steps[i].promise,
        finished.then((out) => {
          throw out.error ?? Error("unexpected end");
        }),
      ]);
      if (!browser) {
        await reply(origin, request, choice);
        continue;
      }
      await choose(
        origin,
        request,
        flow.attemptId,
        choice,
        [origin.session, agent.peerId],
        {
          viewport: i ? PHONE : DESKTOP,
          choices:
            i === 1
              ? ["Steer once", "Abort run", "Stop job", "Do not authorize"]
              : undefined,
        },
      );
    }
    const { value, error } = await finished;
    if (error) throw error;
    assert.equal(value, "accepted");
    assert.equal(await flow.run(), "spent");
    await auditDestination(agent);
    await inspect(origin, flow, "accepted");
    await origin.reopen();
    assert.equal(agent.starts(), 1);
    assert.equal(
      (await agent.call("process.stop", { job_id: flow.job().job_id })).state,
      "exited",
    );
  },
);

test(
  "ADR 0107 changed plan before Start cannot dispatch",
  { timeout: 30000 },
  async (t) => {
    const origin = await makePlan(t, { browser: false });
    const agent = await freshAgent(t);
    const flow = await stage(origin, agent, AbortSignal.timeout(20000));
    const request = Promise.withResolvers();
    const result = flow.run(request.resolve);
    const id = await request.promise;
    await origin.changePlan();
    await reply(origin, id, "Start once");
    await assert.rejects(result, /original plan changed before dispatch/);
    assert.equal(agent.starts(), 0);
    assert.equal(await flow.run(), "spent");
  },
);
