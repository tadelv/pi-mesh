// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal, Buffer, URL, fetch, process */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdtemp,
  mkdir,
  readFile,
  copyFile,
  cp,
  appendFile,
  writeFile,
  rm,
} from "node:fs/promises";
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
  Workspace,
  idOf,
  withTicks,
  withAbortSignal,
  SIGN_IN_STORAGE,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
  makeWorkspace,
  Things,
  ServerRuntime,
  WorkerRunnerWraps,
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
  PHONE,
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

// Disposable operator bindings. HTTP remains the local agent API, not a
// substitute for the distinct remote-only listener, even on this one host.
async function transport(base) {
  const dist = pathToFileURL(process.env.M6_AGENT_MODULE);
  const { loadRoamTlsConfig } = await import(new URL("./roam-client.js", dist));
  const { makeRoamPki, writeRoamConfig, reserveLoopbackPort } = await import(
    new URL("../test/roam-tls-fixture.ts", dist)
  );
  const pki = await makeRoamPki(base);
  const labels = { a: "agent", b: "client", twin: "unmapped", t: "terminal" };
  const ports = [];
  const bindings = new Map();
  const observerPorts = new Map();
  try {
    for (const [label, leaf] of Object.entries(labels)) {
      const held = await reserveLoopbackPort();
      const extra = await reserveLoopbackPort();
      observerPorts.set(label, extra.port);
      ports.push(held, extra);
      bindings.set(label, {
        id: randomUUID(),
        host: "127.0.0.1",
        port: held.port,
        fingerprint256: pki[leaf].fingerprint256,
      });
    }
  } finally {
    await Promise.all(ports.map((p) => p.close()));
  }
  return async (label) => {
    const role = label === "p" ? "a" : label;
    const { id, host, port } = bindings.get(role);
    const peers = [...bindings.values()].filter((peer) => peer.id !== id);
    const file = await writeRoamConfig(base, labels[role], {
      listen: { host, port },
      peers,
    });
    const observerFile = await writeRoamConfig(
      base,
      labels[role],
      {
        listen: { host, port: observerPorts.get(role) },
        peers: [...bindings]
          .filter(([key]) => key !== role)
          .map(([key, row]) => ({ ...row, port: observerPorts.get(key) })),
      },
      `obs-${role}.json`,
    );
    return {
      file,
      id,
      roamObserverTls: await loadRoamTlsConfig(observerFile),
      observerFile,
      roamTls: await loadRoamTlsConfig(file),
    };
  };
}

async function startBroker(agent, dir, closers, label) {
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
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
    await exited;
  });
  await untilClause(`${label}: stock broker is healthy`, () =>
    agent.probeIntercomBroker(socket, 100),
  );
  return {
    socket,
    async expectIdleExit() {
      await untilClause(
        `${label}: idle broker process shut down`,
        () => proc.exitCode !== null || proc.signalCode !== null,
      );
      assert.deepEqual(
        await exited,
        [0, null],
        `${label}: broker exited normally rather than crashing`,
      );
      assert.equal(
        await agent.probeIntercomBroker(socket, 100),
        false,
        `${label}: socket no longer answers`,
      );
    },
  };
}

