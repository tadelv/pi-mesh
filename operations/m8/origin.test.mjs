// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { env } from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import assert from "node:assert/strict";
import {
  BACKGROUND_CONTEXT as c,
  Request,
  RequestInbox,
  sessionOf,
  withTicks,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Things, makeWorkspace } from "@earendil-works/pi-roam/v1/server";
import {
  AgentConversation,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
  testServer,
  owner,
  callAnswer,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  ids,
} from "@earendil-works/pi-roam/v1/testing";
const { pack } = await import(join(env.REPO, "operations/m8/pack.mjs"));
const online = env.M8_HARDWARE === "1";
const context = () => withAbortSignal(AbortSignal.timeout(15000), c);
test(
  "original private main alone can request one owner-authorized Artemis check",
  { timeout: 60000 },
  async (t) => {
    const dataDir = resolve("stock"),
      out = resolve("plugin");
    let server = await testServer(
      { dataDir, plugins: [TEST_MODEL_PROVIDER] },
      c,
    );
    const admin = await owner(server, c);
    const make = (kind, fields) =>
      server.host.root(async (ctx) => {
        const things = await ctx.get(Things, {});
        return (
          await makeWorkspace(
            things,
            kind,
            {
              workspace: await things.pi({}, ctx),
              by: { kind: "person", person: admin.person },
              ...fields,
            },
            ctx,
          )
        ).workspace;
      }, context());
    const project = await make(Project, {
      name: "Private test",
      input: { folder: ids.folder(server.home) },
    });
    await server.stop(c);
    await pack(out, { project, owner: admin.person, dir: dataDir });
    server = await testServer(
      { dataDir, plugins: [TEST_MODEL_PROVIDER, out] },
      c,
    );
    t.after(() => server.close(c));
    assert.deepEqual(server.errors, []);
    const client = await server.client(admin, c);
    const questions = () =>
      client.root(
        async (ctx) =>
          (await ctx.get(RequestInbox, {})).actionablePage({ limit: 5 }, ctx),
        context(),
      );
    const provider = await testModelProvider(
      server,
      {
        workspace: project,
        by: admin,
        script: [
          callAnswer("artemis_codec_check", {}),
          "The check returned.",
          callAnswer("artemis_codec_check", {}),
          "Second response.",
        ],
      },
      c,
    );
    for (const shared of [true, false]) {
      const session = sessionOf(
        await make(SessionWorkspace, {
          workspace: project,
          name: "Check",
          input: {
            shared,
            model: { provider, model: ids.model("faux-1"), thinking: "off" },
          },
        }),
      );
      const work = async (fn) =>
        client.root(
          async (ctx) =>
            fn(
              await ctx.get(AgentConversation, { session, conversation: "1" }),
              ctx,
            ),
          context(),
        );
      const say = () =>
        work((ref, ctx) =>
          withTicks(ref, "send").submit(
            {
              parts: ["Run the pinned codec check."],
              requestId: randomUUID(),
              whenBusy: "followUp",
            },
            ctx,
          ),
        );
      const results = async () => {
        const page = await work((ref, ctx) =>
          withTicks(ref, "read").entries(
            { order: "ascending", limit: 50 },
            ctx,
          ),
        );
        return page.items
          .flatMap((e) => e.model ?? [])
          .filter((m) => m.role === "toolResult")
          .map((m) => m.content[0]?.text);
      };
      async function wait(fn) {
        for (let i = 0; i < 220; i++) {
          const value = await fn();
          if (value) return value;
          await delay(80);
        }
        throw Error("Missing check evidence");
      }
      await say();
      if (!shared) {
        for (const choice of online
          ? ["Start once", "Steer once", "Run tests once"]
          : ["Do not authorize"]) {
          const { request } = await wait(async () => {
            const row = (await questions()).rows[0];
            if (!row)
              assert.deepEqual(
                await results(),
                [],
                "no tool result before the next owner question",
              );
            return row;
          });
          await client.root(
            async (ctx) =>
              (await ctx.get(Request, { request })).answer(
                { answer: { text: choice } },
                ctx,
              ),
            context(),
          );
        }
      }
      const answer = await wait(async () => (await results())[0]);
      assert.match(
        answer,
        shared
          ? /Not authorized/
          : online
            ? /Verified Artemis codec 5425334: 27 passed, 0 skipped. Job exited/
            : /Owner declined/,
      );
      assert.equal((await questions()).rows.length, 0);
      if (!shared) {
        await say();
        const second = await wait(async () => (await results())[1]);
        assert.match(second, /already attempted/);
        assert.equal((await questions()).rows.length, 0);
      }
    }
  },
);
