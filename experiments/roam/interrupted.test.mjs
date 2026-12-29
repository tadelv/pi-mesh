// SPDX-License-Identifier: GPL-3.0-or-later
/* global process,URL */
import { performance } from "node:perf_hooks";
import { fork } from "node:child_process";
import { once } from "node:events";
import { channel } from "node:diagnostics_channel";
import { mkdir, mkdtemp, cp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import {
  BACKGROUND_CONTEXT as c,
  defineFacet,
  contribute,
} from "@earendil-works/pi-roam/v1";
import {
  TEST_MODEL_PROVIDER,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";

// Read-only fixture audit of stock 1.12.0's pending index predicate. Do not
// acquire a worker or depend on a possibly already-retired process for this.
function observed(data, session) {
  const db = new DatabaseSync(join(data, "server", "store.sqlite"), {
    readOnly: true,
  });
  try {
    const { name } = db
      .prepare("SELECT name FROM chord_tables WHERE name LIKE ?")
      .get("%:pi.sessions.agents");
    return db
      .prepare(
        `SELECT session,main,busy,pending,incarnation,seq FROM "${name.replaceAll('"', '""')}" WHERE session=?`,
      )
      .get(session);
  } finally {
    db.close();
  }
}
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code !== "ESRCH") throw e;
    return false;
  }
}

// ADR 0078. Only below the disposable root supplied to stock testServer.
async function policyFixture(dir, dataDir, paths, mode) {
  const folder = join(dir, mode + "-admin"),
    sources = join(folder, "sources"),
    name = "mesh.fence-fixture";
  await mkdir(sources, { recursive: true });
  await cp(paths.storeDir, join(sources, "mesh.federation"), {
    recursive: true,
  });
  const sharedRoot = join(folder, "shared"),
    ownerSource = join(folder, "owner-source");
  const owner = join(dataDir, "plugins", name);
  await cp(paths.dir, owner, { recursive: true });
  const inert = `// SPDX-License-Identifier: GPL-3.0-or-later
  import {defineFacet} from '@earendil-works/pi-roam/v1';export default defineFacet(()=>{});`;
  await writeFile(join(owner, "server.ts"), inert);
  for (const [path, id] of [
    [join(dataDir, "plugins", "mesh.local-probe"), "mesh.local-probe"],
    [join(sharedRoot, "mesh.shared-probe"), "mesh.shared-probe"],
    [ownerSource, "mesh.source-probe"],
  ]) {
    await mkdir(path, { recursive: true });
    await writeFile(
      join(path, "plugin.json"),
      JSON.stringify({
        name: id,
        version: "0.1.0",
        title: "Private probe",
        description: "Isolated disposable policy fixture",
      }),
    );
    await writeFile(join(path, "server.ts"), inert);
  }
  const plugin = join(sources, name);
  if (!mode.startsWith("missing")) {
    await cp(paths.dir, plugin, { recursive: true });
    if (mode === "policy-broken")
      await writeFile(
        join(plugin, "server.ts"),
        inert.replace(
          "()=>{}",
          '()=>{throw new Error("Required fixture initialization failed")}',
        ),
      );
    if (mode === "policy-control")
      await writeFile(join(plugin, "server.ts"), inert);
  }
  await writeFile(
    join(folder, "pi.json"),
    JSON.stringify({
      plugins: {
        ownFolder: mode === "policy-owner" || mode === "missing-owner",
        allowSources: mode === "policy-stage" ? [{ folder: ownerSource }] : [],
        required: [name, "mesh.federation"],
        sources: [sources],
      },
    }),
  );
  await writeFile(
    join(dataDir, "pi.json"),
    JSON.stringify({ plugins: { off: [name] } }),
  );
  let observe;
  const facet = defineFacet((host) => {
    contribute(host, "test.policy-probe.read", (self) => {
      const runtime = self.registry(ServerRuntime);
      const policy = self.follow((o, ctx) =>
        runtime.value.plugins.policy(o, ctx),
      );
      const projection = self.follow((o, ctx) =>
        runtime.value.plugins.projection(o, ctx),
      );
      observe = () => ({
        policy: policy.value,
        projection: projection.value,
        sources: runtime.value.plugins.sources,
      });
    });
  });
  return {
    options: {
      admin: { folder },
      sharedRoot,
      facets: [{ name: "test.policy-probe", facet }],
    },
    folder,
    async replace(server, keep) {
      const file = join(plugin, "server.ts");
      const source = await readFile(file, "utf8");
      assert.match(source, /No fresh attempt permit/);
      await writeFile(
        file,
        keep
          ? source.replace(
              "No fresh attempt permit",
              "Changed fixture still denies recovery",
            )
          : inert,
      );
      for (let i = 0; i < 100 && !server.plugins.value.dirty.length; i++)
        await wait(30);
      assert.ok(
        server.plugins.value.dirty.length,
        "stock server detects changed required test facet",
      );
      const result = await server.apply(c);
      assert.equal(
        result.stopped,
        undefined,
        "server rollout was not interrupted",
      );
      const step = result.steps.find((step) => step.name === "server")
        ?.hosts[0];
      assert.equal(
        step?.kind,
        "reloaded",
        "stock server really reloaded the required facet",
      );
      assert.deepEqual(
        step.report.plugins,
        { added: [], removed: [], changed: [name] },
        "only the operator test facet changed",
      );
      assert.deepEqual(step.report.failed, []);
    },
    check: async () => {
      const { policy, projection, sources } = observe();
      const origin = join(folder, "pi.json");
      assert.equal(
        policy.ownFolder.on,
        mode === "policy-owner",
        "explicit owner folder policy applied at boot",
      );
      assert.equal(policy.change.kind, "same");
      for (const id of [name, "mesh.federation"]) {
        const entry = projection.find((p) => p.plugin === id);
        assert.equal(
          entry?.switch.kind,
          "required",
          `locked ${id} even with owner-off preference`,
        );
        assert.equal(
          entry.switch.why.kind,
          "admin",
          `explicit admin requirement for ${id}`,
        );
      }
      for (const id of ["mesh.local-probe", "mesh.shared-probe"])
        assert.equal(
          projection.some((p) => p.plugin === id),
          mode === "policy-owner",
          `owner folder selection for ${id}`,
        );
      assert.equal(policy.ownFolder.origin, origin);
      if (mode.endsWith("-apply")) return;
      const req = sources.request(ownerSource, undefined);
      assert.equal(req.kind, "request");
      const result = await sources.stage(req.request, undefined, c);
      if (result.kind === "staged") await sources.discard(result, c);
      if (mode === "policy-stage")
        assert.equal(result.kind, "staged", "positive local staging control");
      else
        assert.deepEqual(
          result,
          {
            kind: "refused",
            why: `${req.label}: not allowed by device policy`,
          },
          "independent source restriction before staging",
        );
    },
  };
}