async function machine(
  agent,
  key,
  label,
  base,
  closers,
  tls,
  terminal = false,
  primarySocket,
) {
  const dir = join(base, label);
  await mkdir(dir);
  const broker = await startBroker(agent, dir, closers, label);
  const { socket } = broker;
  const identity = { peerId: tls.id, name: label };
  const registry = new agent.PeerRegistry();
  const allowed = new Set();
  const jobSession = randomUUID();
  const jobActions = [];
  const jobs = new agent.JobManager({
    spawnJob: (_spec, report) => {
      jobActions.push("spawn");
      return {
        argv: [],
        stdioClosed: true,
        ready: Promise.resolve().then(() => report.session(jobSession)),
        command: async (command) => {
          jobActions.push(
            command.type === "prompt" ? command.message : command.type,
          );
          return { type: "response", command: command.type, success: true };
        },
        close: async () => {
          jobActions.push("stop");
          report.exited({ code: 0, signal: null });
        },
      };
    },
  });
  const a2a = agent.createAgentServer({
    host: "127.0.0.1",
    port: 0,
    roamTls: tls.roamTls,
    roamObserverTls: tls.roamObserverTls,
    swarmKey: key,
    identity,
    registry,
    runsTmp: dir,
    sessionsRoot: dir,
    workspaceRoot: dir,
    jobs,
    controlCredentials: [],
    intercom: {
      ...(primarySocket ? { available: true, socketPath: primarySocket } : {}),
      ...(terminal
        ? { available: true, socketPath: socket }
        : { secondarySocketPath: socket }),
      timeoutMs: 2000,
      receiptWaitMs: 250,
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
    broker,
    tlsFile: tls.file,
    observerFile: tls.observerFile,
    registry,
    allowed,
    peer,
    jobs,
    jobActions,
    stop: () => a2a.stop(),
    identity,
  };
}

// Hold the real worker's process exit after stock Roam has begun shutdown.
// This changes only the forked test worker, not its idle timer or runner state.
async function holdExit(release, start) {
  const options = process.env.NODE_OPTIONS;
  const bootstrap = `
    import { existsSync } from 'node:fs';
    const exit = process.exit.bind(process);
    process.exit = (code) => {
      const limit = Date.now() + 5000;
      setInterval(() => {
        if (existsSync(${JSON.stringify(release)}) || Date.now() >= limit) exit(code);
      }, 10);
    };
  `;
  process.env.NODE_OPTIONS = `--import=data:text/javascript;base64,${Buffer.from(bootstrap).toString("base64")}`;
  try {
    return await start();
  } finally {
    if (options === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = options;
  }
}

async function fixture(closers, dataDir, extra = {}) {
  let runner;
  let stateObserver;
  const starts = [];
  const probe = defineFacet((host) =>
    contribute(host, "m6.probe.runner", (self) => {
      const runtime = self.registry(ServerRuntime);
      runner = () => runtime.value.runner(c);
      self.contribute(WorkerRunnerWraps, (inner) => ({
        start: (address, ctx) => {
          starts.push(address.params.session);
          return inner.start(address, ctx);
        },
        state: () => {
          const state = inner.state();
          stateObserver?.(state);
          return state;
        },
        stop: inner.stop.bind(inner),
        retry: inner.retry.bind(inner),
        remove: inner.remove.bind(inner),
        stored: inner.stored.bind(inner),
        pids: inner.pids.bind(inner),
        reload: inner.reload.bind(inner),
      }));
    }),
  );
  const roam = await testServer(
    {
      dataDir,
      plugins: dataDir
        ? [TEST_MODEL_PROVIDER]
        : [
            TEST_MODEL_PROVIDER,
            process.env.M6_PLUGIN_ROOT,
            ...(extra.plugins ?? []),
          ],
      idleMs: 1800,
      facets: [{ name: "m6.probe", facet: probe }, ...(extra.facets ?? [])],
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
      script: Array.from(
        { length: 10 },
        (_, i) => `Faux proof answer ${i + 1}`,
      ),
    },
    c,
  );
  const anotherSession = () =>
    roam.host.root(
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
  const session = await anotherSession();
  const sessions = () =>
    roam.host.root(async (ctx) => {
      const root = await (await ctx.get(Things, {})).pi({}, ctx);
      const ids = [];
      const walk = async (workspace) => {
        const place = await ctx.get(Workspace, { workspace });
        try {
          const { rows } = await until(place.children, () => true, ctx);
          for (const row of rows) {
            if (row.kind === SessionWorkspace.name) ids.push(row.workspace);
            if (row.presence.kind === "present") await walk(row.workspace);
          }
        } finally {
          place.release();
        }
      };
      await walk(root);
      return ids.sort();
    }, c);
  return {
    roam,
    project,
    admin,
    session,
    port: roam.port,
    runner,
    anotherSession,
    sessions,
    starts,
    observeState: (observer) => {
      stateObserver = observer;
    },
  };
}

async function setConfig(host, other, side) {
  await writeFile(
    join(side.roam.dataDir, "roam-mesh.json"),
    JSON.stringify({
      agentPort: host.peer.port,
      roamTlsConfig: host.tlsFile,
      observerTlsConfig: host.observerFile,
      observerReportVersion: 2,
      secondarySocket: host.socket,
      identityFile: join(host.dir, "identity"),
      swarmKeyFile: join(host.dir, "key"),
      allowLoopbackNavigation: true,
      origins: { [other.peer.id]: `http://127.0.0.1:${other.port}` },
    }),
    { mode: 0o600 },
  );
}

async function browserLink(source, remote, history) {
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
    await page.click("[data-coding-add]");
    await untilClause("native menu has a separate Overseer pane", () =>
      page.evaluate(
        `Array.from(document.querySelectorAll('[role=menuitem]')).some(x=>x.textContent.trim()==='Mesh Overseer')`,
      ),
    );
    await page.evaluate(
      `Array.from(document.querySelectorAll('[role=menuitem]')).find(x=>x.textContent.trim()==='Mesh Overseer').click()`,
    );
    await untilClause(
      "Overseer distinguishes eligible navigation from unavailable remote run state",
      () =>
        page.evaluate(
          `document.querySelector('[aria-label="Mesh Overseer"]')?.textContent.includes('run state not shared')`,
        ),
    );
    const recorded = `document.querySelector('[aria-label="Recorded delegations"]')`;
    await untilClause(
      "recorded assignments have independent page limits and never become controls or links",
      () =>
        page.evaluate(`(()=>{
      const history=${recorded};
      const navigation=document.querySelector('[aria-label="Authorized navigation"]');
      const observations=document.querySelector('[aria-label="Current observations"]');
      return history?.querySelectorAll('[data-mesh-attempt]').length===50 && history.querySelectorAll('li').length===50 &&
      history.textContent.includes('first 50 attempts') && history.textContent.includes('first 50 notifications') &&
      history.textContent.includes('Dispatch unconfirmed. Do not retry.') && history.textContent.includes(${JSON.stringify(history.marker)}) &&
      history.textContent.includes(${JSON.stringify(history.delegation)}) && !history.querySelector('a,button') &&
      Array.from(navigation?.querySelectorAll('a')??[]).some(a=>a.href===${JSON.stringify(remote.href)}) &&
      observations?.textContent.includes('run state not shared') && !observations.querySelector('a');
    })()`),
    );
    await untilClause(
      "recorded attention counts unconfirmed dispatch, unknown delivery and reserved delivery on the current page",
      () =>
        page.evaluate(
          `document.querySelector('[aria-label="Recorded attention"]')?.innerText.includes('Unconfirmed deliveries: 3')`,
        ),
    );
    const inline = () =>
      page.evaluate(`(()=>{
      const rows=Array.from(${recorded}?.querySelectorAll('[data-mesh-attempt]')??[]);
      const find=id=>rows.find(r=>r.textContent.includes(id));
      const original=find(${JSON.stringify(history.original)}),retry=find(${JSON.stringify(history.retry)});
      const review=find(${JSON.stringify(history.review)});
      if(!original||!retry||!review||!review.querySelector('summary')?.textContent.includes('Previously observed: needs review')||review.textContent.includes('Follow-up:')||rows.filter(row=>row.textContent.includes('Previously observed: needs review')).length!==1)return false;
      if(![original,retry,review].every(row=>{const time=row.querySelector('time');return time&&time.parentElement.textContent.includes('Last recorded locally:')&&time.dateTime===new Date(time.textContent).toISOString()}))return false;
      if(rows.some(row=>row.textContent.includes('Dispatch: uncertain')&&row.querySelector('time')))return false;
      const attention=${recorded}.querySelector('[aria-label="Recorded attention"]');
      if(!attention?.innerText.includes('This attempt page · recorded, not live')||!attention.innerText.includes('Input requests: 5 · Review markers: 1 · Unconfirmed deliveries: 3')||!attention.innerText.includes('does not mean a decision was answered')||attention.scrollWidth>attention.clientWidth+1)return false;
      if(!original.querySelector('summary').innerText.includes('Follow-up: suppressed')||!original.querySelector('summary').innerText.includes(${JSON.stringify(history.decision)}))return false;
      for(const row of ${JSON.stringify(history.dispositions)}){
        const card=find(row.attempt),heading=card?.querySelector('summary');
        if(!heading||card.open||!heading.innerText.includes(row.decision)||!heading.innerText.includes('Follow-up: '+row.label))return false;
      }
      original.open=true;retry.open=true;
      return original.innerText.includes(${JSON.stringify(history.decision)})&&original.innerText.includes('Follow-up: suppressed')&&original.innerText.includes('input-required')&&retry.innerText.includes('failed')&&retry.innerText.includes('Follow-up: pending')&&!retry.innerText.includes(${JSON.stringify(history.decision)});
    })()`);
    await untilClause(
      "desktop shows exact off-page delivery, not the retry's delivery",
      inline,
    );
    for (const [label, attempts, notices] of [
      ["Next attempts", 3, 50],
      ["Next notifications", 3, 1],
      ["First attempts", 50, 1],
      ["First notifications", 50, 50],
    ]) {
      await page.evaluate(
        `Array.from(document.querySelectorAll('[aria-label="Evidence pages"] button')).find(b=>b.textContent===${JSON.stringify(label)}).click()`,
      );
      await untilClause(`${label} changes just its own evidence page`, () =>
        page.evaluate(
          `(()=>{const history=${recorded};return history?.querySelectorAll('[data-mesh-attempt]').length===${attempts}&&history.querySelectorAll('li').length===${notices}&&history.querySelector('[aria-label="Recorded attention"]')?.innerText.includes(${attempts === 50 ? "'Input requests: 5 · Review markers: 1 · Unconfirmed deliveries: 3'" : "'Input requests: 0 · Review markers: 0 · Unconfirmed deliveries: 0'"})&&!history.querySelector('button,a')})()`,
        ),
      );
    }
    await history.sharing(async (count) => {
      const click = (label) =>
        page.evaluate(
          `Array.from(document.querySelectorAll('button')).find(b=>b.textContent===${JSON.stringify(label)}).click()`,
        );
      assert.equal(count(), 0, "observation never starts publication");
      await click("Share for one minute");
      await untilClause(
        "explicit owner click publishes two actual updates",
        async () => {
          const status = await page.evaluate(
            `document.querySelector('[aria-label="Mesh Overseer"] output')?.textContent`,
          );
          assert.doesNotMatch(
            status ?? "",
            /unconfirmed|stopped/i,
            "owner window remains open through the next pulse",
          );
          return count() === 2;
        },
      );
      await click("Stop sharing updates");
      await delay(5400);
      assert.equal(count(), 2, "stop prevents the next scheduled publication");
      await click("Share for one minute");
      await untilClause(
        "new click starts an independent window",
        () => count() === 3,
      );
      await page.evaluate(
        `Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));true`,
      );
      await untilClause("hiding during publication clears observations", () =>
        page.evaluate(`!${recorded}`),
      );
      await page.evaluate(
        `delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));true`,
      );
      await untilClause(
        "returning to the owner pane does not rearm sharing",
        () =>
          page.evaluate(
            `Boolean(${recorded})&&Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Share for one minute')`,
          ),
      );
      await delay(5400);
      assert.equal(count(), 3, "visibility restoration did not republish");
    });
    await page.size(PHONE);
    await untilClause(
      "phone shows exact off-page delivery after paging",
      inline,
    );
    await untilClause(
      "mobile pane keeps local observation and explicit host scope",
      () =>
        page.evaluate(
          `Array.from(document.querySelectorAll('[aria-label="Mesh Overseer"]')).some(x=>x.getBoundingClientRect().width>0&&x.textContent.includes('Inbox on this installation')&&x.textContent.includes('Worker:'))`,
        ),
    );
    await untilClause("missing monitoring data is not reported as zero", () =>
      page.evaluate(
        `document.querySelector('[aria-label="Mesh Overseer"]')?.textContent.includes('Spend, token totals and failure streaks are unavailable.')`,
      ),
    );
    await untilClause(
      "phone wraps an expanded long assignment within the pane",
      () =>
        page.evaluate(
          `(()=>{const history=${recorded};if(!history)return false;const row=Array.from(history.querySelectorAll('details')).find(d=>d.textContent.includes(${JSON.stringify(history.marker)}));if(!row)return false;row.open=true;return row.clientWidth>0&&row.scrollWidth<=row.clientWidth+1&&row.querySelector('bdi')?.getBoundingClientRect().height>20})()`,
        ),
    );
    await history.stagger(async (ids) => {
      const rows = () =>
        page.evaluate(`(()=>{
        const list=Array.from(document.querySelectorAll('[aria-label="Current observations"] li'));
        return ${JSON.stringify(ids)}.map(id=>list.find(x=>x.textContent.includes(id))?.textContent??'');
      })()`);
      await page.evaluate(
        `Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='Refresh status').click()`,
      );
      await untilClause(
        "both independently timed sleeping reports are visible",
        async () =>
          (await rows()).every((x) => x.includes("Worker: not running")),
      );
      await untilClause(
        "shorter snapshot expires without dropping its still-fresh sibling",
        async () => {
          const [first, second] = await rows();
          return (
            first.includes("snapshot expired") &&
            !first.includes("Worker:") &&
            !first.includes("Main ·") &&
            second.includes("Worker: not running")
          );
        },
      );
      await untilClause(
        "second deadline prunes the remaining worker without reviving the earlier report",
        async () =>
          (await rows()).every(
            (x) =>
              x.includes("snapshot expired") &&
              !x.includes("Worker:") &&
              !x.includes("Main ·"),
          ),
      );
    });
    await page.evaluate(
      `Object.defineProperty(document,'hidden',{configurable:true,value:true});document.dispatchEvent(new Event('visibilitychange'));true`,
    );
    await untilClause("hiding the pane clears records and navigation", () =>
      page.evaluate(
        `!${recorded}&&!document.querySelector('[aria-label="Authorized navigation"]')`,
      ),
    );
    await history.participate(false);
    await page.evaluate(
      `delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));true`,
    );
    await untilClause(
      "withdrawal removes links without hiding authorized local history",
      () =>
        page.evaluate(`(()=>{
      const nav=document.querySelector('[aria-label="Authorized navigation"]');
      return ${recorded}?.textContent.includes(${JSON.stringify(history.marker)}) && nav?.textContent.includes('Navigation unavailable') && !nav.querySelector('a') && document.querySelector('[aria-label="Current observations"]')?.textContent.includes('No current observations');
    })()`),
    );
    await history.participate(true);
  } finally {
    await page.close();
  }
}

test(
  "isolated Roam agents authenticate exact notices, refuse before wake, and route only the admitted input",
  { timeout: 75_000 },
  async () => {
    const { M6_AGENT_MODULE, M6_PLUGIN_ROOT, M6_BROKER_ENTRY, M6_TSX_LOADER } =
      process.env;
    assert.ok(
      M6_AGENT_MODULE && M6_PLUGIN_ROOT && M6_BROKER_ENTRY && M6_TSX_LOADER,
      "supply isolated trial paths",
    );
    const agent = await import(pathToFileURL(M6_AGENT_MODULE));
    const { MeshPanel, MeshOverseer } = await import(
      pathToFileURL(join(M6_PLUGIN_ROOT, "own.ts"))
    );
    const base = await mkdtemp(join(tmpdir(), "m6l."));
    const closers = [];
    const key = randomBytes(32);
    try {
      const tls = await transport(base);
      const a = await machine(agent, key, "a", base, closers, await tls("a"));
      const b = await machine(agent, key, "b", base, closers, await tls("b"));
      a.registry.add(b.peer);
      b.registry.add(a.peer);
      b.allowed.add(a.peer.id);
      a.allowed.add(b.peer.id);
      const rpc = (from, to, skill, input) =>
        agent.sendSkill(to.peer, skill, input, {
          identity: from.identity,
          swarmKey: key,
          timeoutMs: 5500,
        });
      const source = await fixture(closers);
      const destination = await fixture(closers);
      const expectedSessions = [destination.session];
      const assertSameSessions = async (clause) =>
        assert.deepEqual(
          [await source.sessions(), await destination.sessions()],
          [[source.session], [...expectedSessions].sort()],
          clause,
        );
      await assertSameSessions(
        "session inventory positive control sees both existing stock sessions",
      );
      const as = async (side, who = side.admin) => {
        const client = await side.roam.client(who, c);
        return (fn) =>
          client.root(
            async (ctx) =>
              fn(await ctx.get(MeshPanel, { session: side.session }), ctx),
            c,
          );
      };
      // Independent consumer: only the public contract and its namespace.
      await copyFile(
        join(M6_PLUGIN_ROOT, "plugin.ts"),
        join(base, "plugin.ts"),
      );
      const schema = await readFile(
        join(M6_PLUGIN_ROOT, "contract.ts"),
        "utf8",
      );
      async function consumer(name, text) {
        const path = join(base, `${name}.ts`);
        await writeFile(path, text);
        return (await import(pathToFileURL(path))).MeshNavigation;
      }
      const MeshNavigation = await consumer("navigation", schema);
      const navigation = async (
        side,
        who = side.admin,
        contract = MeshNavigation,
      ) => {
        const client = await side.roam.client(who, c);
        return client.root(
          async (ctx) => {
            const route = await ctx.get(contract, { session: side.session });
            return route.list({}, ctx);
          },
          withAbortSignal(AbortSignal.timeout(3000), c),
        );
      };
      const reachable = async () =>
        (await navigation(source)).filter((h) => h.available);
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
      const overseer = async (
        side,
        who = side.admin,
        method = "snapshot",
        input = {},
      ) => {
        const client = await side.roam.client(who, c);
        return client.root(
          async (ctx) =>
            (await ctx.get(MeshOverseer, { session: side.session }))[method](
              input,
              ctx,
            ),
          withAbortSignal(AbortSignal.timeout(3000), c),
        );
      };
      await assert.rejects(
        overseer(destination, viewer),
        /owner|forbidden/i,
        "a signed-in Viewer cannot observe run state",
      );
      const asleep = await overseer(destination);
      assert.equal(
        asleep.worker,
        "not running",
        "stock report is readable with no worker",
      );
      assert.deepEqual(
        destination.starts,
        [],
        "Overseer read does not start a retired worker",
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
      await assert.rejects(
        navigation(source),
        /not active|forbidden/i,
        "navigation cannot opt an unexported source in",
      );
      await setConfig(a, { peer: b.peer, port: destination.port }, source);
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
      assert.deepEqual(
        await reachable(),
        [{ peer: b.peer.id, available: true, sessions: [] }],
        "a reachable host with no exports is not offline",
      );
      await setConfig(b, { peer: a.peer, port: source.port }, destination);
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
      await assert.rejects(
        navigation(destination, viewer),
        /owner|forbidden/i,
        "read projection still requires the installation owner",
      );
      const expectedNav = [
        {
          peer: b.peer.id,
          available: true,
          sessions: [
            {
              session: destination.session,
              title: remote.name,
              href: remote.href,
            },
          ],
        },
      ];
      assert.deepEqual(
        await reachable(),
        expectedNav,
        "only public navigation fields and the stable workspace id cross the contract",
      );
      assert.deepEqual(
        await destination.roam.workers(c),
        {},
        "navigation does not wake the destination",
      );
      const trust = await readFile(a.tlsFile, "utf8");
      const changed = JSON.parse(trust);
      const binding = changed.peers.find((p) => p.id === b.peer.id);
      binding.fingerprint256 = Array(32).fill("00").join(":");
      await writeFile(a.tlsFile, JSON.stringify(changed));
      const unavailable = async (reason) =>
        assert.deepEqual(
          (await navigation(source)).find((h) => h.peer === b.peer.id),
          { peer: b.peer.id, available: false, sessions: [] },
          reason,
        );
      await unavailable(
        "a changed pin blocks a reachable host despite working HTTP discovery",
      );
      changed.peers = changed.peers.filter((p) => p.id !== b.peer.id);
      await writeFile(a.tlsFile, JSON.stringify(changed));
      await unavailable(
        "removed TLS binding cannot fall back to the advertised HTTP address",
      );
      await assert.rejects(
        src((panel, ctx) =>
          panel.send({ peer: b.peer.id, id: remote.id, text: "Unmapped" }, ctx),
        ),
        /host is unavailable/i,
        "send resolves current bindings rather than reusing a previous listing",
      );
      await writeFile(a.tlsFile, trust);
      assert.deepEqual(
        await reachable(),
        expectedNav,
        "restored pin resumes discovery without a plugin restart",
      );
      a.registry.add({ ...b.peer, lastSeen: Date.now() - 60000 });
      await unavailable(
        "stale discovery cannot retain a pinned navigation row",
      );
      a.registry.add(b.peer);
      assert.deepEqual(
        await reachable(),
        expectedNav,
        "fresh discovery restores the exact peer",
      );
      if (process.env.CHROMIUM_BIN) {
        const { attemptsForOrigin } = await import(
          pathToFileURL(join(M6_PLUGIN_ROOT, "attempts.ts"))
        );
        const main = (await overseer(source)).main;
        const marker = "Fixture" + randomUUID().repeat(6);
        const decision = randomUUID();
        let original, retry, review;
        const dispositions = [];
        await source.roam.host.root(async (ctx) => {
          const store = attemptsForOrigin(ctx, async () => ({
            originSessionId: source.session,
            conversationId: main,
          }));
          for (let index = 0; index < 53; index++) {
            const { attempt } =
              index === 2
                ? await store.create(
                    {
                      requestId: randomUUID(),
                      retryOf: {
                        delegationId: original.delegationId,
                        attemptId: original.attemptId,
                      },
                    },
                    async () => true,
                  )
                : await store.create({
                    requestId: randomUUID(),
                    peerId: index === 1 ? b.peer.id : randomUUID(),
                    assignment: index === 1 ? marker : `Fixture ${index}`,
                    ...(index === 4
                      ? { continuation: "notification-only" }
                      : {}),
                  });
            const ref = {
              delegationId: attempt.delegationId,
              attemptId: attempt.attemptId,
            };
            if (!index) {
              await store.markDispatchUncertain(ref);
              continue;
            }
            // Same session string across unrelated peers confers no navigation authority.
            const receipt = {
              ...ref,
              peerId: attempt.peerId,
              sessionId: destination.session,
              submissionId: String(index),
            };
            await store.bind(receipt);
            if (index === 1) {
              original = receipt;
              continue;
            }
            if (index === 3) {
              review = receipt;
              await store.recordReview({ ...receipt, state: "needs-review" });
              continue;
            }
            if (index >= 4 && index <= 7) {
              const decision = randomUUID();
              const projection = {
                ...receipt,
                revision: 1,
                outcome: { kind: "input-required", requestId: decision },
              };
              await store.reviseOutcome(projection);
              const { requestId } = await store.currentNotification(ref);
              if (index !== 4) {
                const reserved = await store.reserveContinuation(
                  requestId,
                  projection,
                  "ready",
                );
                assert.ok(reserved);
                if (index !== 7) {
                  assert.ok(
                    await store.recheckContinuation(
                      reserved,
                      projection,
                      "ready",
                    ),
                  );
                  if (index === 5)
                    await store.recordContinuationUnknown(reserved);
                  else
                    await store.recordContinuationAccepted({
                      originSessionId: source.session,
                      conversationId: main,
                      ...ref,
                      requestId,
                      submissionId: "123",
                    });
                }
              }
              const expected = [
                "notification-only",
                "unknown",
                "accepted",
                "reserved",
              ][index - 4];
              assert.equal(
                (await store.currentNotification(ref)).state,
                expected,
              );
              dispositions.push({
                attempt: attempt.attemptId,
                decision,
                label: [
                  "notification-only",
                  "unknown · do not retry",
                  "accepted (input only)",
                  "reserved · do not retry",
                ][index - 4],
              });
              continue;
            }
            if (index === 2) retry = receipt;
            await store.reviseOutcome({
              ...receipt,
              revision: 1,
              outcome: { kind: index === 2 ? "failed" : "completed" },
            });
          }
          // Report the superseded attempt last so its transition is off-page.
          for (const revision of [1, 2])
            await store.reviseOutcome({
              ...original,
              revision,
              outcome: { kind: "input-required", requestId: decision },
            });
        }, c);
        const evidence = await overseer(source);
        assert.ok(
          evidence.more && evidence.moreNotifications,
          "each projection exceeds its own page",
        );
        const page = (input, who = source.admin) =>
          overseer(source, who, "snapshot", input);
        assert.ok(
          evidence.nextAttempt && evidence.nextNotice,
          "two different next tokens issued",
        );
        const last = await page({
          attemptPage: evidence.nextAttempt,
          noticePage: evidence.nextNotice,
        });
        assert.equal(last.attempts.length, 3, "last three attempts");
        assert.equal(last.notifications.length, 1, "last notification");
        assert.equal(
          last.notifications[0].decision,
          decision,
          "target notice deliberately off page one",
        );
        const target = evidence.attempts.find(
          (row) => row.attempt === original.attemptId,
        );
        assert.equal(
          target?.delivery,
          "suppressed",
          "off-page exact transition supplies the superseded attempt delivery",
        );
        assert.equal(target.decision, decision);
        assert.equal(target.revision, 2);
        assert.equal(
          evidence.attempts.find((row) => row.attempt === retry.attemptId)
            ?.delivery,
          "pending",
          "same-session retry cannot inherit the original delivery",
        );
        for (const key of ["attempts", "notifications"])
          assert.equal(
            new Set([...evidence[key], ...last[key]].map((row) => row.attempt))
              .size,
            key === "attempts" ? 53 : 51,
            `unique ${key} across pages`,
          );
        assert.ok(
          !last.nextAttempt && !last.nextNotice,
          "no continuation beyond last page",
        );
        for (const input of [
          { attemptPage: evidence.nextNotice },
          { noticePage: evidence.nextAttempt },
          { attemptPage: randomUUID() },
        ])
          await assert.rejects(
            page(input),
            /Evidence page unavailable/i,
            "mixed or invented page token must fail closed",
          );
        const other = await person(
          source.roam,
          { name: "Page viewer", in: [source.session], role: "viewer" },
          c,
        );
        await assert.rejects(
          page({ attemptPage: evidence.nextAttempt }, other),
          /owner|forbidden/i,
          "paging never confers owner rights",
        );
        const unmatched = evidence.notifications.find(
          (n) =>
            !evidence.attempts.some((row) => row.delegation === n.delegation),
        );
        assert.ok(
          unmatched,
          "a recorded notification has no corresponding visible attempt",
        );
        await browserLink(source, remote, {
          async sharing(check) {
            const { RunReports } = await import(
              new URL("./roam-observer.js", pathToFileURL(M6_AGENT_MODULE))
            );
            const publish = RunReports.prototype.publish;
            const stamps = [];
            try {
              RunReports.prototype.publish = function (...args) {
                const result = publish.apply(this, args);
                if (args[1].sessionId === source.session) stamps.push(args[3]);
                return result;
              };
              await check(() => stamps.length);
              assert.ok(
                stamps[1] > stamps[0],
                "updates resample the source, not a cached report",
              );
              // This fixture injects discovery instead of running multicast.
              // Refresh both live peers after the real 5-second timer trials.
              a.registry.add({ ...b.peer, lastSeen: Date.now() });
              b.registry.add({ ...a.peer, lastSeen: Date.now() });
              const actual = await overseer(
                destination,
                destination.admin,
                "observe",
              );
              assert.ok(
                actual.status
                  .find((h) => h.peer === a.peer.id)
                  ?.rows.some((row) => row.session === source.session),
                "separate observer sees the source report through mTLS",
              );
            } finally {
              RunReports.prototype.publish = publish;
            }
          },
          async stagger(check) {
            const { RunReports } = await import(
              new URL("./roam-observer.js", pathToFileURL(M6_AGENT_MODULE))
            );
            const original = RunReports.prototype.read;
            const panels = [];
            const ids = [];
            try {
              for (let i = 0; i < 2; i++) {
                const session = await destination.anotherSession();
                expectedSessions.push(session);
                ids.push(session);
                const side = { ...destination, session };
                const panel = await as(side);
                panels.push(panel);
                assert.equal(
                  await panel((p, ctx) =>
                    p.participate({ enabled: true }, ctx),
                  ),
                  true,
                );
                assert.equal(await overseer(side, side.admin, "share"), true);
              }
              // Shorten both real reports to different lifetimes; never extend either.
              RunReports.prototype.read = function (epoch, v) {
                return original
                  .call(this, epoch, v)
                  .map((row) =>
                    row.session === ids[0]
                      ? { ...row, ageMs: Math.max(row.ageMs, 13000) }
                      : row.session === ids[1]
                        ? { ...row, ageMs: Math.max(row.ageMs, 11300) }
                        : row,
                  );
              };
              await check(ids);
              const side = { ...destination, session: ids[0] };
              const main = (await overseer(side)).main;
              const pulse = (input) =>
                overseer(side, side.admin, "pulse", { main, ...input });
              await assert.rejects(
                pulse({ main: "999999999" }),
                /Sharing main changed/,
                "first pulse refuses a different main than displayed",
              );
              const first = await pulse({});
              assert.ok(first.next);
              await assert.rejects(
                overseer(destination, destination.admin, "pulse", {
                  main,
                  ...first,
                }),
                /Sharing ended/,
                "another authorized session cannot use the pulse",
              );
              const race = await Promise.allSettled([
                pulse(first),
                pulse(first),
              ]);
              assert.equal(
                race.filter((x) => x.status === "fulfilled").length,
                1,
                "pulse consumed before publication",
              );
              const second = race.find((x) => x.status === "fulfilled").value;
              assert.notEqual(first.next, second.next);
              for (const enabled of [false, true])
                assert.equal(
                  await panels[0]((p, ctx) => p.participate({ enabled }, ctx)),
                  enabled,
                );
              await assert.rejects(
                pulse(second),
                /not active|Sharing ended/,
                "same-session re-export cannot inherit publication",
              );
              let token = await pulse({});
              for (let i = 1; i < 12; i++) {
                assert.ok(token.next);
                token = await pulse(token);
              }
              assert.deepEqual(
                token,
                {},
                "twelve successful publications exhaust a window",
              );
              assert.deepEqual(
                destination.starts,
                [],
                "seeing both real shares never demanded a worker",
              );
            } finally {
              RunReports.prototype.read = original;
              for (const panel of panels)
                await panel((p, ctx) => p.participate({ enabled: false }, ctx));
            }
          },
          marker,
          decision,
          original: original.attemptId,
          retry: retry.attemptId,
          review: review.attemptId,
          dispositions,
          delegation: unmatched.delegation,
          participate: async (enabled) =>
            assert.equal(
              await src((panel, ctx) => panel.participate({ enabled }, ctx)),
              enabled,
            ),
        });
      }
      const observeB = async () =>
        (await overseer(source, source.admin, "observe")).status.find(
          (h) => h.peer === b.peer.id,
        );
      assert.deepEqual(
        await observeB(),
        { peer: b.peer.id, available: true, rows: [] },
        "chat export alone shares no run state",
      );
      await assert.rejects(
        overseer(destination, viewer, "share"),
        /owner|forbidden/i,
        "viewer cannot export observation",
      );
      assert.equal(
        await overseer(destination, destination.admin, "share"),
        true,
        "destination owner explicitly shares status",
      );
      await assert.rejects(
        overseer(destination, viewer, "pulse", { main: asleep.main }),
        /owner|forbidden/i,
        "Viewer cannot open publication window",
      );
      const shared = await observeB();
      assert.equal(
        shared?.rows[0]?.session,
        destination.session,
        "observer reads exact shared session",
      );
      assert.equal(
        shared.rows[0].worker,
        "not running",
        "read does not wake destination",
      );
      assert.deepEqual(
        destination.starts,
        [],
        "no worker demanded for observation",
      );
      // Feed a controlled remote clock through the real mTLS, roster join and
      // packaged owner contract. The source worker itself remains asleep.
      const { RunReports } = await import(
        new URL("./roam-observer.js", pathToFileURL(M6_AGENT_MODULE))
      );
      const originalRead = RunReports.prototype.read;
      let version, stamp;
      try {
        RunReports.prototype.read = function (epoch, v) {
          version = v;
          return originalRead.call(this, epoch, v).map((row) => {
            stamp = row.observedAt;
            const now = 100000000;
            return {
              ...row,
              observedAt: now,
              report: {
                main: "1",
                worker: "running",
                runs: [
                  {
                    id: "1",
                    state: "busy",
                    started: now - 1800001,
                    activity: now - 1,
                  },
                  {
                    id: "2",
                    state: "busy",
                    started: now - 300001,
                    activity: now - 300001,
                  },
                ],
              },
            };
          });
        };
        const synthetic = await observeB();
        assert.equal(version, 2, "packaged observer explicitly selects v2");
        assert.ok(
          Number.isSafeInteger(stamp) && stamp > 0,
          "publisher supplied the source observation timestamp",
        );
        const runs = synthetic.rows[0].runs;
        assert.deepEqual(
          runs.map((r) => r.warnings.length),
          [1, 1],
          "only source clock thresholds apply across the packaged bridge",
        );
        assert.match(runs[0].warnings[0], /Long run/);
        assert.match(runs[1].warnings[0], /does not prove a stall/);
      } finally {
        RunReports.prototype.read = originalRead;
      }
      for (const [label, code] of [
        ["wrong-version", schema.replace("version: 1", "version: 2")],
        ["absent-provider", schema.replace('"navigation"', '"absent"')],
      ]) {
        const unsupported = await consumer(label, code);
        await assert.rejects(
          navigation(source, source.admin, unsupported),
          /not found|unknown|unavailable|version|not served|abort|timeout|mismatch/i,
          `${label} cannot silently resolve to a working route`,
        );
      }
      const twin = await machine(
        agent,
        key,
        "twin",
        base,
        closers,
        await tls("twin"),
      );
      const other = await fixture(closers);
      await setConfig(twin, { peer: a.peer, port: source.port }, other);
      twin.allowed.add(a.peer.id);
      assert.deepEqual(
        (await navigation(source)).find((h) => h.peer === twin.peer.id),
        { peer: twin.peer.id, available: false, sessions: [] },
        "configured but undiscovered host is unavailable even without a browser origin",
      );
      a.registry.add({
        ...twin.peer,
        host: "does-not-resolve.invalid",
        port: 1,
      });
      const third = await as(other);
      await third((panel, ctx) => panel.participate({ enabled: true }, ctx));
      assert.deepEqual(
        (await reachable()).sort((x, y) => x.peer.localeCompare(y.peer)),
        [
          ...expectedNav,
          {
            peer: twin.peer.id,
            available: true,
            sessions: [{ session: other.session, title: remote.name }],
          },
        ].sort((x, y) => x.peer.localeCompare(y.peer)),
        "same-title hosts keep separate stable identities without borrowing a pinned origin",
      );
      assert.deepEqual(other.starts, [], "listing a namesake starts no worker");
      await third((panel, ctx) => panel.participate({ enabled: false }, ctx));
      a.registry.remove("mesh", twin.peer.id);

      // Hold a real, non-empty response so re-export cannot hide the withdrawal.
      const client = agent.IntercomClient.prototype;
      const originalList = client.listSessions;
      const releaseRead = Promise.withResolvers();
      let held = false;
      client.listSessions = async function (...args) {
        const rows = await originalList.apply(this, args);
        if (
          this.socketPath === b.socket &&
          !held &&
          rows.some((row) => row.id === remote.id)
        ) {
          held = true;
          await releaseRead.promise;
        }
        return rows;
      };
      try {
        const stale = assert.rejects(
          navigation(source),
          /not active|forbidden/i,
          "withdrawal during a read discards even a successful old response",
        );
        await untilClause(
          "read captured an actual exported session",
          () => held,
        );
        for (const enabled of [false, true])
          assert.equal(
            await src((panel, ctx) => panel.participate({ enabled }, ctx)),
            enabled,
          );
        releaseRead.resolve();
        await stale;
        assert.deepEqual(
          await reachable(),
          expectedNav,
          "fresh generation can list immediately",
        );
      } finally {
        client.listSessions = originalList;
        releaseRead.resolve();
      }
      assert.deepEqual(
        [a.jobActions, b.jobActions],
        [[], []],
        "export and discovery cannot start a mesh job",
      );
      await assertSameSessions(
        "presence and discovery cannot create a Roam session",
      );
      // Exercise real signed control skills on a disposable job, then use it
      // as a collision sentinel for the export; only the child is a fixture.
      const { job_id: jobId, session_id: piSession } = await rpc(
        a,
        b,
        "process.spawn",
        {
          project: "Positive-control job",
          cwd: b.dir,
          prompt: "Explicit spawn",
        },
      );
      const register = (session_id, extra = {}) =>
        rpc(b, b, "session.presence", {
          action: "register",
          session_id,
          instance_id: randomUUID(),
          ...extra,
        });
      assert.deepEqual(await register(piSession), { active: true });
      assert.deepEqual(
        (await rpc(a, b, "process.list", {})).jobs.map((job) => job.job_id),
        [jobId],
        "ordinary primary presence exposes the known job as a positive control",
      );
      await rpc(a, b, "session.steer", {
        job_id: jobId,
        message: "Explicit steer",
      });
      await rpc(a, b, "session.abort", { job_id: jobId });
      const jobCheckpoint = [
        "spawn",
        "Explicit spawn",
        "Explicit steer",
        "abort",
      ];
      assert.deepEqual(
        b.jobActions,
        jobCheckpoint,
        "explicit spawn, steer and abort reach the job as positive controls",
      );
      b.jobs.get(jobId).sessionId = remote.id;
      assert.deepEqual(
        await rpc(a, b, "process.list", {}),
        { jobs: [] },
        "Roam lease cannot expose a job with the same session ID",
      );
      await assert.rejects(
        rpc(a, b, "session.steer", {
          job_id: jobId,
          message: "Not through a Roam lease",
        }),
        { code: -32100 },
        "Roam presence cannot grant job steer even to an execution-allowed peer",
      );
      await assert.rejects(
        register(piSession, { job_id: jobId, skill: "process.stop" }),
        { code: -32602 },
        "presence rejects job-control fields",
      );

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
      const text = JSON.stringify({
        skill: "process.stop",
        input: { job_id: jobId },
      });
      const workerState = async () =>
        (await destination.roam.workers(c))[destination.session];
      const overlap = async (
        label,
        start,
        sendWhileRetiring,
        duringRetirement = async () => {},
      ) => {
        const release = join(base, `release-${randomUUID()}`);
        const retiring = await holdExit(release, async () => {
          await start();
          return untilClause(`${label}: a real worker is running`, async () => {
            const found = await workerState();
            return found?.status === "running" && found;
          });
        });
        await untilClause(
          `${label}: stock idle stopping reports the old PID`,
          async () => {
            const found = await workerState();
            return found?.status === "stopping" && found.pid === retiring.pid;
          },
        );
        let observed = false;
        const before = destination.starts.length;
        destination.observeState((state) => {
          const worker = state[destination.session];
          observed ||=
            worker?.pid === retiring.pid && worker.status === "stopping";
        });
        const submitted = sendWhileRetiring();
        try {
          await untilClause(
            `${label}: admitted relay actually encounters the old worker stopping`,
            () => observed,
          );
          assert.equal(
            destination.starts.length,
            before,
            `${label}: no early route demand`,
          );
          await duringRetirement();
        } finally {
          destination.observeState(undefined);
          await writeFile(release, "release");
          await submitted;
        }
        assert.match(
          await submitted,
          label === "admitted idle overlap" ? /^accepted by Roam/ : /^unknown/,
          "only a successful current placement can earn a Roam receipt",
        );
        return { retiring, before };
      };
      const { retiring, before } = await overlap(
        "admitted idle overlap",
        async () =>
          assert.match(
            await send("Chat after completed retirement"),
            /^accepted by Roam/,
          ),
        () => send(text),
      );
      assert.notEqual(
        retiring.pid,
        old.pid,
        "authorized mesh chat woke the already retired session",
      );
      const worker = await untilClause(
        "admitted chat overlapping idle retirement starts a replacement worker",
        async () => {
          const found = (await destination.roam.workers(c))[
            destination.session
          ];
          return (
            found?.status === "running" && found.pid !== retiring.pid && found
          );
        },
      );
      assert.equal(
        destination.starts.length,
        before + 1,
        "idle overlap demands exactly one replacement worker",
      );
      assert.deepEqual(
        (await destination.runner()).pids(),
        [worker.pid],
        "only the replacement worker is live after retirement",
      );
      await untilClause(
        "mesh-attributed input reaches the faux model on the destination",
        async () =>
          (await stockAnswer()).answers.some(
            (answer) =>
              answer.text === "Faux proof answer 2" &&
              answer.author?.name === `Mesh peer claim ${a.peer.id}`,
          ),
      );
      await untilClause(
        "Overseer separates reported idle from process lifetime",
        async () => {
          const observed = await overseer(destination);
          return observed.runs.some(
            (row) => row.id === observed.main && row.state === "idle",
          );
        },
      );
      const ownerFeed = async (side, use) => {
        const reader = await side.roam.client(side.admin, c);
        return reader.root(async (ctx) => {
          const things = await ctx.get(ThingsList, {
            workspace: side.session,
            kind: AgentKind.name,
            from: "",
          });
          const [row] = (
            await until(things.list, (list) => list.rows.length > 0, ctx)
          ).rows;
          const kind = await ctx.get(AgentKind.contract, {
            workspace: side.session,
            thing: idOf(AgentKind, row),
          });
          const conversation = await until(
            kind.main,
            (value) => value !== null,
            ctx,
          );
          const feed = await ctx.get(AgentConversation, {
            session: side.session,
            conversation,
          });
          return use(feed, ctx);
        }, c);
      };
      const readEntries = (side = destination) =>
        ownerFeed(
          side,
          async (feed, ctx) =>
            (
              await withTicks(feed, "read").entries(
                { order: "descending", limit: 50 },
                ctx,
              )
            ).items,
        );
      const history = JSON.stringify(await readEntries());
      assert.equal(
        history.split(JSON.stringify(text).slice(1, -1)).length - 1,
        1,
        "the admitted control-shaped text appears once as inert chat in the durable history",
      );
      assert.equal(
        history.split("Chat after completed retirement").length - 1,
        1,
        "replacement keeps the exact session's earlier admitted input",
      );
      assert.doesNotMatch(history, /Untrusted broker text|Closed-grant text/);
      assert.deepEqual(
        Object.keys(await destination.roam.workers(c)),
        [destination.session],
        "no other session worker was started",
      );

      let terminal;
      if (process.env.M6_PI_CLI) {
        terminal = await machine(
          agent,
          key,
          "t",
          base,
          closers,
          await tls("t"),
          true,
        );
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
        assert.equal(
          (await navigation(source)).flatMap((host) => host.sessions).length,
          1,
          "terminal recipients stay out of navigation",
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
                answer.text.startsWith("Faux proof answer ") &&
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
        const denied = `M6-MANUAL-NOT-DELIVERED-${randomUUID()}`;
        manual.enter(`/m6-send ${denied}`);
        await untilClause(
          "manual Pi refuses outbound mesh chat after withdrawal",
          () => manual.screen().includes("M6 outbound disabled by opt-out"),
        );
        const local = `M6-MANUAL-LOCAL-${randomUUID()}`;
        manual.enter(`/m6-local ${local}`);
        await untilClause(
          "withdrawn manual Pi displays a fresh local conversation entry",
          () =>
            manual
              .screen()
              .split("\n")
              .some((line) => line.trim() === local),
        );
        assert.doesNotMatch(
          JSON.stringify(await readEntries()),
          new RegExp(denied),
          "no withdrawn manual chat reached the still-live Roam destination",
        );
      }

      const reverse = ({ id, text }) =>
        dest((panel, ctx) => panel.send({ peer: a.peer.id, id, text }, ctx));
      const [sourceRow] = await dest((panel, ctx) => panel.list({}, ctx));
      assert.equal(
        sourceRow?.peer,
        a.peer.id,
        "live destination can find the opted-in source",
      );
      const offer = async (text) =>
        assert.match(
          await src((panel, ctx) =>
            panel.send(
              { peer: b.peer.id, id: remote.id, text, offer: true },
              ctx,
            ),
          ),
          /^accepted by Roam/,
        );
      const replies = () => dest((panel, ctx) => panel.replies({}, ctx));
      const reply = (selection) =>
        dest((panel, ctx) =>
          panel.reply(
            { selection, text: "Reverse mesh positive control" },
            ctx,
          ),
        );
      assert.deepEqual(
        await replies(),
        [],
        "ordinary chat carries no return address",
      );
      await offer("One explicit return requested");
      const [first] = await replies();
      assert.equal(
        first?.peer,
        a.peer.id,
        "return selection belongs to verified source host",
      );
      assert.ok(
        first.name.includes(source.session),
        "return selection identifies the exact source",
      );
      await offer("Leave this request open for withdrawal");
      const two = await replies();
      assert.equal(
        two.length,
        2,
        "simultaneous inputs have independent selections",
      );
      const stale = two.find((row) => row.id !== first.id);
      assert.deepEqual(
        await source.roam.workers(c),
        {},
        "no automatic reply or wake during address resolution",
      );
      assert.match(await reply(first.id), /^accepted by Roam/);
      await assert.rejects(
        reply(first.id),
        /selection|expired|already/i,
        "consumed reply selection cannot send twice",
      );
      assert.deepEqual(
        await src((panel, ctx) => panel.replies({}, ctx)),
        [],
        "reply never invites an automatic return",
      );
      const control = (side, use) =>
        side.roam.host.root(
          async (ctx) =>
            use(await ctx.get(SessionControl, { session: side.session }), ctx),
          c,
        );
      const hasAnswer = (side, author) =>
        control(side, async (route, ctx) =>
          (await route.answer({ entries: 10 }, ctx)).answers.some(
            (entry) => entry.author?.name === author,
          ),
        );
      await untilClause(
        "reverse mesh chat reaches the source before withdrawal",
        () => hasAnswer(source, `Mesh peer claim ${b.peer.id}`),
      );
      assert.equal(
        await src((panel, ctx) => panel.participate({ enabled: false }, ctx)),
        false,
      );
      assert.deepEqual(
        await replies(),
        [],
        "withdrawn source has no reply address",
      );
      await assert.rejects(
        reply(stale.id),
        /unavailable|unknown|refused/i,
        "a pending selection must not follow withdrawal",
      );
      assert.equal(
        await dest((panel, ctx) => panel.status({}, ctx)),
        true,
        "destination stays opted in during source withdrawal",
      );
      assert.deepEqual(
        await dest((panel, ctx) => panel.list({}, ctx)),
        [],
        "live destination no longer discovers the withdrawn source",
      );
      assert.equal(
        await reverse({ id: sourceRow.id, text: "Withdrawn source inbound" }),
        "refused",
        "withdrawn source refuses inbound chat from live destination",
      );
      await assert.rejects(
        send("Opted-out source"),
        /mesh chat is unavailable/i,
        "withdrawal disables outbound chat while the destination is live",
      );
      await assert.rejects(
        navigation(source),
        /not active|forbidden/i,
        "withdrawal disables navigation",
      );
      const local = `M6-local-${randomUUID()}`;
      await ownerFeed(source, (feed, ctx) =>
        withTicks(feed, "send").submit(
          {
            parts: [local],
            requestId: local,
            whenBusy: "followUp",
          },
          ctx,
        ),
      );
      await untilClause(
        "withdrawn Roam source completes a fresh local owner turn",
        async () =>
          (
            await control(source, (route, ctx) =>
              route.answer({ entries: 10 }, ctx),
            )
          ).answers.some(
            (entry) =>
              entry.text === "Faux proof answer 2" &&
              entry.author?.person === source.admin.person,
          ),
      );
      const sourceHistory = JSON.stringify(await readEntries(source));
      assert.match(
        sourceHistory,
        new RegExp(local),
        "local owner input reaches the withdrawn source history",
      );
      assert.doesNotMatch(
        sourceHistory,
        /Withdrawn source inbound/,
        "refused inbound chat stays out of the withdrawn source history",
      );
      assert.doesNotMatch(
        JSON.stringify(await readEntries()),
        /Opted-out source/,
        "no withdrawn source chat reached the live destination",
      );
      assert.equal(
        await src((panel, ctx) => panel.participate({ enabled: true }, ctx)),
        true,
        "source re-exports for the destination stop and offline checks",
      );

      assert.deepEqual(
        (await navigation(source)).filter((h) => h.peer === b.peer.id),
        expectedNav,
        "re-export preserves stable destination identity",
      );
      await assert.rejects(
        reply(stale.id),
        /unavailable|unknown|refused/i,
        "a pending selection must not follow re-export",
      );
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
      (await destination.runner()).retry(destination.session);
      const { before: beforeWithdrawal } = await overlap(
        "withdrawal during admitted idle overlap",
        stockAnswer,
        () => send("Should not restart a withdrawn worker"),
        async () =>
          assert.equal(
            await dest((panel, ctx) =>
              panel.participate({ enabled: false }, ctx),
            ),
            false,
          ),
      );
      await untilClause(
        "withdrawn worker finishes retiring",
        async () => !(await workerState()),
      );
      assert.equal(
        destination.starts.length,
        beforeWithdrawal,
        "withdrawal during retirement prevents a replacement worker",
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
      await assertSameSessions(
        "presence and chat leave both Roam session inventories unchanged",
      );
      assert.deepEqual(
        b.jobs.list().map((job) => [job.id, job.state]),
        [[jobId, "running"]],
        "presence and chat leave the existing mesh job running without replacement jobs",
      );
      assert.deepEqual(
        b.jobActions,
        jobCheckpoint,
        "presence and admitted chat invoke no job start, steer, abort or stop",
      );
      assert.deepEqual(
        a.jobActions,
        [],
        "source mesh operations create no local jobs",
      );
      if (terminal)
        assert.deepEqual(
          terminal.jobActions,
          [],
          "manual terminal presence and chat create no mesh job",
        );
      assert.equal(
        (await rpc(a, b, "process.stop", { job_id: jobId })).state,
        "exited",
        "explicit control can stop the same surviving job as a positive control",
      );
      assert.deepEqual(b.jobActions, [...jobCheckpoint, "stop"]);
      assert.deepEqual(destination.roam.errors, []);
      assert.deepEqual(
        (await navigation(source)).find((h) => h.peer === b.peer.id),
        { peer: b.peer.id, available: true, sessions: [] },
        "withdrawal drops links on a live peer",
      );
      await destination.roam.close(c);
      await b.stop();
      assert.deepEqual(
        (await navigation(source)).find((h) => h.peer === b.peer.id),
        { peer: b.peer.id, available: false, sessions: [] },
        "offline peer has no cached link or error details",
      );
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
      assert.deepEqual(source.roam.errors, []);
    } finally {
      for (const close of closers.reverse()) await close();
      await rm(base, { recursive: true, force: true, maxRetries: 3 });
    }
  },
);

test(
  "packaged plugin survives reload and restart without restoring participation; removal keeps the session",
  { skip: !process.env.M6_PACKAGED },
  async () => {
    const base = await mkdtemp(join(tmpdir(), "pk."));
    const closers = [];
    try {
      const agent = await import(pathToFileURL(process.env.M6_AGENT_MODULE));
      const tls = await transport(base);
      const swarmKey = randomBytes(32);
      const primaryDir = join(base, "primary");
      await mkdir(primaryDir);
      const primary = await startBroker(agent, primaryDir, closers, "primary");
      const me = await machine(
        agent,
        swarmKey,
        "p",
        base,
        closers,
        await tls("p"),
        false,
        primary.socket,
      );
      const data = join(base, "data");
      const installed = join(data, "plugins", "mesh.federation");
      await cp(process.env.M6_PLUGIN_ROOT, installed, { recursive: true });
      const side = await fixture(closers, data);
      await setConfig(me, { peer: { id: randomUUID() }, port: 12345 }, side);
      const { MeshPanel, MeshOverseer } = await import(
        pathToFileURL(join(process.env.M6_PLUGIN_ROOT, "own.ts"))
      );
      let server = side.roam;
      closers.push(() => server.close(c));
      const { attemptsForOrigin } = await import(
        pathToFileURL(join(process.env.M6_PLUGIN_ROOT, "attempts.ts"))
      );
      async function snapshot(session = side.session, input = {}) {
        const client = await server.client(side.admin, c);
        return client.root(
          async (ctx) =>
            (await ctx.get(MeshOverseer, { session })).snapshot(input, ctx),
          withAbortSignal(AbortSignal.timeout(3000), c),
        );
      }
      const second = await side.anotherSession();
      const otherMain = (await snapshot(second)).main;
      await server.host.root(async (ctx) => {
        const store = attemptsForOrigin(ctx, async () => ({
          originSessionId: second,
          conversationId: otherMain,
        }));
        for (let i = 0; i < 51; i++)
          await store.create({
            requestId: randomUUID(),
            peerId: randomUUID(),
            assignment: `Other session ${i}`,
          });
      }, c);
      async function issued() {
        const { nextAttempt } = await snapshot(second);
        assert.ok(nextAttempt, "positive second session page");
        const input = { attemptPage: nextAttempt };
        assert.equal(
          (await snapshot(second, input)).attempts.length,
          1,
          "real second session cursor works",
        );
        return input;
      }
      const originalPage = await issued();
      await assert.rejects(
        snapshot(side.session, originalPage),
        /Evidence page unavailable/,
        "cannot transplant cursor to another authorized session",
      );
      const initial = await snapshot();
      assert.deepEqual(
        initial.attempts,
        [],
        "no automatic adoption of old work",
      );
      const create = async (conversationId, assignment) =>
        server.host.root(
          async (ctx) =>
            attemptsForOrigin(ctx, async () => ({
              originSessionId: side.session,
              conversationId,
            })).create({
              requestId: randomUUID(),
              peerId: randomUUID(),
              assignment,
            }),
          c,
        );
      const marker = `Scoped assignment ${randomUUID()}`;
      const { attempt } = await create(initial.main, marker);
      const { attempt: other } = await create(
        "other-conversation",
        "Never show this unrelated assignment",
      );
      const decision = randomUUID();
      for (const row of [attempt, other])
        await server.host.root(async (ctx) => {
          const store = attemptsForOrigin(ctx, async () => ({
            originSessionId: side.session,
            conversationId: row.conversationId,
          }));
          const receipt = {
            peerId: row.peerId,
            delegationId: row.delegationId,
            attemptId: row.attemptId,
            sessionId: randomUUID(),
            submissionId: randomUUID(),
          };
          await store.bind(receipt);
          for (const revision of [1, 2])
            await store.reviseOutcome({
              ...receipt,
              revision,
              outcome: { kind: "input-required", requestId: decision },
            });
        }, c);
      const assertScope = async () => {
        const report = await snapshot();
        assert.deepEqual(
          report.notifications,
          [
            {
              delegation: attempt.delegationId,
              attempt: attempt.attemptId,
              outcome: "input-required",
              decision,
              revision: 1,
              delivery: "pending",
            },
          ],
          "only the originating conversation sees its decision once, without consuming it",
        );
        assert.equal(
          report.attempts[0].decision,
          decision,
          "inline decision matches the original transition after reload",
        );
        assert.equal(
          report.attempts[0].delivery,
          "pending",
          "inline delivery remains independent of revision bumps",
        );
        assert.equal(
          report.attempts[0].revision,
          2,
          "latest observation is independent of notification revision",
        );
        assert.deepEqual(
          report.attempts.map((row) => [
            row.assignment,
            row.attempt,
            row.continuation,
          ]),
          [[marker, attempt.attemptId, "automatic"]],
          "owner view selects only the current stable conversation",
        );
      };
      await assertScope();
      async function panel(enabled) {
        const client = await server.client(side.admin, c);
        return client.root(
          async (ctx) => {
            const route = await ctx.get(MeshPanel, { session: side.session });
            return enabled === undefined
              ? route.status({}, ctx)
              : route.participate({ enabled }, ctx);
          },
          withAbortSignal(AbortSignal.timeout(3000), c),
        );
      }
      assert.equal(
        await panel(true),
        true,
        "fresh install exports on explicit request",
      );
      // A stock broker may exit five seconds after its last registration
      // closes. Listing uses a temporary sender; a health check alone does not.
      const roster = async () =>
        (
          await agent.sendSkill(
            me.peer,
            "intercom.list",
            {},
            { identity: me.identity, swarmKey, timeoutMs: 3000 },
          )
        ).sessions;
      const [original] = await roster();
      assert.equal(
        original?.roam_session_id,
        side.session,
        "both brokers initially expose the exact export",
      );
      await primary.expectIdleExit();
      assert.equal(
        await panel(),
        true,
        "secondary export is still active during primary loss",
      );
      await assert.rejects(
        roster(),
        /intercom.list refused: no live broker/,
        "loss of the primary must not return a partial roster",
      );
      const restored = await startBroker(
        agent,
        primaryDir,
        closers,
        "restored primary",
      );
      assert.deepEqual(
        (await roster()).map((row) => row.id),
        [original.id],
        "restoring the primary recovers the same secondary export",
      );
      assert.equal(
        await panel(false),
        false,
        "withdraw the last secondary export",
      );
      await Promise.all([
        restored.expectIdleExit(),
        me.broker.expectIdleExit(),
      ]);
      await assert.rejects(
        panel(true),
        /ENOENT|ECONNREFUSED|broker/i,
        "an absent secondary must not acknowledge an export",
      );
      const secondaryAgain = await startBroker(
        agent,
        me.dir,
        closers,
        "restored secondary",
      );
      const primaryAgain = await startBroker(
        agent,
        primaryDir,
        closers,
        "restored primary",
      );
      const hold = await agent.holdRoamBrokers(
        {
          available: true,
          socketPath: primaryAgain.socket,
          secondarySocketPath: secondaryAgain.socket,
        },
        () => {},
      );
      closers.push(hold.close);
      assert.equal(
        await panel(true),
        true,
        "positive control before final withdrawal",
      );
      assert.equal((await roster()).length, 1);
      assert.equal(await panel(false), false);
      await delay(11000);
      assert.deepEqual(
        await roster(),
        [],
        "two idle periods after withdrawal: both brokers answer, no transport export",
      );
      for (const path of [primaryAgain.socket, secondaryAgain.socket]) {
        const rows = await new agent.IntercomClient({
          socketPath: path,
        }).listSessions();
        assert.equal(
          rows.length,
          1,
          "ordinary stock scope sees only its listing sender",
        );
      }
      assert.equal(
        await panel(),
        false,
        "broker recovery does not restore consent",
      );
      assert.equal(
        await panel(true),
        true,
        "owner can re-export without restarting the agent",
      );
      const [fresh] = await roster();
      assert.equal(
        fresh?.roam_session_id,
        side.session,
        "re-export keeps the conversation",
      );
      assert.notEqual(
        fresh.id,
        original.id,
        "re-export invalidates the old chat endpoint",
      );
      assert.deepEqual(
        side.starts,
        [],
        "broker recovery never demands a worker",
      );
      await appendFile(
        join(installed, "server.ts"),
        "\nexport const testReload = true;\n",
      );
      await untilClause(
        "Roam detected the package edit",
        () => server.plugins.value.dirty.length > 0,
      );
      await server.apply(c);
      await assert.rejects(
        snapshot(second, originalPage),
        /Evidence page unavailable/,
        "Apply fences previous cursor",
      );
      const secondPage = await issued();
      await assertScope();
      assert.equal(await panel(), false, "reload clears participation");
      assert.equal(await panel(true), true, "reloaded plugin can export");
      server = await server.restart(c);
      await assert.rejects(
        snapshot(second, secondPage),
        /Evidence page unavailable/,
        "restart fences previous cursor",
      );
      await issued();
      await assertScope();
      assert.equal(await panel(), false, "restart clears participation");
      assert.equal(await panel(true), true, "restarted plugin can export");
      assert.equal(await panel(false), false, "withdraw before removal");
      await rm(installed, { recursive: true });
      server = await server.restart(c);
      await assert.rejects(
        panel(),
        /timeout|abort|not found|unavailable/i,
        "no provider after removal",
      );
      await server.host.root(async (ctx) => {
        const place = await ctx.get(Workspace, { workspace: side.session });
        assert.equal(
          (await until(place.info, () => true, ctx)).kind,
          SessionWorkspace.name,
          "removal preserves existing session",
        );
      }, c);
      assert.deepEqual(server.errors, []);
    } finally {
      for (const close of closers.reverse()) await close();
      await rm(base, { recursive: true, force: true });
    }
  },
);

if (process.env.MESH_READING_NAV === "1")
  test(
    "ADR 0101 Mesh navigation to passive text",
    { timeout: 60000 },
    async () => {
      const { proveNavigation } = await import("./reading-nav/trial.mjs");
      const agent = await import(pathToFileURL(process.env.M6_AGENT_MODULE));
      const { MeshPanel } = await import(
        pathToFileURL(join(process.env.M6_PLUGIN_ROOT, "own.ts"))
      );
      const base = await mkdtemp(join(tmpdir(), "m8n.")),
        closers = [],
        key = randomBytes(32);
      try {
        const tls = await transport(base);
        const a = await machine(agent, key, "a", base, closers, await tls("a"));
        const b = await machine(agent, key, "b", base, closers, await tls("b"));
        a.registry.add(b.peer);
        b.registry.add(a.peer);
        await proveNavigation({
          a,
          b,
          base,
          fixture: (extra) => fixture(closers, undefined, extra),
          setConfig,
          MeshPanel,
          untilClause,
        });
      } finally {
        for (const close of closers.reverse()) await close();
        await rm(base, { recursive: true, force: true, maxRetries: 3 });
      }
    },
  );
