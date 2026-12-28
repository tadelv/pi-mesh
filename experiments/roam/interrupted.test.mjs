// SPDX-License-Identifier: GPL-3.0-or-later
/* global process,URL */
import { fork } from "node:child_process";
import { once } from "node:events";
import { channel } from "node:diagnostics_channel";
import { mkdtemp, cp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as c } from "@earendil-works/pi-roam/v1";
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

async function reopen(dir, seed, before, mode) {
  const enforcing = mode === "closed";
  const { paths, session } = seed;
  const dataDir = join(dir, mode);
  await cp(paths.dataDir, dataDir, { recursive: true });
  assert.deepEqual(
    observed(dataDir, session),
    before,
    "both stores begin at the same interrupted main",
  );
  let plugin = paths.dir;
  if (!enforcing) {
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
        plugins: [TEST_MODEL_PROVIDER, plugin, paths.storeDir],
      },
      c,
    );
    if (mode === "broken") {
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
        const workers = await server.workers(c);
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
            workers,
            {},
            "no open worker after start-pass refusal",
          );
        } else {
          assert.deepEqual(server.errors, [], "the matched control must load");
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
    mode !== "control" ? [] : [worker],
    mode !== "control"
      ? `zero stock worker forks during ${mode} boot and teardown`
      : "instrumentation saw the exact positive worker fork",
  );
  if (mode !== "control")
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
    const before = observed(paths.dataDir, session);
    assert.equal(before.main, conversation);
    assert.ok(
      before.busy > 0 && before.pending === 1,
      "durable pending index includes the original busy main",
    );
    await reopen(dir, seed, before, "closed");
    await reopen(dir, seed, before, "control");
    await reopen(dir, seed, before, "broken");
  },
);
