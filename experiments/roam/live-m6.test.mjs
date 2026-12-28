// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import {
  BACKGROUND_CONTEXT as c,
  contribute,
  defineFacet,
  sessionOf,
  until,
  ThingsList,
  idOf,
  withTicks,
  SIGN_IN_STORAGE,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
  makeWorkspace,
  Things,
  ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
  AgentConversation,
  AgentKind,
  SessionControl,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
  Browser,
  DESKTOP,
  ids,
  owner,
  person,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { manualTerminal } from "./manual-terminal.mjs";

async function untilClause(name, probe) {
  for (let i = 0; i < 160; i++) {
    const found = await probe();
    if (found) return found;
    await delay(50);
  }
  assert.fail(name);
}

async function machine(agent, key, label, base, closers, terminal = false) {
  const dir = join(base, label);
  await mkdir(dir);
  const socket = join(dir, "intercom/broker.sock");
  const proc = spawn(
    process.execPath,
    ["--import", process.env.M6_TSX_LOADER, process.env.M6_BROKER_ENTRY],
    {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        TMPDIR: dir,
        PI_CODING_AGENT_DIR: dir,
      },
      stdio: "ignore",
    },
  );
  const exited = once(proc, "exit");
  closers.push(async () => {
    proc.kill();
    await exited;
  });
  await untilClause(`${label}: stock broker is healthy`, () =>
    agent.probeIntercomBroker(socket, 100),
  );
  const identity = { peerId: randomUUID(), name: label };
  const registry = new agent.PeerRegistry();
  const allowed = new Set();
  const a2a = agent.createAgentServer({
    host: "127.0.0.1",
    port: 0,
    swarmKey: key,
    identity,
    registry,
    runsTmp: dir,
    sessionsRoot: dir,
    controlCredentials: [],
    intercom: {
      ...(terminal
        ? { available: true, socketPath: socket }
        : { secondarySocketPath: socket }),
      timeoutMs: 2000,
      receiptWaitMs: 1,
    },
    spawnPolicy: {
      enabled: true,
      source: "cli",
      allows: (peerId) => allowed.has(peerId),
    },
  });
  const { port } = await a2a.start();
  closers.push(() => a2a.stop());
  const peer = {
    id: identity.peerId,
    name: label,
    host: "127.0.0.1",
    port,
    serviceType: "mesh",
    txt: { caps: "intercom.list,intercom.send" },
    lastSeen: Date.now(),
  };
  await writeFile(join(dir, "key"), key.toString("base64"), { mode: 0o600 });
  await writeFile(join(dir, "identity"), JSON.stringify(identity), {
    mode: 0o600,
  });
  return {
    dir,
    socket,
    registry,
    allowed,
    peer,
    stop: () => a2a.stop(),
    identity,
  };
}

async function fixture(closers) {
  let runner;
  const probe = defineFacet((host) =>
    contribute(host, "m6.probe.runner", (self) => {
      const runtime = self.registry(ServerRuntime);
      runner = () => runtime.value.runner(c);
    }),
  );
  const roam = await testServer(
    {
      plugins: [TEST_MODEL_PROVIDER, process.env.M6_PLUGIN_ROOT],
      idleMs: 1800,
      facets: [{ name: "m6.probe", facet: probe }],
    },
    c,
  );
  closers.push(() => roam.close(c));
  assert.deepEqual(
    roam.errors,
    [],
    "stock loads the real mesh plugin without errors",
  );
  const admin = await owner(roam, c);
  const by = { kind: "person", person: admin.person };
  const project = await roam.host.root(async (ctx) => {
    const things = await ctx.get(Things, {});
    return (
      await makeWorkspace(
        things,
        Project,
        {
          workspace: await things.pi({}, ctx),
          name: "Isolated M6",
          input: { folder: ids.folder(roam.home) },
          by,
        },
        ctx,
      )
    ).workspace;
  }, c);
  const provider = await testModelProvider(
    roam,
    {
      workspace: project,
      by: admin,
      script: ["Faux proof answer", "Faux proof answer 2"],
    },
    c,
  );
  const session = await roam.host.root(
    async (ctx) =>
      sessionOf(
        (
          await makeWorkspace(
            await ctx.get(Things, {}),
            SessionWorkspace,
            {
              workspace: project,
              by,
              name: "Same title",
              input: {
                shared: false,
                model: {
                  provider,
                  model: ids.model("faux-1"),
                  thinking: "off",
                },
              },
            },
            ctx,
          )
        ).workspace,
      ),
    c,
  );
  return { roam, admin, session, port: roam.port, runner };
}