async function reopen(dir, seed, before, mode) {
  const transition =
    mode === "policy-deny-apply" || mode === "policy-inert-apply";
  const enforcing =
    transition ||
    ["closed", "policy-closed", "policy-owner", "policy-stage"].includes(mode);
  const control =
    mode === "control" ||
    mode === "policy-control" ||
    mode === "policy-inert-apply";
  const { paths, session } = seed;
  const dataDir = join(dir, mode);
  await cp(paths.dataDir, dataDir, { recursive: true });
  assert.deepEqual(
    observed(dataDir, session),
    before,
    "both stores begin at the same interrupted main",
  );
  const admin =
    mode.startsWith("policy-") || mode.startsWith("missing")
      ? await policyFixture(dir, dataDir, paths, mode)
      : undefined;
  let plugin = paths.dir;
  if (!enforcing && !admin) {
    // Same required name, either inert or throwing during facet load.
    // The original plugin and the original store are never edited or opened.
    plugin = join(dir, mode + "-plugin");
    await cp(paths.dir, plugin, { recursive: true });
    await writeFile(
      join(plugin, "server.ts"),
      `import {defineFacet} from '@earendil-works/pi-roam/v1';export default defineFacet(()=>{${mode === "broken" ? 'throw new Error("Required fixture initialization failed")' : ""}});`,
    );
  }
  // Node publishes at ChildProcess construction, before spawnargs is set.
  // Retain every child through teardown; validate our filter against the
  // observed stock worker PID, not just an empty process list after stop.
  const children = [];
  const capture = (message) => children.push(message.process);
  const events = channel("child_process");
  events.subscribe(capture);
  let worker;
  try {
    const boot = testServer(
      {
        dataDir,
        idleMs: 12000,
        ...(admin?.options ?? {}),
        plugins: [
          TEST_MODEL_PROVIDER,
          ...(admin ? [] : [plugin, paths.storeDir]),
        ],
      },
      c,
    );
    if (mode.startsWith("missing")) {
      await assert.rejects(
        boot.then((server) => server.stop(c)),
        (error) => {
          assert.equal(error.constructor.name, "RequiredRefused");
          assert.deepEqual(
            error.problems,
            [
              `mesh.fence-fixture (required by ${join(admin.folder, "pi.json")}), which isn't installed`,
            ],
            "admin requirement rejects an owner-only substitute",
          );
          return true;
        },
        "missing required fixture cannot boot",
      );
    } else if (mode === "broken" || mode === "policy-broken") {
      await assert.rejects(
        boot.then(async (server) => {
          await server.stop(c);
        }),
        (error) => {
          assert.equal(error.constructor.name, "RequiredFailed");
          assert.deepEqual(error.problems, [
            "mesh.fence-fixture failed to start, and Pi can't run without it",
          ]);
          assert.match(
            error.cause?.message,
            /Required fixture initialization failed$/,
          );
          return true;
        },
        "broken required facet must reject startup for the injected failure",
      );
    } else {
      const server = await boot;
      try {
        for (let i = 0; i < 120; i++) {
          if (
            server.errors.length ||
            observed(dataDir, session).incarnation !== before.incarnation
          )
            break;
          await wait(50);
        }
        if (admin) await admin.check();
        if (enforcing) {
          assert.equal(
            server.errors.length,
            1,
            "required fence must observe an automatic start attempt",
          );
          const [failure] = server.errors;
          assert.equal(failure.kind, "host");
          assert.equal(failure.error.kind, "resolve_failed");
          assert.equal(
            failure.error.address,
            `session|${session}`,
            "only the interrupted session was refused",
          );
          assert.equal(
            failure.error.error.message,
            "No fresh attempt permit",
            "specific fence refusal, not an unrelated startup failure",
          );
          assert.deepEqual(
            await server.workers(c),
            {},
            "no open worker after start-pass refusal",
          );
          if (transition) {
            assert.deepEqual(observed(dataDir, session), before);
            assert.deepEqual(acceptance(dataDir), acceptance(paths.dataDir));
            assert.equal(
              children.filter((child) =>
                child.spawnargs?.at(-1)?.endsWith("/pi-roam/dist/worker.js"),
              ).length,
              0,
              "no fork before required facet Apply",
            );
            await admin.replace(server, !control);
            await admin.check();
            for (
              let i = 0;
              i < 100 &&
              server.errors.length === 1 &&
              observed(dataDir, session).incarnation === before.incarnation;
              i++
            )
              await wait(40);
            assert.deepEqual(
              acceptance(dataDir),
              acceptance(paths.dataDir),
              "same accepted input after facet change",
            );
            if (control)
              assert.notEqual(
                observed(dataDir, session).incarnation,
                before.incarnation,
                "Apply alone must expose a new reporting worker on the inert control",
              );
            else {
              assert.equal(
                server.errors.length,
                2,
                "changed enforcing facet sees a fresh start pass",
              );
              const next = server.errors[1];
              assert.equal(next.kind, "host");
              assert.equal(next.error.kind, "resolve_failed");
              assert.equal(next.error.address, `session|${session}`);
              assert.equal(
                next.error.error.message,
                "Changed fixture still denies recovery",
                "the new facet, not the original, refused recovery",
              );
            }
          }
        }
        if (control) {
          assert.equal(
            server.errors.length,
            transition ? 1 : 0,
            "no unrelated failures on the matched control",
          );
          const workers = await server.workers(c);
          assert.equal(
            workers[session]?.status,
            "running",
            "the same busy store actually demands a worker without the wrap",
          );
          worker = workers[session].pid;
          const current = observed(dataDir, session);
          assert.notEqual(
            current.incarnation,
            before.incarnation,
            "new worker reported against original session",
          );
          assert.equal(current.main, before.main);
        }
      } finally {
        await server.stop(c);
      }
    }
  } finally {
    events.unsubscribe(capture);
  }
  const forks = children
    .filter((child) =>
      child.spawnargs?.at(-1)?.endsWith("/pi-roam/dist/worker.js"),
    )
    .map((child) => child.pid);
  assert.deepEqual(
    forks,
    !control ? [] : [worker],
    !control
      ? `zero stock worker forks during ${mode} boot and teardown`
      : "instrumentation saw the exact positive worker fork",
  );
  if (!control)
    assert.deepEqual(
      acceptance(dataDir),
      acceptance(paths.dataDir),
      "refusal preserves the original acceptance",
    );
  if (!control)
    assert.deepEqual(
      observed(dataDir, session),
      before,
      "refusal cannot consume or rewrite pending evidence",
    );
}

