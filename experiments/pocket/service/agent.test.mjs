// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { sessionDirectory } from "../../../packages/agent/dist/index.js";
import {
  callAgent,
  streamAgent,
} from "../../../packages/control-plane/dist/client.js";

const runner = join(import.meta.dirname, "agent.mjs");
const host = "127.0.0.1";
const save = (path, value) =>
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });

async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pocket-node-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const probe = createServer().listen(0, host);
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const config = {
    name: "Fixture",
    peerId: randomUUID(),
    port,
    workspaceRoot: join(root, "workspace"),
    sessionsRoot: join(root, "sessions"),
    piBinary: join(root, "pi.mjs"),
    credentialsPath: join(root, "credentials.json"),
    controlId: "aaaaaaaa-1111-4111-8111-111111111111",
    stateDir: join(root, "state"),
  };
  for (const dir of [
    config.workspaceRoot,
    config.sessionsRoot,
    config.stateDir,
  ])
    mkdirSync(dir, { mode: 0o700 });
  const stub = new URL(
    "../../../packages/agent/test/fixtures/rpc-stub.mjs",
    import.meta.url,
  );
  writeFileSync(
    config.piBinary,
    `#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
import { writeFileSync } from 'node:fs';
process.env.PI_RPC_STUB_MODE = 'env';
process.stdin.on('end', () => writeFileSync('ended', String(process.pid)));
writeFileSync('started', JSON.stringify([process.env.HOME, process.env.PI_CODING_AGENT_DIR, ...process.argv.slice(2)]));
await import(${JSON.stringify(stub.href)});
`,
    { mode: 0o700 },
  );
  const file = join(root, "config.json");
  const entry = {
    controlId: config.controlId,
    credential: randomBytes(32).toString("base64"),
    pairedAt: new Date().toISOString(),
  };
  save(config.credentialsPath, { credentials: [entry] });
  save(file, config);
  const env = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: root,
    PI_MESH_WORKSPACE: root,
    PI_MESH_PI_BINARY: "/missing",
    PI_MESH_ALLOW_SPAWN: "*",
    PI_MESH_PORT: "0",
  };
  return { file, env, config, entry };
}

test("refuses unsafe startup before listening, without disclosing configuration or credentials", async (t) => {
  const { file, env, config, entry } = await fixture(t);
  function refuse(label, arg = file) {
    const result = spawnSync(process.execPath, [runner, arg], {
      cwd: dirname(file),
      env,
      timeout: 5000,
      encoding: "utf8",
    });
    assert.equal(result.status, 1, label);
    assert.equal(result.stdout, "", label);
    assert.equal(result.stderr, "Pocket agent configuration failed\n", label);
  }
  refuse("absolute config required", "config.json");
  chmodSync(file, 0o644);
  refuse("private config required");
  chmodSync(file, 0o600);
  const first = { name: "Projects", path: config.workspaceRoot };
  const nested = join(first.path, "nested");
  mkdirSync(nested);
  const alias = `${first.path}-link`;
  symlinkSync(first.path, alias);
  for (const change of [
    { host: "0.0.0.0" },
    { port: 0 },
    ...[0, -1, 65, 1.5, "10", null, true].map((maxJobs) => ({ maxJobs })),
    { controlId: "*" },
    { stateDir: undefined },
    { workspaceRoot: "relative" },
    { workspaceRoot: undefined },
    { workspaces: [first] },
    ...[
      null,
      [],
      first,
      [null],
      [{ ...first, name: " " }],
      [{ ...first, path: "" }],
      [{ ...first, path: "relative" }],
      [{ ...first, path: `${first.path}-missing` }],
      [{ ...first, path: file }],
      [{ ...first, extra: true }],
      [first, { ...first, path: config.sessionsRoot }],
      [first, { name: "Alias", path: alias }],
      [first, { name: "Same", path: first.path }],
      [first, { name: "Nested", path: nested }],
      [{ name: "Nested", path: nested }, first],
    ].map((workspaces) => ({ workspaceRoot: undefined, workspaces })),
    { piBinary: "/missing" },
    { credentialsPath: `${file}.missing` },
  ]) {
    save(file, { ...config, ...change });
    refuse(`reject ${JSON.stringify(change)}`);
  }
  save(file, config);
  chmodSync(config.credentialsPath, 0o640);
  refuse("private credential required");
  chmodSync(config.credentialsPath, 0o600);
  for (const credentials of [
    [],
    [entry, entry],
    [{ ...entry, controlId: randomUUID() }],
    [{ ...entry, credential: "YQ==" }],
  ]) {
    save(config.credentialsPath, { credentials });
    refuse("exactly one matching 32-byte credential required");
  }
  writeFileSync(config.credentialsPath, entry.credential);
  refuse("malformed secret file redacted");
  save(config.credentialsPath, { credentials: [entry] });
  symlinkSync(config.credentialsPath, `${file}.link`);
  save(file, { ...config, credentialsPath: `${file}.link` });
  refuse("credential symlink rejected");
});

