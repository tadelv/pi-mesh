// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  mkdtemp,
  realpath,
  mkdir,
  symlink,
  rm,
  readFile,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import process from "node:process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import test from "node:test";
import {
  makeRoamPki,
  tempLoopbackPort,
} from "../../packages/agent/test/roam-tls-fixture.ts";
import { passing } from "../../experiments/roam/rpc-fixture/check.mjs";
const dir = resolve(process.env.CODEC_RELEASE);
const { codecClient } = await import(join(dir, "origin.mjs"));
test(
  "installed bundle: paired pinned check, stop and refuse to rearm",
  { timeout: 30000 },
  async (t) => {
    const home = await realpath(
      await mkdtemp(join(tmpdir(), "codec-installed-")),
    );
    t.after(() => rm(home, { recursive: true, force: true }));
    const state = join(home, ".local/share/pi-mesh-m8/state");
    await mkdir(join(state, "spent"), { mode: 0o700, recursive: true });
    const install = ".pi/agent/install/releases";
    await mkdir(join(home, install), { recursive: true });
    await symlink(
      join(process.env.HOME, install, "1.12.0"),
      join(home, install, "1.12.0"),
    );
    const { agent, client, ca } = await makeRoamPki(home);
    const host = "127.0.0.1";
    const grant = {
      nonce: randomUUID(),
      local: randomUUID(),
      control: randomUUID(),
      credential: randomBytes(32).toString("hex"),
      expires: Date.now() + 25000,
      listen: {
        host,
        port: await tempLoopbackPort(),
        fingerprint256: agent.fingerprint256,
      },
      client: { host, fingerprint256: client.fingerprint256 },
    };
    const start = () => {
      const child = spawn(join(dir, "launch"), [], {
        env: { HOME: home, PATH: "/usr/bin:/bin" },
        stdio: ["pipe", "pipe", "inherit"],
      });
      const exit = once(child, "exit");
      const lines = createInterface({ input: child.stdout })[
        Symbol.asyncIterator
      ]();
      t.after(async () => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM");
          await exit;
        }
      });
      child.stdin.end(
        JSON.stringify({
          ...grant,
          tls: {
            ca: String(ca),
            cert: String(agent.cert),
            key: String(agent.key),
          },
        }),
      );
      return {
        child,
        exit,
        read: async () => JSON.parse((await lines.next()).value),
      };
    };
    const service = start();
    const ready = await service.read();
    assert.equal(ready.state, "ready");
    assert.equal(ready.nonce, grant.nonce);
    assert.ok(ready.cwd.startsWith(state + "/job-"));
    const options = {
      ...grant,
      tls: { ca, cert: client.cert, key: client.key },
    };
    const signal = AbortSignal.timeout(20000);
    const call = codecClient(options, signal);
    await assert.rejects(
      codecClient(
        {
          ...options,
          listen: { ...grant.listen, fingerprint256: client.fingerprint256 },
        },
        signal,
      )("process.list", {}),
      /Wrong codec destination/,
    );
    assert.deepEqual(await call("process.list", {}), { jobs: [] });
    const { job_id } = await call("process.spawn", {
      cwd: ready.cwd,
      project: "trial",
      interactive: true,
      prompt: `Run codec suite 5425334 · ${grant.nonce}`,
    });
    async function until(fn) {
      for (let i = 0; i < 80; i++) {
        const value = await fn();
        if (value) return value;
        await delay(60);
      }
      assert.fail("expected a positive RPC observation");
    }
    const question = await until(
      async () => (await call("session.decisions", { job_id })).decisions[0],
    );
    assert.equal(question.message, grant.nonce);
    assert.equal(
      (
        await call("session.enqueue", {
          job_id,
          mode: "steer",
          message: `Include pass and skip counts · ${grant.nonce}`,
        })
      ).disposition,
      "queued",
    );
    await call("session.decision.respond", {
      job_id,
      handle: question.handle,
      answer: { kind: "confirm", value: true },
    });
    await until(async () => !(await call("session.queue", { job_id })).busy);
    const report = JSON.parse(
      await readFile(join(ready.cwd, "report.json"), "utf8"),
    );
    assert.equal(report.nonce, grant.nonce);
    passing(report.tap);
    assert.equal((await call("process.stop", { job_id })).state, "exited");
    service.child.kill("SIGTERM");
    assert.equal((await service.read()).state, "closed");
    assert.equal((await service.exit)[0], 0);
    assert.equal((await start().exit)[0], 1, "spent grant cannot restart");
  },
);