test(
  "ADR 0067 automatic start pass after interrupted disposable task",
  { timeout: 35000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "pass-"));
    const child = fork(
      new URL("./fence-fixture/interrupted.mjs", import.meta.url),
      [],
      { env: { ...process.env, TMPDIR: dir }, timeout: 12000 },
    );
    let seed;
    child.once("message", (v) => {
      seed = v;
    });
    const exit = once(child, "exit");
    child.send({ seed: true });
    assert.deepEqual(
      await exit,
      [73, null],
      "seed controller exited without server.stop",
    );
    assert.ok(seed);
    const { paths, session, conversation, worker, receipt } = seed;
    assert.equal(receipt.session_id, session);
    assert.match(receipt.submission_id, /^[1-9][0-9]*$/);
    assert.ok(Number.isInteger(worker) && worker > 1);
    for (let i = 0; i < 120 && alive(worker); i++) await wait(50);
    assert.equal(
      alive(worker),
      false,
      "original worker exited before copying the data",
    );
    t.after(() => rm(dir, { recursive: true, force: true }));
    assert.deepEqual(
      acceptance(paths.dataDir),
      [
        {
          delegation: receipt.delegation_id,
          submission: receipt.submission_id,
        },
      ],
      "interrupted data contains the exact accepted submission",
    );
    const before = observed(paths.dataDir, session);
    assert.equal(before.main, conversation);
    assert.ok(
      before.busy > 0 && before.pending === 1,
      "durable pending index includes the original busy main",
    );
    await reopen(dir, seed, before, "closed");
    await reopen(dir, seed, before, "control");
    await reopen(dir, seed, before, "broken");
    if (process.env.MESH_TRIAL_POLICY === "1") {
      for (const mode of [
        "policy-closed",
        "policy-control",
        "missing",
        "missing-owner",
        "policy-broken",
        "policy-owner",
        "policy-stage",
        "policy-deny-apply",
        "policy-inert-apply",
      ]) {
        await reopen(dir, seed, before, mode);
        t.diagnostic(
          `ADR ${mode.endsWith("-apply") ? "0082" : "0078"} ${mode} verified through teardown`,
        );
      }
    }
  },
);

