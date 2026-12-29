// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal,AbortController */
import { env } from "node:process";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  mkdtemp,
  realpath,
  mkdir,
  readFile,
  writeFile,
  access,
} from "node:fs/promises";
import { resolve, join } from "node:path";
import { createServer } from "node:net";
import test from "node:test";
import { testServer, owner, person } from "@earendil-works/pi-roam/v1/testing";
import {
  BACKGROUND_CONTEXT as c,
  Request,
  RequestInbox,
  defineFacet,
  contribute,
} from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { channel } from "./attended/channel.ts";
import { destinationGate } from "./attended/controller.mjs";
import { stage } from "./attended/stage.mjs";
const browser = env.PI_ROAM_BROWSER_TESTS === "1";
async function setup(t, role, split = false) {
  const dataDir = await realpath(await mkdtemp(resolve("trial-"))),
    priv = join(dataDir, split ? "m8-split" : "m8-once"),
    dir = dataDir + "-plugin";
  await mkdir(priv, { mode: 0o700 });
  await mkdir(join(priv, "workspace"));
  await stage(dir, dataDir, role, split);
  const source = join(dir, "server.ts");
  const src = await readFile(source, "utf8");
  await writeFile(
    source,
    split
      ? src.replaceAll("240000", "4000")
      : src.replace("performance.now() + 240000", "performance.now() + 100"),
  );
  if (browser && split) {
    const code = await readFile(source, "utf8");
    await writeFile(
      source,
      code
        .replace(
          "requireTrial(address.params.session !== session);",
          `if(address.params.session===session)writeFileSync(${JSON.stringify(join(priv, "start-log"))}, 'denied\\n',{flag:'a'});requireTrial(address.params.session !== session);`,
        )
        .replace(
          "requireTrial(permit && !stopped && claim);",
          `writeFileSync(${JSON.stringify(join(priv, "start-log"))}, 'start\\n',{flag:'a'});requireTrial(permit && !stopped && claim);`,
        ),
    );
  }
  const cfg = {
    id: randomUUID(),
    peer: randomUUID(),
    run: randomUUID(),
    role,
    server: randomBytes(32).toString("hex"),
    client: randomBytes(32).toString("hex"),
  };
  await writeFile(join(priv, "config.json"), JSON.stringify(cfg));
  const conn = Promise.withResolvers();
  let connections = 0;
  const sock = createServer((s) => {
    if (++connections > 1) s.destroy();
    else conn.resolve(s);
  });
  sock.listen(join(priv, "trial.sock"));
  t.after(() => sock.close());
  const history = split
    ? (await import(join(dir, "history.ts"))).History
    : undefined;
  let runner;
  const facet = defineFacet((host) =>
    contribute(host, "test.trial-check.runner", (self) => {
      const rt = self.registry(ServerRuntime);
      runner = () => rt.value.runner(c);
    }),
  );
  let server = await testServer(
    {
      dataDir,
      ...(browser ? { idleMs: 1200 } : {}),
      plugins: [dir],
      facets: [{ name: "test.trial-check", facet }],
    },
    c,
  );
  t.after(() => server.close(c));
  const client = await server.client(await owner(server, c), c);
  const link = channel(await conn.promise, AbortSignal.timeout(20000));
  t.after(() => link.close());
  link.send(cfg.server, cfg.run);
  await link.expect(3000, cfg.client, cfg.run);
  const questions = () =>
    client.root(
      async (ctx) =>
        (await ctx.get(RequestInbox, {})).actionablePage({ limit: 10 }, ctx),
      c,
    );
  const choose = async (text) => {
    let rows;
    for (let i = 0; i < 50; i++) {
      rows = (await questions()).rows;
      if (rows.length) break;
      await delay(60);
    }
    assert.equal(rows.length, 1, "expected one private question");
    const request = rows[0].request;
    await client.root(
      async (ctx) =>
        (await ctx.get(Request, { request })).answer({ answer: { text } }, ctx),
      c,
    );
    return request;
  };
  const marked = async (name) => {
    for (let i = 0; i < 60; i++) {
      try {
        await access(join(priv, name));
        return;
      } catch {
        await delay(80);
      }
    }
    assert.fail("expected " + name);
  };
  async function restart() {
    server = await server.restart(c);
    await delay(1600);
    assert.equal(connections, 1, "no reconnect or replay after restart");
    assert.deepEqual(await server.workers(c), {});
  }

  async function reopen(mode) {
    const dir = join(priv, "read");
    await mkdir(dir, { mode: 0o700 });
    const cold = {
      ...cfg,
      server: randomBytes(32).toString("hex"),
      client: randomBytes(32).toString("hex"),
    };
    await writeFile(join(dir, "config.json"), JSON.stringify(cold));
    if (mode === "changed") {
      const path = join(priv, "pins.json");
      const pins = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify({ ...pins, main: randomUUID() }));
    }
    const accept = Promise.withResolvers();
    let connected = false;
    const socket = createServer((s) => {
      connected = true;
      if (mode === "stopped") s.destroy();
      else accept.resolve(s);
    });
    socket.listen(join(dir, "trial.sock"));
    t.after(() => socket.close());
    server = await server.restart(c);
    if (mode === "stopped") {
      await marked("read/reserved");
      await delay(200);
      assert.equal(
        connected,
        false,
        "stopped origin must not connect to a cold reader",
      );
      assert.deepEqual(await server.workers(c), {});
      return;
    }
    const next = channel(await accept.promise, AbortSignal.timeout(12000));
    t.after(() => next.close());
    next.send(cold.server, cold.run);
    await next.expect(2000, cold.client, cold.run);
    return next;
  }
  return {
    link,
    choose,
    marked,
    server,
    questions,
    restart,
    runner,
    reopen,
    priv,
    current: () => server,
    history,
  };
}
for (const mode of [
  "accept",
  "deny",
  "mismatch",
  "lost dispatch",
  "lost acknowledgement",
  "stopped",
  "early",
])
  test("ADR 0093 Phobos " + mode, { timeout: 26000 }, async (t) => {
    const { server, link, choose, marked, restart, runner } = await setup(
      t,
      "origin",
    );
    const [, attempt, session] = await link.receive(3, 5000);
    const remote = randomUUID();
    link.send(attempt, remote);
    const request = await choose(
      mode === "deny" ? "Decline" : "Start one Artemis test",
    );
    assert.deepEqual(await server.workers(c), {});
    if (mode === "deny") {
      await marked("unconfirmed");
      await assert.rejects(link.receive(3, 1000));
      return;
    }
    await link.expect(3000, "dispatch", attempt, request);
    if (mode === "lost dispatch") {
      link.close();
      await marked("unconfirmed");
      await restart();
      return;
    }
    link.send(remote, "8");
    await link.expect(3000, "bound", attempt);
    if (mode === "early") {
      link.send("sample", attempt);
      await marked("unconfirmed");
      assert.deepEqual(await server.workers(c), {});
      return;
    }
    if (mode === "stopped") await (await runner()).stop(session);
    await delay(160);
    link.send("sample", attempt);
    if (mode === "stopped") {
      await marked("unconfirmed");
      assert.deepEqual(await server.workers(c), {});
      await assert.rejects(link.receive(3, 500));
      return;
    }
    const decision = randomUUID();
    for (let i = 1; i <= 3; i++) {
      await link.expect(3500, "read", attempt, String(i));
      link.send(
        attempt,
        mode === "mismatch" && i === 3 ? randomUUID() : decision,
      );
    }
    if (mode === "mismatch") {
      await marked("unconfirmed");
      assert.deepEqual(await server.workers(c), {});
      return;
    }
    await link.expect(10000, "accepted", attempt);
    if (mode === "lost acknowledgement") {
      link.close();
      await marked("unconfirmed");
      await restart();
      return;
    }
    link.send("done", attempt);
    await marked("done");
    assert.deepEqual(Object.keys(await server.workers(c)), [session]);
  });