async function setConfig(host, other) {
  process.env.PI_MESH_ROAM_CONFIG = join(host.dir, "roam.json");
  await writeFile(
    process.env.PI_MESH_ROAM_CONFIG,
    JSON.stringify({
      agentPort: host.peer.port,
      secondarySocket: host.socket,
      identityFile: join(host.dir, "identity"),
      swarmKeyFile: join(host.dir, "key"),
      allowLoopbackNavigation: true,
      origins: { [other.peer.id]: `http://127.0.0.1:${other.port}` },
    }),
    { mode: 0o600 },
  );
}

async function browserLink(source, remote) {
  const page = await Browser.start();
  try {
    await page.size(DESKTOP);
    const origin = `http://127.0.0.1:${source.port}`;
    const issued = await source.roam.host.root(
      async (ctx) =>
        (await ctx.get(SignIns, {})).issue(
          {
            person: source.admin.person,
            name: source.admin.name,
            subject: source.admin.person,
            provider: "test",
            label: "M6 browser",
            kind: "browser",
          },
          ctx,
        ),
      c,
    );
    await page.open(`${origin}/_pi-roam/signed-in`);
    await page.evaluate(
      `localStorage.setItem(${JSON.stringify(SIGN_IN_STORAGE)},${JSON.stringify(issued.token)})`,
    );
    await page.open(`${origin}/at/w/${source.session}?app=pi.coding.app`);
    await page.click("[data-coding-add]");
    await untilClause("native session plus menu contains the mesh facet", () =>
      page.evaluate(
        `Array.from(document.querySelectorAll('[role=menuitem]')).some((item) => item.textContent.trim() === 'Mesh federation')`,
      ),
    );
    await page.evaluate(
      `Array.from(document.querySelectorAll('[role=menuitem]')).find((item) => item.textContent.trim() === 'Mesh federation').click()`,
    );
    await untilClause("owner can open the mesh roster", () =>
      page.evaluate(
        `Array.from(document.querySelectorAll('button')).some((b) => b.textContent === 'List mesh sessions')`,
      ),
    );
    await page.evaluate(
      `Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'List mesh sessions').click()`,
    );
    await untilClause(
      "native mesh row uses the pinned credential-free destination link",
      () =>
        page.evaluate(
          `Array.from(document.querySelectorAll('a')).some((a) => a.href === ${JSON.stringify(remote.href)} && a.textContent === 'Open on owner host')`,
        ),
    );
  } finally {
    await page.close();
  }
}