async function startService(t, maxJobs, setup) {
  const { file, env, config, entry } = setup ?? (await fixture(t));
  if (maxJobs !== undefined) save(file, { ...config, maxJobs });
  const { port, peerId, controlId } = config;
  const child = spawn(process.execPath, [runner, file], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const closed = once(child, "close");
  let output = "";
  for (const pipe of [child.stdout, child.stderr])
    pipe.on("data", (data) => {
      output += data;
    });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGTERM");
    await closed;
  });
  await Promise.race([once(child.stdout, "data"), closed]);
  assert.equal(
    output,
    `Pocket agent ready on ${host}:${port}\n`,
    config.workspaces
      ? "startup with named workspaces"
      : `startup with maxJobs ${maxJobs ?? "omitted"}`,
  );
  const target = { host, port, peerId, credential: entry.credential };
  const options = { controlId, redirect: "error" };
  const call = (skill, input = {}) => callAgent(target, skill, input, options);
  return {
    child,
    closed,
    output: () => output,
    call,
    config,
    entry,
    target,
    options,
  };
}

// Opt in only on a trusted node. The wrapper supplies the real Pi installation;
// the service, workspace, credentials and session log are disposable.
if (process.env.POCKET_TEST_PI_BINARY) {
  test(
    "managed Pi reports the node's subagent profiles over the signed live stream",
    { timeout: 50000 },
    async (t) => {
      const setup = await fixture(t);
      setup.config.piBinary = process.env.POCKET_TEST_PI_BINARY;
      const { call, config, target, options } = await startService(t, 1, setup);
      const expected = process.env.POCKET_TEST_PROFILES?.split(",") ?? [
        "scout",
      ];
      options.timeoutMs = 30000;
      const cwd = config.workspaceRoot;
      const { job_id, session_id } = await call("process.spawn", {
        project: cwd,
        cwd,
        interactive: true,
      });
      try {
        const { commands } = await call("session.commands", { job_id });
        assert.ok(
          commands.some(
            (c) => c.name === "subagents-models" && c.source === "extension",
          ),
          "pi-subagents must register the diagnostic before sending slash text",
        );
        await call("session.steer", { job_id, message: "/subagents-models" });
        // The service replays recent live frames, including a fast local reply.
        for await (const frame of streamAgent(
          target,
          "session.stream",
          { id: session_id },
          options,
          AbortSignal.timeout(10000),
        )) {
          if (frame.kind !== "message") continue;
          const event = frame.value;
          assert.equal(
            event.source,
            "live",
            "a saved transcript is not a running extension",
          );
          if (
            event.type !== "message_end" ||
            event.message?.customType !== "subagent-slash-result"
          )
            continue;
          const result = event.message.details?.result;
          if (result?.details?.progress?.some((p) => p.status === "running"))
            continue;
          assert.equal(
            result?.details?.mode,
            "management",
            "subagent inventory failed; check the node's Pi settings",
          );
          assert.equal(result.isError, false);
          const lines = event.message.content.split("\n");
          for (const name of expected)
            assert.ok(
              lines.includes(name),
              `managed Pi did not discover profile: ${name}`,
            );
          return;
        }
        assert.fail("no live subagent model inventory for the managed job");
      } finally {
        await call("process.stop", { job_id });
      }
    },
  );
}

