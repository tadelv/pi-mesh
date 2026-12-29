// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { mkdtemp, realpath, writeFile, cp } from "node:fs/promises";
import { resolve } from "node:path";
import {
  BACKGROUND_CONTEXT as c,
  Request,
  RequestInbox,
} from "@earendil-works/pi-roam/v1";
import { owner, testServer } from "@earendil-works/pi-roam/v1/testing";
test("ADR 0092 owner question clears on both clients without a worker or repeated offer", async (t) => {
  const dataDir = await realpath(await mkdtemp(resolve("data-")));
  const dir = await mkdtemp(resolve("check-"));
  await cp("attended-inbox", dir, { recursive: true });
  await writeFile(
    resolve(dir, "target.ts"),
    `export const target:string=${JSON.stringify(dataDir)};`,
  );
  let server = await testServer({ dataDir, plugins: [dir] }, c);
  t.after(() => server.close(c));
  const admin = await owner(server, c);
  const phone = await server.client(admin, c),
    desktop = await server.client(admin, c);
  const page = (client) =>
    client.root(
      async (ctx) =>
        (await ctx.get(RequestInbox, {})).actionablePage({ limit: 10 }, ctx),
      c,
    );
  await delay(1800);
  const { rows } = await page(desktop);
  assert.equal(rows.length, 1, "desktop receives one owner question");
  const request = rows[0].request;
  assert.deepEqual(
    (await page(phone)).rows.map((r) => r.request),
    [request],
  );
  const answer = (client) =>
    client.root(
      async (ctx) =>
        (await ctx.get(Request, { request })).answer(
          { answer: { text: "Visible on phone" } },
          ctx,
        ),
      c,
    );
  await answer(phone);
  assert.deepEqual((await page(desktop)).rows, []);
  await assert.rejects(answer(desktop), { code: "invalid" });
  assert.deepEqual(await server.workers(c), {});
  server = await server.restart(c);
  await delay(1800);
  assert.deepEqual(
    (await page(await server.client(admin, c))).rows,
    [],
    "no fresh question after restart",
  );
  assert.deepEqual(await server.workers(c), {});
});
