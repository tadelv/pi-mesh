// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal,fetch */
import { prepare, passing } from "./check.mjs";
import { randomBytes, randomUUID } from "node:crypto";
import { env } from "node:process";
import {
  readFile,
  mkdir,
  writeFile,
  mkdtemp,
  realpath,
} from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
const mesh = await import(join(env.M7_ROOT, "packages/agent/dist/index.js"));
export async function freshAgent(t, fixture = {}) {
  const {
    id = randomUUID(),
    peerId = randomUUID(),
    key = randomBytes(32),
    nonce = randomUUID(),
  } = fixture;
  assert.match(nonce, /^[a-f0-9-]{36}$/);
  const home = await realpath(await mkdtemp(join(env.HOME, "job-"))),
    project = join(home, "project"),
    sessionsRoot = join(home, "sessions"),
    binary = join(home, "pi");
  await mkdir(project);
  await mkdir(sessionsRoot);
  await prepare(join(env.M7_ROOT, "experiments/roam"), project);
  const wrapper = `#!/bin/sh\nexport TRIAL_NONCE=${nonce}\nexec node "$TEST_PI_CLI" --no-extensions --no-skills --no-prompt-templates --no-context-files --tools run_codec -e "$TEST_EXTENSION" --provider mesh-offline --model offline "$@"\n`;
  env.TEST_EXTENSION = resolve("rpc-fixture/extension.mjs");
  await writeFile(binary, wrapper, { mode: 0o700, flag: "wx" });
  const events = [];
  let starts = 0;
  const spawn = mesh.createPiSpawner({
    workspaceRoot: project,
    piBinary: binary,
    sessionsRoot,
  });
  const spawnJob = (spec, report) => {
    assert.equal(starts, 0, "one disposable process only");
    assert.equal(spec.peerId, id);
    assert.equal(spec.originKind, "control");
    assert.equal(spec.cwd, project);
    assert.equal(spec.project, "trial");
    assert.equal(spec.interactive, true);
    assert.equal(spec.model, undefined);
    assert.equal(spec.sessionFile, undefined);
    starts++;
    return spawn(spec, {
      ...report,
      event: (event) => {
        events.push(event.type);
        report.event?.(event);
      },
    });
  };
  if (fixture.lease) {
    const { serveCodecLease } = await import(
      join(env.M7_ROOT, "packages/agent/dist/codec-lease.js")
    );
    const options = {
      ...fixture.lease,
      nonce,
      control: id,
      local: peerId,
      credential: key,
      cwd: project,
      sessionsRoot,
      runsTmp: home,
      spawn: spawnJob,
    };
    const lease = await serveCodecLease(options);
    t.after(async () =>
      assert.equal(
        await lease.close(),
        "closed",
        "dedicated job exit confirmed",
      ),
    );
    return {
      project,
      nonce,
      peerId,
      id,
      events,
      sessionsRoot,
      starts: () => starts,
      lease,
      reopen: () => serveCodecLease(options),
    };
  }
  const jobs = new mesh.JobManager({ spawnJob });
  const presence = new mesh.SessionPresence();
  const opts = {
    jobs,
    presence,
    sessionsRoot,
    workspaceRoot: project,
    runsTmp: home,
  };
  let open = true;
  const server = mesh.createAgentServer({
    ...opts,
    host: "127.0.0.1",
    port: 0,
    identity: { name: "isolated", peerId },
    swarmKey: randomBytes(32),
    skillRegistry: (
      await import(join(env.M7_ROOT, "packages/agent/dist/codec-grant.js"))
    ).codecGrant(mesh.createSkillRegistry(opts), {
      control: id,
      local: peerId,
      nonce,
      cwd: project,
      signal: AbortSignal.timeout(1050000),
    }),
    controlCredentials: [
      {
        controlId: id,
        credential: key.toString("base64"),
        pairedAt: new Date().toISOString(),
      },
    ],
    spawnPolicy: {
      enabled: true,
      source: "cli",
      allows: (who) => open && who === id,
    },
  });
  const { port } = await server.start();
  t.after(async () => {
    open = false;
    await server.stop();
    await jobs.shutdown();
  });
  if (fixture.attach) await fixture.attach(server.server);
  const { calls, call } = controller(
    { id, peerId, key },
    async (body, headers, signal) => {
      const res = await fetch(`http://127.0.0.1:${port}/`, {
        method: "POST",
        redirect: "error",
        headers,
        body,
        signal,
      });
      return res.json();
    },
  );
  return {
    call,
    project,
    nonce,
    peerId,
    id,
    events,
    calls,
    sessionsRoot,
    starts: () => starts,
    withdraw: () => {
      open = false;
    },
  };
}
export function controller({ id, peerId, key }, exchange) {
  const calls = [];
  async function call(skill, input) {
    calls.push(skill);
    const requestId = randomUUID();
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: requestId,
      method: "message/send",
      params: {
        message: {
          messageId: randomUUID(),
          role: "ROLE_USER",
          parts: [{ data: { skill, input } }],
        },
      },
    });
    const headers = mesh.signedHeaders(
      key,
      { peerId: id, name: "paired trial" },
      { method: "POST", path: "/", recipientPeerId: peerId, body },
    );
    const data = await exchange(
      body,
      { ...headers, "A2A-Version": "1.0", "content-type": "application/json" },
      AbortSignal.timeout(12000),
    );
    if (data.error) throw Error(`${skill} refused ${data.error.code}`);
    assert.equal(data.id, requestId);
    const result = (data.result.message ?? data.result.task?.status.message)
      ?.parts[0]?.data?.result;
    assert.ok(result, `${skill} needs an authenticated result`);
    return result;
  }
  return { calls, call };
}
export async function observe(probe, label) {
  for (let i = 0; i < 100; i++) {
    const value = await probe();
    if (value) return value;
    await delay(60);
  }
  throw Error(label);
}

export async function auditDestination(agent) {
  await observe(
    () => agent.events.includes("agent_settled"),
    "Pi did not settle",
  );
  const report = JSON.parse(
    await readFile(join(agent.project, "report.json"), "utf8"),
  );
  assert.equal(report.nonce, agent.nonce);
  passing(report.tap);
  for (const event of [
    "agent_start",
    "agent_end",
    "agent_settled",
    "tool_execution_start",
    "tool_execution_end",
  ])
    assert.equal(
      agent.events.filter((e) => e === event).length,
      1,
      `exactly one ${event}`,
    );
}