function acceptance(data) {
  const db = new DatabaseSync(join(data, "server", "store.sqlite"), {
    readOnly: true,
  });
  try {
    const { name } = db
      .prepare("SELECT name FROM chord_tables WHERE name LIKE ?")
      .get("%:mesh.fence-fixture.accepted");
    return db
      .prepare(
        `SELECT delegation,submission FROM "${name.replaceAll('"', '""')}"`,
      )
      .all()
      .map((row) => ({ ...row }));
  } finally {
    db.close();
  }
}

async function unrelatedApply(server, data, session, ctx) {
  const name = "mesh.inert-apply";
  assert.equal(
    server.userRoot,
    join(data, "plugins"),
    "only the disposable provider directory",
  );
  assert.equal(server.plugins.value.set, false, "plugin set initially clean");
  const dir = join(server.userRoot, name);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "worker.ts"),
    `// SPDX-License-Identifier: GPL-3.0-or-later
  import {defineFacet} from "@earendil-works/pi-roam/v1";
  export default defineFacet(()=>{});`,
  );
  await writeFile(
    join(dir, "plugin.json"),
    JSON.stringify({
      name,
      version: "0.1.0",
      title: "Inert worker",
      description: "Disposable Apply probe",
    }),
  );
  for (let i = 0; i < 80 && !server.plugins.value.set; i++) await wait(25);
  assert.ok(server.plugins.value.set, "stock server detected an added plugin");
  const result = await server.apply(ctx);
  assert.equal(result.stopped, undefined, "Apply rollout reached the worker");
  const worker = result.steps
    .find((step) => step.name === "workers")
    ?.hosts.find((h) => h.host === session);
  assert.equal(
    worker?.kind,
    "reloaded",
    "the exact held worker must actually reload",
  );
  assert.deepEqual(
    worker.report.plugins,
    { added: [name], changed: [], removed: [] },
    "only the unrelated worker facet changed",
  );
}