test("signed named roots: interactive start and both resumes use the selected root until revoked", async (t) => {
  const setup = await fixture(t);
  const { config, file } = setup;
  const first = { name: "Projects", path: config.workspaceRoot };
  const second = { name: "Second collection", path: `${first.path}-other` };
  mkdirSync(second.path);
  const source = `${second.path}-link`;
  symlinkSync(second.path, source);
  delete config.workspaceRoot;
  config.workspaces = [first, { ...second, path: source }];
  save(file, config);
  const { call, child, closed } = await startService(t, undefined, setup);
  assert.deepEqual(await call("workspace.list"), {
    directories: [first, second],
  });
  const cwd = join(second.path, "demo");
  assert.deepEqual(
    await call("workspace.create", { parent: second.path, name: "demo" }),
    {
      directory: { name: "demo", path: cwd },
    },
  );
  const start = { project: "demo", cwd, interactive: true };
  const job = await call("process.spawn", start);
  const args = () => JSON.parse(readFileSync(join(cwd, "started"), "utf8"));
  const directory = sessionDirectory(cwd, config.sessionsRoot);
  assert.equal(args()[args().indexOf("--session-dir") + 1], directory);
  await call("process.stop", { job_id: job.job_id });
  mkdirSync(directory, { recursive: true });
  const saved = join(directory, `${job.session_id}.jsonl`);
  const timestamp = new Date().toISOString();
  writeFileSync(
    saved,
    [
      JSON.stringify({
        type: "session",
        version: 3,
        id: job.session_id,
        timestamp,
        cwd,
      }),
      JSON.stringify({
        type: "message",
        id: "00000001",
        parentId: null,
        timestamp,
        message: { role: "user", content: "hi", timestamp: Date.now() },
      }),
      "",
    ].join("\n"),
  );
  const resume = (interactive) =>
    call("session.resume", {
      session_id: job.session_id,
      acknowledge_concurrent_writers: true,
      interactive,
    });
  config.workspaces = [first];
  save(file, config);
  for (const interactive of [true, false]) {
    rmSync(join(cwd, "started"));
    const resumed = await resume(interactive);
    assert.equal(resumed.session_id, job.session_id);
    assert.notEqual(resumed.job_id, job.job_id);
    assert.equal(args()[args().indexOf("--session") + 1], saved);
    await call("process.stop", { job_id: resumed.job_id });
  }
  rmSync(source);
  symlinkSync(first.path, source);
  for (const interactive of [true, false]) {
    await assert.rejects(
      resume(interactive),
      { code: -32102 },
      "redirected root cannot resume",
    );
  }
  await assert.rejects(call("process.spawn", start), { code: -32102 });
  await assert.rejects(call("workspace.list", { path: cwd }), { code: -32102 });
  child.kill("SIGTERM");
  assert.deepEqual(await closed, [0, null]);
  const restarted = await startService(t, undefined, setup);
  assert.deepEqual(await restarted.call("workspace.list"), {
    directories: [first],
  });
  await assert.rejects(
    restarted.call("workspace.create", { parent: cwd, name: "no" }),
    { code: -32102 },
  );
  await assert.rejects(restarted.call("process.spawn", start), {
    code: -32102,
  });
  await assert.rejects(
    restarted.call("session.resume", {
      session_id: job.session_id,
      acknowledge_concurrent_writers: true,
      interactive: true,
    }),
    { code: -32102 },
  );
  assert.deepEqual(readdirSync(first.path), []);
});

