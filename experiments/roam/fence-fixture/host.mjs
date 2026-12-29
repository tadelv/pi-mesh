// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal, URL */
import assert from "node:assert/strict";
import { copyFile, mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  BACKGROUND_CONTEXT as c,
  ThingsList,
  idOf,
  defineFacet,
  contribute,
  sessionOf,
  until,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
  OneThing,
  makeWorkspace,
  Things,
  ServerRuntime,
  WorkerRunnerWraps,
} from "@earendil-works/pi-roam/v1/server";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
  AgentKind,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
  testServer,
  TEST_MODEL_PROVIDER,
  owner,
  testModelProvider,
  ids,
} from "@earendil-works/pi-roam/v1/testing";

import {
  fixture,
  Authority,
  Seal,
  Review,
  Progress,
  Cost,
} from "./contract.ts";
async function storeOnly(t) {
  const storeDir = await mkdtemp(join(tmpdir(), "outbox-"));
  t.after(() => rm(storeDir, { recursive: true, force: true }));
  for (const name of [
    "attempts.ts",
    "plugin.ts",
    "plugin.json",
    "package.json",
  ])
    await copyFile(
      new URL(`../mesh-plugin/${name}`, import.meta.url),
      join(storeDir, name),
    );
  await writeFile(
    join(storeDir, "server.ts"),
    `import {defineFacet} from '@earendil-works/pi-roam/v1';import {serveAttemptStore} from './attempts.ts';export default defineFacet(serveAttemptStore);`,
  );
  return storeDir;
}
export async function makeHost(
  t,
  authority,
  script,
  seal,
  {
    idleMs = 30000,
    packagedStore,
    review,
    progress,
    cost,
    inference,
    correctionModel,
    receiptView,
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "fence-"));
  let runtime;
  t.after(async () => {
    try {
      await runtime?.server.close(c);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  for (const name of [
    "server.ts",
    "contract.ts",
    "worker.ts",
    "cost.ts",
    "web.ts",
  ])
    await copyFile(new URL(`./${name}`, import.meta.url), join(dir, name));
  await writeFile(
    join(dir, "plugin.json"),
    JSON.stringify({
      name: "mesh.fence-fixture",
      title: "Isolated start fence",
      version: "0.0.1",
      description: "Deny unmatched workers in one disposable test only.",
    }),
  );
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      name: "mesh-fence-probe",
      type: "module",
      version: "0.0.1",
      peerDependencies: { "@earendil-works/pi-roam": "1.12.0" },
    }),
  );
  const storeDir = packagedStore ?? (await storeOnly(t));
  runtime = await openRuntime(
    { dir, storeDir, inference, correctionModel, receiptView },
    authority,
    seal,
    idleMs,
    review,
    progress,
    cost,
  );
  const { root, server } = runtime;
  const admin = await owner(server, c);
  const folder = await realpath(server.home);
  const project = await root(async (ctx) => {
    const things = await ctx.get(Things, {});
    return (
      await makeWorkspace(
        things,
        Project,
        {
          workspace: await things.pi({}, ctx),
          name: "One disposable project",
          by: { kind: "person", person: admin.person },
          input: { folder: ids.folder(folder) },
        },
        ctx,
      )
    ).workspace;
  });
  const custom = inference ?? correctionModel;
  const provider = custom
    ? await custom.create(server, admin, project)
    : await testModelProvider(
        server,
        {
          workspace: project,
          by: admin,
          script: script ?? ["One verified answer", "Unexpected second answer"],
        },
        c,
      );
  const machine = await root(async (ctx) =>
    until(
      (await ctx.get(OneThing, { kind: ThisDevice.name })).thing,
      (id) => !!id,
      ctx,
    ),
  );
  const session = await root(async (ctx) => {
    assert.ok(machine, "pinned test machine exists");
    return sessionOf(
      (
        await makeWorkspace(
          await ctx.get(Things, {}),
          SessionWorkspace,
          {
            workspace: project,
            name: "Disposable attempt",
            by: { kind: "plugin", plugin: fixture.name },
            input: {
              shared: false,
              location: { kind: "folder", location: { machine, folder } },
              model: {
                provider,
                model: ids.model(inference ? "gemma4:12b" : "faux-1"),
                thinking: "off",
              },
            },
          },
          ctx,
        )
      ).workspace,
    );
  });
  const inspect = inspectSession(session);
  const { main: conversation } = await root(inspect);
  return {
    ...runtime,
    get server() {
      return runtime.server;
    },
    session,
    conversation,
    project,
    machine,
    folder,
    provider,
    inference: !!inference,
    inspect,
    paths: { dir, storeDir, dataDir: server.dataDir },
  };
}

// Only the parent-owned disposable tree. No workspace creation, model setup,
// seal contribution or rearming a claim when reopening a stopped store.
export async function reopenHost(
  t,
  { paths, session, conversation, project, machine, folder, provider },
  authority = async () => "denied",
  onOpened,
) {
  const runtime = await openRuntime(paths, authority);
  t.after(() => runtime.server.stop(c));
  onOpened?.(runtime.server);
  return {
    root: runtime.root,
    starts: runtime.starts,
    runner: runtime.runner,
    session,
    conversation,
    project,
    machine,
    folder,
    provider,
    inspect: inspectSession(session),
  };
}
export async function sessionAgent(session, ctx) {
  const things = await ctx.get(ThingsList, {
    workspace: session,
    kind: AgentKind.name,
    from: "",
  });
  const { rows } = await until(
    things.list,
    (list) => list.rows.length > 0,
    ctx,
  );
  assert.equal(rows.length, 1);
  return ctx.get(AgentKind.contract, {
    workspace: session,
    thing: idOf(AgentKind, rows[0]),
  });
}

