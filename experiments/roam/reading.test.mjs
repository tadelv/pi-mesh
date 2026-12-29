// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { env } from "node:process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access, writeFile, stat, appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import {
  BACKGROUND_CONTEXT as c,
  contribute,
  defineFacet,
  idOf,
  sessionOf,
  SIGN_IN_STORAGE,
  ThingsList,
  Workspace,
  until,
  withTicks,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
  makeWorkspace,
  Things,
  WorkerRunnerWraps,
} from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
  AgentConversation,
  AgentKind,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
  Browser,
  DESKTOP,
  PHONE,
  ids,
  owner,
  person,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import { viewer } from "./reading/serve.ts";
import { saveText } from "./reading/capture.mjs";
import { lifetime } from "./reading/lifetime.ts";
import { Feed, History } from "./reading/contract.ts";
import { projectText } from "./reading/project.ts";

test("ADR 0098 only owner words and stopped assistant text survive", () => {
  const text = (value) => ({ type: "text", text: value });
  const entry = {
    kind: INPUT_ENTRY,
    data: {
      author: { kind: "person", person: "owner" },
      chat: { messages: 1 },
      mentions: [{ blocks: 1 }],
    },
    model: [
      {
        role: "user",
        content: [
          text("sender"),
          text("private chat"),
          text("ordinary"),
          { type: "image", data: "secret" },
          text("expansion"),
        ],
      },
    ],
  };
  assert.deepEqual(projectText(entry, "owner"), {
    role: "You",
    text: "ordinary",
  });
  assert.equal(projectText(entry, "stranger"), undefined);
  const answer = (stopReason) => ({
    kind: "pi.assistant",
    model: [
      {
        role: "assistant",
        stopReason,
        content: [{ type: "thinking", thinking: "hidden" }, text("shown")],
      },
    ],
  });
  assert.deepEqual(projectText(answer("stop"), "owner"), {
    role: "Assistant",
    text: "shown",
  });
  for (const reason of ["toolUse", "aborted", "error"])
    assert.equal(projectText(answer(reason), "owner"), undefined);
});
const serverOnly = env.MESH_READING_SERVER_ONLY === "1";
for (const retirement of ["disable", "remove"])
  test(
    `ADR 0099 automatically captured ordinary conversation; ADR 0100 ${retirement} (${serverOnly ? "server only" : "Chromium"})`,
    { timeout: 60000 },
    async (t) => {
      let allowed, firstDigest, stale, override;
      const store = lifetime();
      const attempts = [];
      const gate = defineFacet((host) =>
        contribute(host, "test.reading.gate", (self) => {
          self.contribute(WorkerRunnerWraps, (inner) => ({
            start: async (address, ctx) => {
              const session = address.params.session;
              attempts.push(session);
              if (session !== allowed)
                throw Error("Reader cannot start workers");
              allowed = undefined;
              return inner.start(address, ctx);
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
      let server = await testServer(
        {
          plugins: [TEST_MODEL_PROVIDER, resolve("view")],
          facets: [
            { name: "test.reading-gate", facet: gate },
            ...store.facets,
            {
              name: "test.reader",
              facet: viewer(() => override ?? store.current()),
            },
          ],
          idleMs: 1200,
        },
        c,
      );
      t.after(() => server.close(c));
      const admin = await owner(server, c);
      const by = { kind: "person", person: admin.person };
      const make = (kind, fields) =>
        server.host.root(async (ctx) => {
          const things = await ctx.get(Things, {});
          return (
            await makeWorkspace(
              things,
              kind,
              { workspace: await things.pi({}, ctx), by, ...fields },
              ctx,
            )
          ).workspace;
        }, c);
      const project = await make(Project, {
        name: "Text trial",
        input: { folder: ids.folder(server.home) },
      });
      const first = `First ${randomUUID()}`,
        second = `Second ${randomUUID()}`,
        script = [
          `<img src=x onerror=alert(1)> ${randomUUID()}`,
          `Last answer\n${randomUUID()}`,
          `Not captured ${randomUUID()}`,
        ];
      const provider = await testModelProvider(
        server,
        { by: admin, workspace: project, script },
        c,
      );
      const session = sessionOf(
        await make(SessionWorkspace, {
          workspace: project,
          name: "Private conversation",
          input: {
            shared: false,
            model: { provider, model: ids.model("faux-1"), thinking: "off" },
          },
        }),
      );
      const client = await server.client(admin, c);
      const read = (who, target = session) =>
        who.root(
          async (ctx) =>
            (await ctx.get(History, {})).read({ session: target }, ctx),
          c,
        );
      await assert.rejects(read(client), /unavailable/i);
      assert.deepEqual(attempts, [], "uncaptured view cannot start anything");
      await assert.rejects(
        client.root(
          async (ctx) => (await ctx.get(Feed, {})).select({ main: "1" }, ctx),
          c,
        ),
        /worker|denied|forbidden/i,
        "owner is not a capture worker",
      );
      allowed = session;
      const expected = [first, script[0], second, script[1]];
      await client.root(async (ctx) => {
        const list = await ctx.get(ThingsList, {
          workspace: session,
          kind: AgentKind.name,
          from: "",
        });
        const [row] = (await until(list.list, (l) => l.rows.length > 0, ctx))
          .rows;
        const agent = await ctx.get(AgentKind.contract, {
          workspace: session,
          thing: idOf(AgentKind, row),
        });
        const main = await until(agent.main, Boolean, ctx);
        const path = resolve("tmp", `${retirement}.json`);
        const pins = { project, session, main, person: admin.person };
        store.select({ ...pins, path });
        const ref = await ctx.get(AgentConversation, {
          session,
          conversation: main,
        });
        let page;
        for (const [index, text] of [
          first,
          second,
          `After withdrawal ${randomUUID()}`,
        ].entries()) {
          await withTicks(ref, "send").submit(
            { parts: [text], requestId: randomUUID(), whenBusy: "followUp" },
            ctx,
          );
          for (let i = 0; i < 100; i++) {
            page = await withTicks(ref, "read").entries(
              { order: "descending", limit: 50 },
              ctx,
            );
            if (
              page.items.some(
                (e) => projectText(e, admin.person)?.text === script[index],
              )
            )
              break;
            await delay(50);
          }
          assert.ok(
            page.items.some(
              (e) => projectText(e, admin.person)?.text === script[index],
            ),
            "committed ordinary answer",
          );
          if (index === 2) break;
          for (
            let i = 0;
            i < 60 && store.current()?.digest === firstDigest;
            i++
          )
            await delay(50);
          assert.notEqual(
            store.current()?.digest,
            firstDigest,
            "each ordinary run automatically published one snapshot",
          );
          firstDigest = store.current().digest;
          assert.equal(
            (await read(client)).rows.at(-1).text,
            script[index],
            "latest committed answer published",
          );
          if (index === 1) {
            store.stopWriter();
            const other = { ...pins, main: "999" };
            stale = {
              ...other,
              path: path + ".stale",
              digest: await saveText(path + ".stale", other, page),
            };
          }
        }
      }, c);
      assert.deepEqual(
        attempts,
        [session],
        "positive control: one ordinary worker admission",
      );
      for (
        let i = 0;
        i < 80 && Object.keys(await server.workers(c)).length;
        i++
      )
        await delay(100);
      assert.deepEqual(await server.workers(c), {}, "real idle eviction");
      assert.equal(
        store.current().digest,
        firstDigest,
        "a third committed answer after withdrawal must not update the snapshot",
      );
      for (const viewport of [DESKTOP, PHONE]) {
        if (viewport === PHONE) server = await server.restart(c);
        const current = await server.client(admin, c);
        await assert.rejects(
          read(current, randomUUID()),
          /unavailable/i,
          "wrong session link cannot read the pinned snapshot",
        );
        const page = await read(current);
        assert.deepEqual(
          page.rows.filter((r) => r.role !== "Omitted").map((r) => r.text),
          expected,
          "exact ordinary text in entry order",
        );
        const stranger = await server.client(
          await person(server, { name: "Other reader" }, c),
          c,
        );
        await assert.rejects(read(stranger), /denied|forbidden|owner|access/i);
        if (!serverOnly)
          await display(server, admin, viewport, expected, session);
        assert.deepEqual(
          attempts,
          [session],
          "no attempted start from viewing or refreshing",
        );
        assert.deepEqual(await server.workers(c), {});
      }
      const again = await server.client(admin, c);
      override = stale;
      await assert.rejects(
        read(again),
        /unavailable/i,
        "saved main must still be the current main",
      );
      override = undefined;
      const pin = store.current();
      assert.equal((await stat(pin.path)).mode & 0o777, 0o600);
      if (retirement === "disable") {
        await appendFile(pin.path, " ");
        await assert.rejects(
          read(again),
          /unavailable/i,
          "altered snapshot refused",
        );
      }
      assert.deepEqual(attempts, [session]);
      await writeFile(pin.path + ".new", "unfinished", {
        flag: "wx",
        mode: 0o600,
      });
      if (retirement === "remove") {
        await again.root(
          async (ctx) =>
            withTicks(
              await ctx.get(Workspace, { workspace: project }),
              "move",
            ).removeWorkspace({ workspace: session }, ctx),
          c,
        );
        for (let i = 0; i < 100 && store.current(); i++) await delay(50);
      } else store.disable();
      assert.equal(
        store.current(),
        undefined,
        "retirement revokes even the in-memory pin",
      );
      for (const path of [pin.path, pin.path + ".new"])
        await assert.rejects(
          access(path),
          { code: "ENOENT" },
          "retirement removes committed and pending text",
        );
      await assert.rejects(read(again), /unavailable/i);
      store.disable();
      assert.throws(() => store.select(pin), /spent/);
      if (retirement === "remove") return;
      // Positive control on the restarted server: a worker-dependent read
      // must reach the guard even though no process can survive it.
      await assert.rejects(
        again.root(
          async (ctx) => {
            const ref = await ctx.get(AgentConversation, {
              session,
              conversation: pin.main,
            });
            await withTicks(ref, "read").entries({ limit: 1 }, ctx);
          },
          withAbortSignal(AbortSignal.timeout(2000), c),
        ),
      );
      assert.ok(
        attempts.length > 1 && attempts.at(-1) === session,
        "post-restart guard records blocked read attempts",
      );
      assert.deepEqual(await server.workers(c), {});
    },
  );
async function display(server, admin, viewport, expected, session) {
  const issued = await server.host.root(
    async (ctx) =>
      (await ctx.get(SignIns, {})).issue(
        {
          person: admin.person,
          name: admin.name,
          subject: admin.person,
          provider: "test",
          label: "Disposable snapshot",
          kind: "browser",
        },
        ctx,
      ),
    c,
  );
  const page = await Browser.start();
  const base = `http://127.0.0.1:${server.port}`;
  try {
    await page.size(viewport);
    await page.open(`${base}/_pi-roam/signed-in`);
    await page.evaluate(
      `localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)},${JSON.stringify(issued.token)})`,
    );
    for (let i = 0; i < 2; i++) {
      await page.open(
        `${base}/?app=mesh.reading.saved&savedSession=${session}`,
      );
      await page.wait(`document.querySelectorAll('[data-saved]').length===4`);
      assert.deepEqual(
        await page.evaluate(
          `Array.from(document.querySelectorAll('[data-saved]'),n=>n.textContent)`,
        ),
        expected,
      );
      assert.equal(
        await page.evaluate(
          `document.querySelectorAll('[data-saved] img,main textarea,main [contenteditable=true]').length`,
        ),
        0,
        "no HTML execution or composer",
      );
    }
  } finally {
    await page.close();
  }
}