test(
  "isolated Roam agents authenticate exact notices, refuse before wake, and route only the admitted input",
  { timeout: 45_000 },
  async () => {
    const { M6_AGENT_MODULE, M6_PLUGIN_ROOT, M6_BROKER_ENTRY, M6_TSX_LOADER } =
      process.env;
    assert.ok(
      M6_AGENT_MODULE && M6_PLUGIN_ROOT && M6_BROKER_ENTRY && M6_TSX_LOADER,
      "supply isolated trial paths",
    );
    const agent = await import(pathToFileURL(M6_AGENT_MODULE));
    const { MeshPanel } = await import(
      pathToFileURL(join(M6_PLUGIN_ROOT, "contract.ts"))
    );
    const base = await mkdtemp(join(tmpdir(), "m6l."));
    const closers = [];
    const key = randomBytes(32);
    try {
      const a = await machine(agent, key, "a", base, closers);
      const b = await machine(agent, key, "b", base, closers);
      a.registry.add(b.peer);
      b.registry.add(a.peer);
      b.allowed.add(a.peer.id);
      const source = await fixture(closers);
      const destination = await fixture(closers);
      const as = async (side, who = side.admin) => {
        const client = await side.roam.client(who, c);
        return (fn) =>
          client.root(
            async (ctx) =>
              fn(await ctx.get(MeshPanel, { session: side.session }), ctx),
            c,
          );
      };
      const src = await as(source);
      const dest = await as(destination);
      const viewer = await person(
        destination.roam,
        {
          name: "Viewer, not owner",
          in: [destination.session],
          role: "viewer",
        },
        c,
      );
      const outsider = await as(destination, viewer);
      await assert.rejects(
        outsider((panel, ctx) => panel.list({}, ctx)),
        /owner|forbidden/i,
        "a signed-in Viewer cannot use the mesh listing",
      );
      assert.equal(
        await src((panel, ctx) => panel.status({}, ctx)),
        false,
        "consent defaults off",
      );
      await setConfig(a, { peer: b.peer, port: destination.port });
      assert.equal(
        await src((panel, ctx) => panel.participate({ enabled: true }, ctx)),
        true,
        "owner opts the source in",
      );
      assert.deepEqual(
        await src((panel, ctx) => panel.list({}, ctx)),
        [],
        "remote session is not listed before its owner opts in",
      );
      await setConfig(b, { peer: a.peer, port: source.port });
      assert.equal(
        await dest((panel, ctx) => panel.participate({ enabled: true }, ctx)),
        true,
        "owner opts the destination in",
      );
      const [remote] = await src((panel, ctx) => panel.list({}, ctx));
      assert.equal(
        remote.peer,
        b.peer.id,
        "discovery reports the authenticated exact peer",
      );
      assert.equal(
        remote.href,
        `http://127.0.0.1:${destination.port}/at/w/${destination.session}`,
        "link contains only the pinned origin and exact session ID",
      );
      assert.deepEqual(
        await destination.roam.workers(c),
        {},
        "registration and discovery never wake the worker",
      );
      if (process.env.CHROMIUM_BIN) await browserLink(source, remote);

      const localBroker = new agent.IntercomClient({
        socketPath: b.socket,
        receiptWaitMs: 1,
      });
      for (const payload of [
        "Untrusted broker text",
        `${agent.ROAM_NOTICE_PREFIX}${randomUUID()}`,
      ]) {
        const result = await localBroker.sendMessage(remote.id, payload);
        assert.equal(
          result.code,
          "E_RECEIVER_REFUSED",
          "real Roam endpoint refuses broker payload without an admission record",
        );
        assert.deepEqual(
          await destination.roam.workers(c),
          {},
          "unadmitted payload is denied before wake",
        );
      }
      const send = (text) =>
        src((panel, ctx) =>
          panel.send({ peer: b.peer.id, id: remote.id, text }, ctx),
        );
      b.allowed.delete(a.peer.id);
      assert.equal(
        await send("Closed-grant text"),
        "refused",
        "destination checks the existing execution grant",
      );
      assert.deepEqual(
        await destination.roam.workers(c),
        {},
        "closed grant refuses before wake",
      );
      b.allowed.add(a.peer.id);
      const stockAnswer = () =>
        destination.roam.host.root(
          async (ctx) =>
            (
              await ctx.get(SessionControl, { session: destination.session })
            ).answer({ entries: 10 }, ctx),
          c,
        );
      // Open and observe an earlier worker, then wait for actual idle retirement.
      await stockAnswer();
      const old = (await destination.roam.workers(c))[destination.session];
      assert.equal(old?.status, "running");
      await untilClause(
        "old worker actually retired",
        async () => !(await destination.roam.workers(c))[destination.session],
      );
      const text = "Only this admitted mesh line enters the durable history.";
      assert.match(
        await send(text),
        /^unknown/,
        "broker delivery is not an authoritative input receipt",
      );
      const worker = await untilClause(
        "authorized mesh chat wakes the exact existing worker",
        async () => (await destination.roam.workers(c))[destination.session],
      );
      assert.notEqual(
        worker.pid,
        old.pid,
        "the retired worker was replaced, not kept alive by export",
      );
      await untilClause(
        "mesh-attributed input reaches the faux model on the destination",
        async () =>
          (await stockAnswer()).answers.some(
            (answer) =>
              answer.text === "Faux proof answer" &&
              answer.author?.name === `Mesh peer claim ${a.peer.id}`,
          ),
      );
      const reader = await destination.roam.client(destination.admin, c);
      const entries = await reader.root(async (ctx) => {
        const things = await ctx.get(ThingsList, {
          workspace: destination.session,
          kind: AgentKind.name,
          from: "",
        });
        const [row] = (
          await until(things.list, (list) => list.rows.length > 0, ctx)
        ).rows;
        const kind = await ctx.get(AgentKind.contract, {
          workspace: destination.session,
          thing: idOf(AgentKind, row),
        });
        const conversation = await until(
          kind.main,
          (value) => value !== null,
          ctx,
        );
        const feed = await ctx.get(AgentConversation, {
          session: destination.session,
          conversation,
        });
        return (
          await withTicks(feed, "read").entries(
            { order: "descending", limit: 50 },
            ctx,
          )
        ).items;
      }, c);
      const history = JSON.stringify(entries);
      assert.equal(
        history.split(text).length - 1,
        1,
        "the admitted text occurs once in the durable history",
      );
      assert.doesNotMatch(history, /Untrusted broker text|Closed-grant text/);
      assert.deepEqual(
        Object.keys(await destination.roam.workers(c)),
        [destination.session],
        "no other session worker was started",
      );

      if (process.env.M6_PI_CLI) {
        const terminal = await machine(agent, key, "t", base, closers, true);
        terminal.allowed.add(a.peer.id);
        b.allowed.add(terminal.peer.id);
        a.registry.add(terminal.peer);
        const manual = await manualTerminal(
          terminal,
          key,
          { peer: b.peer, id: remote.id },
          process.env,
          (close) => closers.push(close),
        );
        const roster = () => src((panel, ctx) => panel.list({}, ctx));
        const listed = await untilClause(
          "manually started Pi joins authenticated mesh discovery",
          async () => (await roster()).find(({ id }) => id === manual.id),
        );
        assert.equal(
          listed.href,
          undefined,
          "a manually launched terminal never gets a Roam link",
        );
        const addressTerminal = (text) =>
          src((panel, ctx) =>
            panel.send({ peer: terminal.peer.id, id: manual.id, text }, ctx),
          );
        const hello = "M6-HELLO-MANUAL-TERMINAL";
        assert.equal(
          await addressTerminal(hello),
          "delivered",
          "ordinary exact chat reaches the actual terminal",
        );
        await untilClause("manual Pi displays the Roam message", () =>
          manual.screen().includes(hello),
        );
        manual.enter("/m6-send M6-HELLO-FROM-MANUAL-TERMINAL");
        await untilClause(
          "real manual Pi can cooperate with the opted-in Roam session",
          async () =>
            (await stockAnswer()).answers.some(
              (answer) =>
                answer.text === "Faux proof answer 2" &&
                answer.author?.name === `Mesh peer claim ${terminal.peer.id}`,
            ),
        );
        manual.enter("/m6-withdraw");
        await untilClause(
          "manual Pi withdraws its mesh lease",
          async () => !(await roster()).some(({ id }) => id === manual.id),
        );
        assert.equal(
          await addressTerminal("Manual withdrawn"),
          "refused",
          "withdrawal refuses chat to the known manual session",
        );
        assert.ok(
          manual.screen().includes(hello),
          "manual Pi remains present with previous local chat after opt-out",
        );
      }

      await (await destination.runner()).stop(destination.session);
      assert.match(
        await send("Should not restart a stopped worker"),
        /^unknown/,
      );
      assert.deepEqual(
        await destination.roam.workers(c),
        {},
        "explicit worker stop is respected before route acquisition",
      );
      assert.equal(
        await dest((panel, ctx) => panel.participate({ enabled: false }, ctx)),
        false,
      );
      assert.deepEqual(
        await src((panel, ctx) => panel.list({}, ctx)),
        [],
        "withdrawal removes destination discovery",
      );
      assert.equal(
        await send("Withdrawn target"),
        "refused",
        "a previously known withdrawn id cannot receive chat",
      );
      assert.deepEqual(
        await destination.roam.workers(c),
        {},
        "withdrawals and denials do not start a worker",
      );
      assert.deepEqual(destination.roam.errors, []);
      await destination.roam.close(c);
      await b.stop();
      assert.deepEqual(
        await src((panel, ctx) => panel.list({}, ctx)),
        [],
        "offline target is not replaced by a same-title local session",
      );
      await assert.rejects(
        fetch(remote.href, { signal: AbortSignal.timeout(1500) }),
        /fetch failed/,
        "the original link fails at its own offline host",
      );
      await assert.rejects(
        send("Offline target"),
        /unreachable|available/i,
        "offline send does not switch peers",
      );
      assert.equal(
        await src((panel, ctx) => panel.participate({ enabled: false }, ctx)),
        false,
      );
      await assert.rejects(
        send("Opted-out source"),
        /unavailable/,
        "withdrawal disables outbound chat",
      );
      assert.deepEqual(source.roam.errors, []);
    } finally {
      delete process.env.PI_MESH_ROAM_CONFIG;
      for (const close of closers.reverse()) await close();
      await rm(base, { recursive: true, force: true });
    }
  },
);
