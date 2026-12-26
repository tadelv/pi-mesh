// SPDX-License-Identifier: GPL-3.0-or-later
// One dedicated Pocket node. No CLI defaults, discovery, pairing or other service.
import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { userInfo } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import {
  JobManager,
  controlCredentialBytes,
  createAgentServer,
  createPiSpawner,
  isLoopbackRemoteAddress,
  isUuid,
  loadControlCredentials,
  resolvePiBinary,
} from "../../../packages/agent/dist/index.js";

const host = "127.0.0.1";
const fields = [
  "name",
  "peerId",
  "port",
  "sessionsRoot",
  "piBinary",
  "credentialsPath",
  "controlId",
  "stateDir",
];

function check(ok) {
  if (!ok) throw new Error("invalid Pocket agent configuration");
}

function privatePath(path, directory = false) {
  check(isAbsolute(path));
  const stat = lstatSync(path);
  check(stat.uid === process.getuid() && (stat.mode & 0o077) === 0);
  if (directory) check(stat.isDirectory());
  else {
    check(stat.isFile() && stat.nlink === 1);
    privatePath(dirname(path), true);
  }
  return realpathSync.native(path);
}

function inside(root, path) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function configure() {
  check(process.argv.length === 3);
  const file = privatePath(process.argv[2]);
  const config = JSON.parse(readFileSync(file, "utf8"));
  if (!Object.hasOwn(config, "maxJobs")) config.maxJobs = 10;
  const named = Object.hasOwn(config, "workspaces");
  check(named !== Object.hasOwn(config, "workspaceRoot"));
  check(Object.keys(config).length === fields.length + 2);
  check(
    Number.isInteger(config.maxJobs) &&
      config.maxJobs >= 1 &&
      config.maxJobs <= 64,
  );
  for (const field of fields) {
    check(Object.hasOwn(config, field));
    const value = config[field];
    if (field === "port")
      check(Number.isInteger(value) && value >= 1 && value <= 65535);
    else
      check(
        typeof value === "string" &&
          value.trim() !== "" &&
          value.trim() === value,
      );
  }
  const { peerId, controlId, workspaceRoot, piBinary } = config;
  check(
    isUuid(peerId) &&
      isUuid(controlId) &&
      peerId.toLowerCase() !== controlId.toLowerCase(),
  );
  if (!named)
    check(isAbsolute(workspaceRoot) && workspaceRoot.trim() === workspaceRoot);
  check(isAbsolute(piBinary));
  config.piBinary = resolvePiBinary(piBinary);
  const home = realpathSync.native(userInfo().homedir);
  config.stateDir = privatePath(config.stateDir, true);
  config.sessionsRoot = privatePath(config.sessionsRoot, true);
  config.credentialsPath = privatePath(config.credentialsPath);
  // Match Pocket's isolated credential rule even if HOME was overridden.
  check(!inside(home, config.credentialsPath));
  for (const path of [config.stateDir, config.sessionsRoot]) {
    check(
      path !== home &&
        !inside(join(home, ".pi-mesh"), path) &&
        !inside(join(home, ".pi"), path),
    );
  }
  const credentials = await loadControlCredentials({
    path: config.credentialsPath,
  });
  check(credentials.length === 1 && credentials[0].controlId === controlId);
  check(controlCredentialBytes(credentials[0]).length === 32);
  return config;
}

async function serve(config) {
  const {
    name,
    peerId,
    port,
    workspaceRoot,
    workspaces,
    sessionsRoot,
    piBinary,
    credentialsPath,
    controlId,
    stateDir,
  } = config;
  process.env.HOME = stateDir;
  process.env.PI_CODING_AGENT_DIR = join(stateDir, "agent");
  // Suppress RPC diagnostics with extension-supplied fields.
  process.env.PI_MESH_LOG_LEVEL = "error";
  // Both layers validate and pin the same explicit configuration before listen.
  const paths = {
    ...(workspaces === undefined ? { workspaceRoot } : { workspaces }),
    sessionsRoot,
    piBinary,
  };
  const spawn = createPiSpawner({ ...paths, readinessTimeoutMs: 25_000 });
  let stopping = false;
  const jobs = new JobManager({
    maxJobs: config.maxJobs,
    spawnJob(spec, report) {
      // An in-flight resume can finish its asynchronous lookup after shutdown.
      if (stopping) throw new Error("Pocket agent stopping");
      return spawn(spec, report);
    },
  });
  const agent = createAgentServer({
    ...paths,
    host,
    port,
    jobs,
    identity: { peerId, name },
    runsTmp: join(stateDir, "runs"),
    rulesPath: join(stateDir, "rules.json"),
    swarmKey: randomBytes(32),
    controlCredentialsPath: credentialsPath,
    // The CLI's list parser folds case. A paired principal is an exact ID.
    spawnPolicy: { enabled: true, allows: (id) => id === controlId },
  });
  agent.server.on("connection", (socket) => {
    if (!isLoopbackRemoteAddress(socket.remoteAddress)) socket.destroy();
  });
  stage = "service";
  try {
    await agent.start();
    await new Promise((resolve) => {
      process.on("SIGTERM", resolve);
      process.on("SIGINT", resolve);
      console.log(`Pocket agent ready on ${host}:${port}`);
    });
  } finally {
    stopping = true;
    await Promise.all([agent.stop(), jobs.shutdown()]);
  }
}

process.umask(0o077);
let stage = "configuration";
try {
  const config = await configure();
  await serve(config);
} catch {
  // JSON parser diagnostics and exception causes may contain credential bytes.
  console.error(`Pocket agent ${stage} failed`);
  process.exitCode = 1;
}
