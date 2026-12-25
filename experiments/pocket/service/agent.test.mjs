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
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { callAgent } from "../../../packages/control-plane/dist/client.js";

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
  for (const change of [
    { host: "0.0.0.0" },
    { port: 0 },
    { controlId: "*" },
    { stateDir: undefined },
    { workspaceRoot: "relative" },
    { piBinary: "/missing" },
    { credentialsPath: `${file}.missing` },
  ]) {
    save(file, { ...config, ...change });
    refuse(`reject ${Object.keys(change)[0]}`);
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

test(
  "signed loopback browse, exact control gate, fixture spawn and SIGTERM",
  { timeout: 20000 },
  async (t) => {
    const { file, env, config, entry } = await fixture(t);
    const { port, peerId, controlId, workspaceRoot, stateDir } = config;
    const cwd = join(workspaceRoot, "one");
    mkdirSync(cwd);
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
    assert.equal(output, `Pocket agent ready on ${host}:${port}\n`);
    const target = { host, port, peerId, credential: entry.credential };
    const options = { controlId, redirect: "error" };
    const call = (skill, input = {}) =>
      callAgent(target, skill, input, options);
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
    assert.equal(output, `Pocket agent ready on ${host}:${port}\n`);
  },
);
