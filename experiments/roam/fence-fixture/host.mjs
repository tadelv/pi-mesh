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

import { fixture, Authority, Seal } from "./contract.ts";
export async function makeHost(t, authority, script, seal) {
  const dir = await mkdtemp(join(tmpdir(), "fence-"));
  let server;
  t.after(async () => {
    try {
      await server?.close(c);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  for (const name of ["server.ts", "contract.ts", "worker.ts"])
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
  let runner;
  const starts = [];
  let failStop = false;
  const facet = defineFacet((host) => {
    host.serve(Seal, {
      compose: (items) => (items.length === 1 ? items[0].value : undefined),
    });
    host.serve(Authority, () => ({ check: async (ref) => authority(ref) }));
    contribute(host, "test.fence-probe.runtime", (self) => {
      const runtime = self.registry(ServerRuntime);
      runner = () => runtime.value.runner(c);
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
  server = await testServer(
    {
      facets: [{ name: "test.fence-probe", facet }],
      plugins: [TEST_MODEL_PROVIDER, dir, storeDir],
      idleMs: 30000,
    },
    c,
  );
  const root = (fn) =>
    server.host.root(fn, withAbortSignal(AbortSignal.timeout(6000), c));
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
  const provider = await testModelProvider(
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
                model: ids.model("faux-1"),
                thinking: "off",
              },
            },
          },
          ctx,
        )
      ).workspace,
    );
  });
  const inspect = async (ctx) => {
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
    const agent = await ctx.get(AgentKind.contract, {
      workspace: session,
      thing: idOf(AgentKind, rows[0]),
    });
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
  const { main: conversation } = await root(inspect);
  return {
    get server() {
      return server;
    },
    root,
    simulateStopFailure: (value) => {
      failStop = value;
    },
    starts,
    runner: () => runner(),
    session,
    conversation,
    project,
    machine,
    folder,
    provider,
    inspect,
    restart: async () => {
      server = await server.restart(c);
    },
  };
}