// ADR 0070. Folded state changes, not a journal. Only an observed busy
// main followed by that same main idle can release the bounded waiter.
export async function busyEdge(watch, main, attached) {
  const state = (value) =>
    value.rows.find((r) => r.conversation === main)?.run.kind;
  try {
    if (state(watch.value) !== "busy") return false;
    const edge = Promise.withResolvers();
    watch.start(async (frame) => {
      if (frame.kind !== "value" || frame.retired) return edge.resolve(false);
      const current = state(frame.value);
      if (current !== "busy") edge.resolve(current === "idle");
    });
    attached?.();
    return await Promise.race([edge.promise, watch.closed.then(() => false)]);
  } finally {
    await watch.stop();
  }
}

export async function waitForIdle(host, scope, worker, signal, attached) {
  const { originSessionId: session, conversationId: main } = scope;
  const current = () =>
    !signal.aborted && worker && host.currentWorker(session) === worker;
  if (session !== host.session || main !== host.conversation || !current())
    return false;
  return host.server.host.root(
    async (ctx) => {
      const agent = await sessionAgent(session, ctx);
      if ((await until(agent.main, () => true, ctx)) !== main || !current())
        return false;
      const idle = await busyEdge(
        await agent.conversations.watch(ctx),
        main,
        attached,
      );
      return (
        idle && current() && (await until(agent.main, () => true, ctx)) === main
      );
    },
    withAbortSignal(signal, c),
  );
}

export function inspectSession(session) {
  const inspect = async (ctx) => {
    const agent = await sessionAgent(session, ctx);
    const main = await until(agent.main, (value) => value !== null, ctx);
    const location = await until(agent.location, () => true, ctx);
    const model = await until(agent.model, () => true, ctx);
    const { rows: conversations } = await until(
      agent.conversations,
      () => true,
      ctx,
    );
    const turn = conversations.find((row) => row.conversation === main)?.run
      .kind;
    return { main, location, model, turn };
  };
  return inspect;
}
async function openRuntime(
  { dir, storeDir, dataDir, inference, correctionModel, receiptView },
  authority,
  seal,
  idleMs = 30000,
  review,
  progress,
  cost,
) {
  let server;
  let runner;
  const starts = [];
  let currentWorker;
  let failStop = false;
  const facet = defineFacet((host) => {
    host.serve(Cost, {
      compose: (items) => (items.length === 1 ? items[0].value : undefined),
    });
    host.serve(Progress, {
      compose: (items) => (items.length === 1 ? items[0].value : undefined),
    });
    host.serve(Review, {
      compose: (items) => (items.length === 1 ? items[0].value : undefined),
    });
    host.serve(Seal, {
      compose: (items) => (items.length === 1 ? items[0].value : undefined),
    });
    host.serve(Authority, () => ({ check: async (ref) => authority(ref) }));
    contribute(host, "test.fence-probe.runtime", (self) => {
      const runtime = self.registry(ServerRuntime);
      currentWorker = (session) => runtime.value.currentWorker(session);
      runner = () => runtime.value.runner(c);
      if (cost) self.contribute(Cost, cost);
      if (progress) self.contribute(Progress, progress);
      if (review) self.contribute(Review, review);
      if (seal) self.contribute(Seal, seal);
      self.contribute(WorkerRunnerWraps, (inner) => ({
        start: async (address, context) => {
          const worker = await inner.start(address, context);
          starts.push(address.params.session);
          return worker;
        },
        stop: async (session) => {
          if (failStop) throw Error("Simulated runner stop failure");
          return inner.stop(session);
        },
        retry: inner.retry.bind(inner),
        remove: inner.remove.bind(inner),
        stored: inner.stored.bind(inner),
        state: inner.state.bind(inner),
        pids: inner.pids.bind(inner),
        reload: inner.reload.bind(inner),
      }));
    });
  });
  server = await testServer(
    {
      ...(dataDir ? { dataDir } : {}),
      facets: [
        { name: "test.fence-probe", facet },
        ...(receiptView ? [receiptView.facet] : []),
      ],
      plugins: [
        inference?.plugin ?? correctionModel?.plugin ?? TEST_MODEL_PROVIDER,
        dir,
        storeDir,
        ...(receiptView ? [receiptView.dir] : []),
      ],
      ...(inference ? { leaveOut: inference.leaveOut, recording: "none" } : {}),
      idleMs,
    },
    c,
  );
  const root = (fn) =>
    server.host.root(fn, withAbortSignal(AbortSignal.timeout(6000), c));
  return {
    get server() {
      return server;
    },
    root,
    currentWorker: (session) => currentWorker(session),
    simulateStopFailure: (value) => {
      failStop = value;
    },
    starts,
    runner: () => runner(),
    restart: async () => {
      server = await server.restart(c);
    },
  };
}
