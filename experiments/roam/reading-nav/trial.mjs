// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, copyFile, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  BACKGROUND_CONTEXT as c,
  constant,
  defineFacet,
  idOf,
  ThingsList,
  until,
  withTicks,
  SIGN_IN_STORAGE,
} from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
  AgentConversation,
  AgentKind,
} from "@earendil-works/pi-roam/v1/sessions";
import { Browser, DESKTOP, PHONE } from "@earendil-works/pi-roam/v1/testing";
import { lifetime } from "../reading/lifetime.ts";
import { viewer } from "../reading/serve.ts";
import { Binding } from "./contract.ts";
import { links } from "./links.ts";

async function library() {
  const dir = resolve("library");
  await mkdir(dir);
  for (const name of ["plugin.json", "package.json"])
    await writeFile(
      join(dir, name),
      (await readFile(join("view", name), "utf8")).replace(
        "mesh.reading",
        "mesh.library",
      ),
    );
  await copyFile("reading-nav/contract.ts", join(dir, "contract.ts"));
  await copyFile("mesh-plugin/plugin.ts", join(dir, "mesh-plugin.ts"));
  await writeFile(
    join(dir, "mesh-contract.ts"),
    (await readFile("mesh-plugin/contract.ts", "utf8")).replace(
      "./plugin.ts",
      "./mesh-plugin.ts",
    ),
  );
  for (const name of ["links.ts", "web.tsx"])
    await writeFile(
      join(dir, name),
      (await readFile(join("reading-nav", name), "utf8")).replace(
        "../mesh-plugin/contract.ts",
        "./mesh-contract.ts",
      ),
    );
  return dir;
}
const origin = (side) => `http://127.0.0.1:${side.port}`;
async function login(page, side) {
  const { admin, roam } = side;
  const issued = await roam.host.root(
    async (ctx) =>
      (await ctx.get(SignIns, {})).issue(
        {
          person: admin.person,
          name: admin.name,
          subject: admin.person,
          provider: "test",
          label: "Disposable Mesh reading",
          kind: "browser",
        },
        ctx,
      ),
    c,
  );
  await page.open(`${origin(side)}/_pi-roam/signed-in`);
  await page.evaluate(
    `localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)},${JSON.stringify(issued.token)})`,
  );
}
export async function proveNavigation({
  a,
  b,
  base,
  fixture,
  setConfig,
  MeshPanel,
  untilClause,
}) {
  const store = lifetime();
  let route;
  const source = await fixture({
    plugins: [await library()],
    facets: [
      {
        name: "test.directory",
        facet: defineFacet((host) =>
          host.serve(Binding, () => ({ route: constant(route) }), {
            admit: admitOwner,
          }),
        ),
      },
    ],
  });
  const target = await fixture({
    plugins: [resolve("view")],
    facets: [
      ...store.facets,
      { name: "test.reader", facet: viewer(store.current) },
    ],
  });
  const { session, project } = target;
  route = {
    source: source.session,
    session,
    peer: b.peer.id,
    origin: origin(target),
  };
  const participate = async (side, enabled) => {
    const client = await side.roam.client(side.admin, c);
    return client.root(
      async (ctx) =>
        (await ctx.get(MeshPanel, { session: side.session })).participate(
          { enabled },
          ctx,
        ),
      c,
    );
  };
  await setConfig(a, { peer: b.peer, port: target.port }, source);
  await setConfig(b, { peer: a.peer, port: source.port }, target);
  assert.equal(await participate(source, true), true);
  assert.equal(await participate(target, true), true);
  const marker = `Saved ${randomUUID()}`;
  const client = await target.roam.client(target.admin, c);
  await client.root(async (ctx) => {
    const list = await ctx.get(ThingsList, {
      workspace: session,
      kind: AgentKind.name,
      from: "",
    });
    const [row] = (await until(list.list, (l) => l.rows.length > 0, ctx)).rows;
    const agent = await ctx.get(AgentKind.contract, {
      workspace: session,
      thing: idOf(AgentKind, row),
    });
    const main = await until(agent.main, Boolean, ctx);
    store.select({
      session,
      project,
      main,
      person: target.admin.person,
      path: join(base, "saved.json"),
    });
    const ref = await ctx.get(AgentConversation, {
      session,
      conversation: main,
    });
    await withTicks(ref, "send").submit(
      { parts: [marker], requestId: randomUUID(), whenBusy: "followUp" },
      ctx,
    );
    await untilClause("ordinary conversation saved by owning worker", () =>
      store.current(),
    );
  }, c);
  await untilClause(
    "worker evicted before navigation",
    async () => !Object.keys(await target.roam.workers(c)).length,
  );
  const row = {
    session,
    title: "Same title",
    href: `${route.origin}/at/w/${session}`,
  };
  const host = { peer: route.peer, available: true, sessions: [row] };
  const expected = links(route, [host]);
  assert.ok(expected);
  for (const invalid of [
    [host, host],
    [{ ...host, available: false }],
    [{ ...host, sessions: [row, row] }],
    [{ ...host, sessions: [{ ...row, href: row.href + "?bad" }] }],
    [{ ...host, sessions: [{ ...row, session: randomUUID() }] }],
  ])
    assert.equal(
      links(route, invalid),
      undefined,
      "reject ambiguous or unpinned routes",
    );
  for (const size of [DESKTOP, PHONE]) {
    const page = await Browser.start();
    try {
      await page.size(size);
      await login(page, source);
      if (size === PHONE) await login(page, target);
      const show = async () => {
        await page.open(`${origin(source)}/?app=mesh.library.sessions`);
        await page.click("[data-list-saved]");
      };
      await show();
      await untilClause(
        "exact passive and interactive links from authorized roster",
        () =>
          page.evaluate(
            `document.querySelector('[data-passive]')?.href===${JSON.stringify(expected.saved)}&&document.querySelector('[data-interactive]')?.href===${JSON.stringify(expected.live)}`,
          ),
      );
      assert.equal(
        await page.evaluate(`document.body?.innerText.includes('${marker}')`),
        false,
      );
      await page.click("[data-passive]");
      if (size === DESKTOP) {
        await untilClause(
          "source login does not authenticate the destination",
          () =>
            page.evaluate(
              `location.origin===${JSON.stringify(route.origin)}&&document.body?.innerText.includes('Signed out')&&!document.querySelector('[data-saved]')`,
            ),
        );
        await login(page, target);
        await show();
        await page.click("[data-passive]");
      }
      await untilClause("owning host displays exact saved exchange", () =>
        page.evaluate(
          `location.origin===${JSON.stringify(route.origin)}&&document.querySelector('[data-saved="You"]')?.textContent==='${marker}'&&document.querySelector('[data-saved="Assistant"]')?.textContent==='Faux proof answer 1'`,
        ),
      );
      await page.open(expected.saved.replace(session, randomUUID()));
      await untilClause(
        "wrong destination refused without Coding fallback",
        () =>
          page.evaluate(
            `document.body?.innerText.includes('Saved conversation unavailable')&&!document.querySelector('[data-saved],[data-coding-session]')`,
          ),
      );
      if (size === PHONE) {
        await participate(target, false);
        await show();
        await untilClause("withdrawal removes both links", () =>
          page.evaluate(
            `!!document.querySelector('[data-no-route]')&&!document.querySelector('[data-passive],[data-interactive]')`,
          ),
        );
      }
    } finally {
      await page.close();
    }
  }
  assert.deepEqual(source.starts, [], "listing did not request a worker");
  assert.deepEqual(
    target.starts,
    [session],
    "reading did not request a worker",
  );
  assert.deepEqual(await target.roam.workers(c), {});
  store.disable();
}