for (const maxJobs of [undefined, 1, 64]) {
  test(
    `signed spawn capacity with maxJobs ${maxJobs ?? "omitted"}`,
    { timeout: 85000 },
    async (t) => {
      const { call, config } = await startService(t, maxJobs);
      const start = () =>
        call("process.spawn", {
          project: "capacity",
          cwd: config.workspaceRoot,
          interactive: true,
        });
      const first = await start();
      if (maxJobs === 1) {
        await assert.rejects(
          start(),
          { code: -32104 },
          "configured capacity blocks a second job",
        );
        await call("process.stop", { job_id: first.job_id });
        assert.notEqual(
          (await start()).job_id,
          first.job_id,
          "stop frees the slot",
        );
        return;
      }
      const full =
        maxJobs === undefined && process.env.POCKET_TEST_FULL_CAPACITY === "1";
      const count = full ? 10 : 3;
      for (let i = 1; i < count; i++) {
        // Split 5+5 so even the eleventh attempt is within the six-start rate limit.
        if (i === 5) await new Promise((resolve) => setTimeout(resolve, 61000));
        await start();
      }
      assert.equal((await call("process.list")).jobs.length, count);
      if (full) {
        await assert.rejects(start(), {
          code: -32104,
          message: "Maximum concurrent jobs exceeded",
        });
      }
    },
  );
}

test(
  "signed loopback browse, exact control gate, fixture spawn and SIGTERM",
  { timeout: 20000 },
  async (t) => {
    const { child, closed, output, call, config, entry, target, options } =
      await startService(t);
    const { port, controlId, workspaceRoot, stateDir } = config;
    const cwd = join(workspaceRoot, "one");
    mkdirSync(cwd);
    assert.deepEqual(await call("mesh.peers"), { peers: [] });
    assert.deepEqual(await call("workspace.list"), {
      directories: [{ name: "workspace", path: workspaceRoot }],
    });
    assert.deepEqual(await call("workspace.list", { path: workspaceRoot }), {
      directories: [{ name: "one", path: cwd }],
    });
    assert.deepEqual(await call("process.list"), { jobs: [] });
    const job = await call("process.spawn", {
      project: cwd,
      cwd,
      interactive: true,
    });
    assert.ok(Number.isInteger(job.pid) && job.pid > 0);
    assert.equal((await call("process.list")).jobs[0].job_id, job.job_id);
    const [home, agentDir, ...args] = JSON.parse(
      readFileSync(join(cwd, "started"), "utf8"),
    );
    assert.equal(home, stateDir);
    assert.equal(agentDir, join(stateDir, "agent"));
    assert.ok(
      args[args.indexOf("--session-dir") + 1].startsWith(
        `${config.sessionsRoot}/--`,
      ),
    );

    // Prove policy denial, not authentication failure: the built agent hot-reloads
    // this second valid pairing. Its ID differs only by case from the grant.
    const other = {
      ...entry,
      controlId: controlId.toUpperCase(),
      credential: randomBytes(32).toString("base64"),
    };
    save(config.credentialsPath, { credentials: [entry, other] });
    const otherCall = (skill) =>
      callAgent(
        { ...target, credential: other.credential },
        skill,
        {},
        { ...options, controlId: other.controlId },
      );
    assert.deepEqual(await otherCall("mesh.peers"), { peers: [] });
    await assert.rejects(
      otherCall("workspace.list"),
      { code: -32102 },
      "only the exact configured control may execute",
    );
    assert.deepEqual(await call("workspace.list", { path: cwd }), {
      directories: [],
    });

    // Authentication refusals use id:null (before parsing the request), which
    // callAgent reports as a protocol error. Assert the actual wire reason too.
    rmSync(config.credentialsPath);
    let response;
    await assert.rejects(
      callAgent(
        target,
        "workspace.list",
        {},
        {
          ...options,
          fetch: async (...args) => {
            const reply = await fetch(...args);
            response = await reply.clone().json();
            return reply;
          },
        },
      ),
    );
    assert.equal(response.error.code, -32100, "removed credential revoked");

    child.kill("SIGTERM");
    assert.deepEqual(await closed, [0, null]);
    assert.equal(readFileSync(join(cwd, "ended"), "utf8"), String(job.pid));
    assert.equal(output(), `Pocket agent ready on ${host}:${port}\n`);
  },
);