test(
  "ADR 0067 retained route after scripted worker crash",
  { timeout: 15000 },
  (t) => crash(t, false),
);
test(
  "ADR 0077 retained route after unrelated worker Apply and crash",
  { timeout: 20000 },
  (t) => crash(t, true),
);
async function crash(t, apply) {
  const { makeDestination } = await import("./fence-fixture/destination.mjs");
  const { Placement } = await import("./fence-fixture/contract.ts");
  const { randomUUID } = await import("node:crypto");
  const peer = randomUUID(),
    tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
  const children = [];
  const capture = (message) => children.push(message.process);
  const events = channel("child_process");
  events.subscribe(capture);
  t.after(() => events.unsubscribe(capture));
  const dest = await makeDestination(
    t,
    { peer, destinationId: randomUUID(), ...tuple },
    ["\u0001call hold_test {}", "No resume"],
  );
  const { host } = dest,
    { session, conversation } = host;
  const receipt = await dest.place(peer, tuple, () => {});
  await host.root(async (ctx) => {
    const route = await ctx.get(Placement, { session });
    const active = () =>
      route.active(
        {
          conversation,
          attempt: tuple.attempt_id,
          submission: receipt.submission_id,
        },
        ctx,
      );
    for (let i = 0; i < 60 && !(await active()); i++) await wait(25);
    assert.equal(await active(), true);
    const [pid] = (await host.runner()).pids();
    const worker = children.find(
      (child) =>
        child.pid === pid &&
        child.spawnargs?.at(-1)?.endsWith("/pi-roam/dist/worker.js"),
    );
    assert.ok(worker, "captured the original stock worker for this session");
    assert.equal(worker.exitCode, null);
    const data = host.paths.dataDir;
    const binding = [
      { delegation: tuple.delegation_id, submission: receipt.submission_id },
    ];
    assert.deepEqual(acceptance(data), binding);
    assert.deepEqual(host.server.errors, []);
    const before = observed(data, session);
    assert.equal(before.main, conversation);
    assert.equal(before.pending, 1);
    assert.ok(before.busy > 0);
    if (apply) {
      const incarnation = host.currentWorker(session);
      assert.ok(incarnation);
      await unrelatedApply(host.server, data, session, ctx);
      assert.equal(
        host.currentWorker(session),
        incarnation,
        "Apply preserves this worker incarnation",
      );
      assert.deepEqual(
        (await host.runner()).pids(),
        [pid],
        "Apply preserves the held PID",
      );
      assert.equal(
        await active(),
        true,
        "the exact accepted submission is still held after Apply",
      );
      assert.deepEqual(acceptance(data), binding);
      assert.deepEqual(observed(data, session), before);
      assert.deepEqual(host.server.errors, []);
    }
    const exit = once(worker, "exit");
    const start = performance.now();
    assert.equal(worker.kill("SIGKILL"), true);
    assert.deepEqual(await exit, [null, "SIGKILL"]);
    // Keep this root (and its Placement reference) open. No worker calls,
    // explicit retry, re-placement or fresh demand during recovery.
    for (let i = 0; i < 80 && host.server.errors.length < 2; i++)
      await wait(40);
    assert.equal(
      host.server.errors.length,
      2,
      "both link loss and stock backoff trigger route resolution",
    );
    assert.ok(
      performance.now() - start >= 950,
      "second refusal spans the stock one-second recovery delay",
    );
    for (const failure of host.server.errors) {
      assert.equal(failure.kind, "host");
      assert.equal(failure.error.kind, "resolve_failed");
      assert.equal(failure.error.address, `session|${session}`);
      assert.equal(
        failure.error.error.message,
        "No fresh attempt permit",
        "automatic recovery hit the spent permit",
      );
    }
    assert.deepEqual(
      acceptance(data),
      binding,
      "loss preserves the exact original submission binding",
    );
    assert.deepEqual(
      observed(data, session),
      before,
      "loss preserves the interrupted busy main",
    );
  });
  assert.equal(
    await dest.observed(),
    false,
    "worker loss is not a reported outcome",
  );
  await host.server.stop(c);
  assert.deepEqual(host.starts, [session]);
  assert.deepEqual(
    children
      .filter((child) =>
        child.spawnargs?.at(-1)?.endsWith("/pi-roam/dist/worker.js"),
      )
      .map((child) => child.signalCode),
    ["SIGKILL"],
    "no replacement worker fork during recovery",
  );
}
