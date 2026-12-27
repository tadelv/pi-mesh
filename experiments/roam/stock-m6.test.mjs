// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import {
  BACKGROUND_CONTEXT as context,
  sessionOf,
  SIGN_IN_STORAGE,
  uuidv7,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
  SessionControl,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
  Browser,
  ids,
  owner,
  person,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";

const origin = (server) => `http://127.0.0.1:${server.port}`;
const arrival = (session) => `/at/w/${session}`;

async function start(t, options = {}) {
  const server = await testServer(
    { plugins: [TEST_MODEL_PROVIDER], ...options },
    context,
  );
  t.after(() => server.close(context));
  return server;
}

async function existingSession(server) {
  const admin = await owner(server, context);
  const by = { kind: "person", person: admin.person };
  const project = await server.host.root(async (ctx) => {
    const things = await ctx.get(Things, {});
    const pi = await things.pi({}, ctx);
    return (
      await makeWorkspace(
        things,
        Project,
        {
          workspace: pi,
          name: "M6 disposable project",
          input: { folder: ids.folder(server.home) },
          by,
        },
        ctx,
      )
    ).workspace;
  }, context);
  const provider = await testModelProvider(
    server,
    {
      workspace: project,
      by: admin,
      script: ["M6 test response from the faux model."],
    },
    context,
  );
  const workspace = await server.host.root(
    async (ctx) =>
      (
        await makeWorkspace(
          await ctx.get(Things, {}),
          SessionWorkspace,
          {
            workspace: project,
            name: "M6 same title",
            input: {
              shared: false,
              model: { provider, model: ids.model("faux-1"), thinking: "off" },
            },
            by,
          },
          ctx,
        )
      ).workspace,
    context,
  );
  return { admin, session: sessionOf(workspace) };
}

async function signIn(browser, server, principal) {
  const issued = await server.host.root(
    async (ctx) =>
      (await ctx.get(SignIns, {})).issue(
        {
          person: principal.person,
          name: principal.name,
          provider: "test",
          subject: principal.person,
          label: "M6 stock compatibility test",
          kind: "browser",
        },
        ctx,
      ),
    context,
  );
  await browser.open(`${origin(server)}/_pi-roam/signed-in`);
  await browser.evaluate(
    `localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)}, ${JSON.stringify(issued.token)})`,
  );
}

async function serverAnswer(server, session) {
  return server.host.root(
    async (ctx) =>
      (await ctx.get(SessionControl, { session })).answer({ entries: 5 }, ctx),
    context,
  );
}

async function eventually(clause, probe) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await probe()) return;
    await delay(50);
  }
  assert.fail(clause);
}

test(
  "stock arrival requires a destination Viewer and targets the destination's exact id",
  { timeout: 40_000 },
  async (t) => {
    const source = await start(t);
    const target = await start(t);
    const local = await existingSession(source);
    const remote = await existingSession(target);
    const outsider = await person(
      target,
      { name: "No destination session grant" },
      context,
    );
    const viewer = await person(
      target,
      { name: "Destination viewer", in: [remote.session], role: "viewer" },
      context,
    );
    const browser = await Browser.start();
    try {
      const href = `${origin(target)}${arrival(remote.session)}`;
      const deny = `document.body.innerText.includes("Not available")`;
      const exactWorkspace = (server, session) =>
        `location.origin === ${JSON.stringify(origin(server))} && location.pathname.startsWith("/w/") && ` +
        `location.pathname.split("/").at(-1) === ${JSON.stringify(session)}`;

      await signIn(browser, source, local.admin);
      await browser.open(`${origin(source)}${arrival(local.session)}`);
      await eventually(
        "positive control: source owner opens a different session with the same title",
        () => browser.evaluate(exactWorkspace(source, local.session)),
      );
      await signIn(browser, target, outsider);
      await browser.open(href);
      await eventually(
        "destination must deny a signed-in viewer without a role at that session",
        () => browser.evaluate(deny),
      );
      assert.equal(
        await browser.evaluate("location.href"),
        href,
        "denial does not redirect to another session or host",
      );
      assert.deepEqual(
        await target.workers(context),
        {},
        "denied arrival does not start a destination worker",
      );

      await signIn(browser, target, viewer);
      await browser.open(href);
      await eventually(
        "same secretless link resolves to the exact destination session with a Viewer grant",
        () => browser.evaluate(exactWorkspace(target, remote.session)),
      );
      assert.equal(
        new URL(href).search + new URL(href).hash,
        "",
        "arrival link contains only the destination session id",
      );
    } finally {
      await browser.close();
    }
  },
);

test(
  "stock SessionControl send starts a worker after its earlier worker retires",
  { timeout: 25_000 },
  async (t) => {
    const server = await start(t, { idleMs: 1_500 });
    const { admin, session } = await existingSession(server);
    assert.deepEqual(
      await server.workers(context),
      {},
      "making a disposable session does not start a worker",
    );
    await serverAnswer(server, session);
    assert.equal(
      (await server.workers(context))[session]?.status,
      "running",
      "positive control: the worker existed before retirement",
    );
    await eventually(
      "the earlier worker retires before the stock send",
      async () => (await server.workers(context))[session] === undefined,
    );
    await server.host.root(
      async (ctx) =>
        (await ctx.get(SessionControl, { session })).send(
          {
            text: "Run the disposable faux-model turn.",
            author: { kind: "person", person: admin.person, name: admin.name },
            requestId: uuidv7(),
          },
          ctx,
        ),
      context,
    );
    assert.equal(
      (await server.workers(context))[session]?.status,
      "running",
      "stock send starts the target's worker",
    );
    await eventually(
      "positive control: the worker records the scripted answer",
      async () =>
        (await serverAnswer(server, session)).answers.some(
          ({ text }) => text === "M6 test response from the faux model.",
        ),
    );
  },
);