for (const ok of [true, false])
  test("ADR 0093 Artemis release " + ok, { timeout: 16000 }, async (t) => {
    const { server, link, choose, marked, questions } = await setup(
      t,
      "destination",
    );
    const attempt = randomUUID(),
      decision = randomUUID();
    link.send(randomUUID(), attempt, randomUUID());
    await link.expect(3000, "ready", attempt);
    assert.deepEqual((await questions()).rows, []);
    link.send(attempt, "8", decision);
    const request = await choose(ok ? "Share status with Phobos" : "Decline");
    if (ok) {
      await link.expect(3000, "release", attempt, "8", decision, request);
      link.send("finished", attempt);
      await marked("done");
    } else {
      await marked("unconfirmed");
      await assert.rejects(link.receive(5, 1000));
    }
    assert.deepEqual(await server.workers(c), {});
  });

test("ADR 0093 no grant until exact approval; revoke even during a read", async () => {
  const peer = randomUUID(),
    tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() },
    session = randomUUID(),
    decision = randomUUID();
  const receipt = { ...tuple, session_id: session, submission_id: "8" };
  const signal = new AbortController(),
    offer = Promise.withResolvers(),
    choice = Promise.withResolvers(),
    allowed = Promise.withResolvers();
  const link = {
    signal: signal.signal,
    live: () => !signal.signal.aborted,
    send: (...v) => {
      if (v[2] === decision) offer.resolve();
    },
    expect: async () => {},
    receive: () => choice.promise,
  };
  let sent = 0,
    reads = 0;
  const dest = {
    host: { session, starts: [session] },
    place: async () => {
      sent++;
      return receipt;
    },
    observed: async () => true,
    read: async () => ({
      revision: 1,
      sessionId: session,
      outcome: { kind: "input-required", requestId: decision },
    }),
    allowRead: () => allowed.resolve(),
    readOutcome: async () => {
      reads++;
      return {
        projection: {
          ...receipt,
          revision: 1,
          outcome: { kind: "input-required", request_id: decision },
        },
        authorizeRelease: () => true,
      };
    },
  };
  const { adapters, supervise } = destinationGate(
    link,
    dest,
    peer,
    tuple,
    async () => {},
  );
  const running = supervise(() => ({
    modelSettled: true,
    plugin: "mesh.fence-fixture",
    inputs: "1",
    answers: "2",
    queued: "0",
    outcome: "input-required",
    submissionId: "8",
  }));
  const place = () => adapters.place(peer, tuple, () => {});
  await place();
  await assert.rejects(place());
  assert.equal(sent, 1);
  await offer.promise;
  const read = () => adapters.readOutcome(peer, receipt, () => {});
  await assert.rejects(read());
  assert.equal(reads, 0);
  choice.resolve(["release", tuple.attempt_id, "8", decision, randomUUID()]);
  await allowed.promise;
  const result = await read();
  assert.equal(result.authorizeRelease(), true);
  signal.abort();
  assert.equal(result.authorizeRelease(), false);
  await assert.rejects(read());
  assert.equal(reads, 1);
  await assert.rejects(running, { name: "AbortError" });
});
for (const mode of ["accept", "changed", "stopped"])
  test(
    "ADR 0094 bound restart " + mode,
    { timeout: browser ? 60000 : 22000 },
    async (t) => {
      const {
        link,
        choose,
        marked,
        reopen,
        runner,
        priv,
        current,
        history,
        restart,
      } = await setup(t, "origin", true);
      const [delegation, attempt, session] = await link.receive(3);
      const remote = randomUUID();
      link.send(attempt, remote);
      const request = await choose("Start one Artemis test");
      await link.expect(3000, "dispatch", attempt, request);
      link.send(remote, "8");
      await link.expect(3000, "bound", attempt);
      link.send("park", attempt);
      await marked("done");
      link.close();
      if (mode === "stopped") await (await runner()).stop(session);
      const next = await reopen(mode);
      if (mode === "stopped") return;
      if (mode === "changed") {
        await marked("read/unconfirmed");
        await assert.rejects(next.receive(7, 500));
        return;
      }
      const frame = await next.receive(7);
      assert.deepEqual(
        frame.slice(0, 6),
        ["readOnly", delegation, attempt, session, remote, "8"],
        "only the original bound tuple can be read",
      );
      const ownerClient = await current().client(await owner(current(), c), c);
      const read = (client) =>
        client.root(
          async (ctx) => (await ctx.get(history, {})).read({}, ctx),
          c,
        );
      assert.deepEqual(
        await read(ownerClient),
        { session, attempt, state: "bound" },
        "no decision before acceptance",
      );
      await delay(4200);
      next.send("sample", attempt);
      const decision = randomUUID();
      for (let i = 1; i <= 3; i++) {
        await next.expect(3000, "read", attempt, String(i));
        next.send(attempt, decision);
      }
      await next.expect(7000, "accepted", attempt);
      next.send("done", attempt);
      await marked("read/done");
      const accepted = { session, attempt, state: "accepted", decision };
      assert.deepEqual(await read(ownerClient), accepted);
      const stranger = await current().client(
        await person(current(), { name: "Not the owner" }, c),
        c,
      );
      await assert.rejects(
        read(stranger),
        /denied|forbidden|owner|access/i,
        "only owner may read",
      );
      if (browser) {
        for (
          let i = 0;
          i < 80 && Object.keys(await current().workers(c)).length;
          i++
        )
          await delay(100);
        assert.deepEqual(await current().workers(c), {}, "idle eviction");
        await checkViewer(current(), session, priv, decision);
      }
      await restart();
      const again = await current().client(await owner(current(), c), c);
      assert.deepEqual(
        await read(again),
        accepted,
        "spent endpoint still allows passive history",
      );
      if (browser) await checkViewer(current(), session, priv, decision, true);
      const path = join(priv, "pins.json");
      const pins = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify({ ...pins, main: randomUUID() }));
      await assert.rejects(
        read(again),
        /Trial condition not met|internal/i,
        "main change closes the view",
      );
    },
  );
