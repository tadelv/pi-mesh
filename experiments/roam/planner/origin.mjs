// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { realpath } from "node:fs/promises";
import {
  BACKGROUND_CONTEXT as c,
  contribute,
  defineFacet,
  sessionOf,
  SIGN_IN_STORAGE,
  until,
  withTicks,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
  makeWorkspace,
  Things,
  OneThing,
  WorkerRunnerWraps,
  ServerRuntime,
  processLock,
} from "@earendil-works/pi-roam/v1/server";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
  AgentConversation,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
  Browser,
  DESKTOP,
  ids,
  owner,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { planner, plan, ready, summary, answer, Delivery } from "./contract.ts";
import { inspectSession } from "../fence-fixture/host.mjs";
import { verifyPrivateTarget } from "../fence-fixture/destination.mjs";
import { packagedStore } from "../rpc-fixture/overseer.mjs";
const ctx = () => withAbortSignal(AbortSignal.timeout(15000), c);
export async function makePlan(t, { browser = true } = {}) {
  let allowed, current;
  const starts = [];
  const guard = defineFacet((host) =>
    contribute(host, "test.plan.single", (self) => {
      const runtime = self.registry(ServerRuntime);
      current = (session) => runtime.value.currentWorker(session);
      self.contribute(WorkerRunnerWraps, (inner) => ({
        start: async (address, context) => {
          const s = address.params.session;
          if (!allowed || s !== allowed)
            throw Error("No other worker permitted");
          allowed = undefined;
          starts.push(s);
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
    }),
  );
  const server = await testServer(
    {
      plugins: [TEST_MODEL_PROVIDER, packagedStore, resolve("planner")],
      facets: [{ name: "test.plan-guard", facet: guard }],
      idleMs: 120000,
    },
    ctx(),
  );
  t.after(() => server.close(ctx()));
  assert.deepEqual(server.errors, []);
  const admin = await owner(server, c);
  const root = (fn) => server.host.root(fn, ctx());
  const folder = await realpath(server.home);
  const create = (kind, fields) =>
    root(async (context) => {
      const things = await context.get(Things, {});
      return (
        await makeWorkspace(
          things,
          kind,
          {
            workspace: await things.pi({}, context),
            by: { kind: "person", person: admin.person },
            ...fields,
          },
          context,
        )
      ).workspace;
    });
  const project = await create(Project, {
    name: "Plan project",
    input: { folder: ids.folder(folder) },
  });
  const provider = await testModelProvider(
    server,
    {
      workspace: project,
      by: admin,
      script: [ready, answer, "Unexpected extra turn"],
    },
    c,
  );
  const machine = await root(async (context) =>
    until(
      (await context.get(OneThing, { kind: ThisDevice.name })).thing,
      Boolean,
      context,
    ),
  );
  const session = sessionOf(
    await create(SessionWorkspace, {
      workspace: project,
      name: "Check the codec",
      input: {
        shared: false,
        location: { kind: "folder", location: { machine, folder } },
        model: { provider, model: ids.model("faux-1"), thinking: "off" },
      },
    }),
  );
  const inspect = inspectSession(session);
  const { main: conversation } = await root(inspect);
  const origin = {
    server,
    session,
    project,
    provider,
    folder,
    machine,
    conversation,
    starts,
    root,
    inspect,
    inboxPlugin: planner.name,
  };
  await verifyPrivateTarget(origin);
  const lock = `pi-roam-session:${join(server.dataDir, "workers", session)}`;
  await (await processLock(lock, ctx())).release();
  const show = async (first) => {
    const browser = await Browser.start();
    try {
      await browser.size(DESKTOP);
      const url = `http://127.0.0.1:${server.port}`;
      const issued = await root(async (context) =>
        (await context.get(SignIns, {})).issue(
          {
            person: admin.person,
            name: admin.name,
            subject: admin.person,
            provider: "test",
            label: "Disposable planner",
            kind: "browser",
          },
          context,
        ),
      );
      await browser.open(`${url}/_pi-roam/signed-in`);
      await browser.evaluate(
        `localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)},${JSON.stringify(issued.token)})`,
      );
      await browser.open(`${url}/at/w/${session}?app=pi.coding.app`);
      if (first) {
        await browser.type(
          "[data-composer-field] [contenteditable=true], [data-composer-field] textarea",
          plan,
        );
        await browser.click("[data-composer-send]");
      }
      for (const text of first ? [plan, ready] : [plan, ready, summary, answer])
        await browser.wait(
          `document.body.innerText.includes(${JSON.stringify(text)})`,
        );
    } finally {
      await browser.close();
    }
  };
  const history = async () => {
    const client = await server.client(admin, c);
    return client.root(async (context) => {
      const ref = await context.get(AgentConversation, {
        session,
        conversation,
      });
      const page = await withTicks(ref, "read").entries(
        { order: "ascending", limit: 50 },
        context,
      );
      assert.equal(page.more, false);
      return page.items.filter(
        (e) => e.kind !== "pi.system" && e.model?.length,
      );
    }, ctx());
  };
  const say = async (text) => {
    const client = await server.client(admin, c);
    await client.root(
      async (context) =>
        withTicks(
          await context.get(AgentConversation, { session, conversation }),
          "send",
        ).submit(
          { parts: [text], requestId: randomUUID(), whenBusy: "followUp" },
          context,
        ),
      ctx(),
    );
  };
  origin.changePlan = async () => {
    await say("Change the original plan.");
    for (let i = 0; i < 100; i++) {
      if (
        (await history()).length === 4 &&
        (await root(inspect)).turn === "idle"
      )
        return;
      await delay(60);
    }
    assert.fail("changed plan must be committed and idle");
  };
  allowed = session;
  if (browser) await show(true);
  else {
    await say(plan);
    for (let i = 0; i < 100 && (await history()).length < 2; i++)
      await delay(60);
  }
  const worker = current(session);
  assert.ok(worker);
  const pids = await server.workers(c);
  assert.equal(Object.keys(pids).length, 1);
  const timeout = AbortSignal.timeout(250);
  await assert.rejects(
    processLock(lock, withAbortSignal(timeout, c)).then((held) =>
      held.release(),
    ),
    () => timeout.aborted,
    "independent writer must wait for the session lock",
  );
  const before = await history();
  assert.equal(before.length, 2, "settled original plan");
  assert.equal(inputAuthor(before[0])?.person, admin.person);
  const exact = () => current(session) === worker && starts.length === 1;
  const safe = async () => {
    if (!exact()) return false;
    await verifyPrivateTarget(origin);
    const state = await root(inspect);
    return (
      state.main === conversation &&
      state.turn === "idle" &&
      exact() &&
      (await owner(server, c)).person === admin.person
    );
  };
  assert.ok(await safe(), "idle plan");
  async function unchanged() {
    return (
      (await safe()) && isDeepStrictEqual(await history(), before) && exact()
    );
  }
  origin.planGate = {
    current: exact,
    unchanged,
    delivery: (active) => ({
      eligible: async () =>
        active() && (await unchanged()) ? "ready" : "revoked",
      place: async (offer) => {
        if (
          !active() ||
          offer.originSessionId !== session ||
          offer.conversationId !== conversation ||
          offer.notice !== "A delegated attempt completed." ||
          !(await unchanged())
        )
          return;
        return root(async (context) => {
          const ref = await context.get(Delivery, { session });
          if (!exact() || !active()) return;
          return ref.place(
            {
              conversation,
              requestId: offer.requestId,
              owner: admin.person,
              input: String(before[0].id),
              reply: String(before[1].id),
            },
            context,
          );
        });
      },
    }),
  };
  origin.reopen = async () => {
    if (browser) await Promise.all([show(false), show(false)]);
    const after = await history();
    assert.equal(after.length, 4, "exactly one continuation pair");
    assert.deepEqual(after.slice(0, 2), before);
    assert.equal(after[2].model[0].content.at(-1).text, summary);
    assert.equal(after[3].model[0].content[0].text, answer);
    assert.equal(inputAuthor(after[2])?.plugin, planner.name);
    assert.deepEqual(await server.workers(c), pids);
    assert.ok(await safe());
    return { entries: after.map((e) => e.id), workers: pids };
  };
  return origin;
}