async function checkViewer(server, session, priv, decision, cold = false) {
  const { Browser, DESKTOP, PHONE } =
    await import("@earendil-works/pi-roam/v1/testing");
  const { SIGN_IN_STORAGE } = await import("@earendil-works/pi-roam/v1");
  const { SignIns } = await import("@earendil-works/pi-roam/v1/server/sign-in");
  const admin = await owner(server, c);
  const issued = await server.host.root(
    async (ctx) =>
      (await ctx.get(SignIns, {})).issue(
        {
          person: admin.person,
          name: admin.name,
          subject: admin.person,
          provider: "test",
          label: "Disposable read check",
          kind: "browser",
        },
        ctx,
      ),
    c,
  );
  const starts = () => readFile(join(priv, "start-log"), "utf8");
  const page = await Browser.start();
  const base = `http://127.0.0.1:${server.port}`;
  try {
    await page.size(DESKTOP);
    await page.open(`${base}/_pi-roam/signed-in`);
    await page.evaluate(
      `localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)},${JSON.stringify(issued.token)})`,
    );
    const initial = await starts();
    if (!cold) assert.equal(initial, "start\n", "one authorized notice start");
    await page.open(`${base}/at/w/${session}?app=pi.coding.app`);
    await page.wait(
      `!!document.querySelector('[data-coding-session="${session}"]')`,
    );
    for (let i = 0; i < 50 && (await starts()) === initial; i++)
      await delay(100);
    assert.notEqual(
      await starts(),
      initial,
      cold
        ? "after a second restart, stock Coding still meets the spent guard"
        : "stock Coding requests a worker on late reopen",
    );
    assert.deepEqual(
      await server.workers(c),
      {},
      "consumed execution grant stays spent",
    );
    assert.equal(
      await page.evaluate(
        `document.body.innerText.includes('Artemis reported a missing test value.')`,
      ),
      false,
    );
    await delay(500);
    const before = await starts();
    for (const viewport of [DESKTOP, PHONE]) {
      await page.size(viewport);
      await page.open(`${base}/?app=mesh.restart.history`);
      for (let i = 0; i < 50; i++) {
        if (
          await page.evaluate(`!!document.querySelector('[data-mesh-history]')`)
        )
          break;
        await delay(100);
      }
      const body = await page.evaluate(
        `document.querySelector('[data-mesh-history]')?.innerText??''`,
      );
      assert.ok(
        body.includes(decision),
        "read-only history shows the accepted decision after worker exit",
      );
      assert.ok(
        body.includes("Artemis reported a missing test value."),
        "verified answer is readable",
      );
      assert.ok(body.includes(session), "exact original session");
      assert.ok(
        body.includes("A delegated attempt needs input."),
        "original fixed notice",
      );
      assert.equal(
        await page.evaluate(
          `document.querySelector('[data-mesh-history]').scrollWidth<=window.innerWidth`,
        ),
        true,
        "receipt fits viewport",
      );
      await page.click("[data-refresh-history]");
      await page.wait(
        `document.querySelector('[data-mesh-history]')?.innerText.includes('${decision}')`,
      );
    }
    assert.equal(
      await starts(),
      before,
      "reading must not even request worker admission",
    );
    assert.deepEqual(await server.workers(c), {});
  } finally {
    await page.close();
  }
}
