// SPDX-License-Identifier: GPL-3.0-or-later

// M1.2 execution-authority regressions (ADR 0025). These run the REAL dispatch
// path: signed HTTP on loopback, the one gate in `AgentServer`, the real
// `process.spawn`/`mesh.handoff`/`session.steer`/`process.stop`/`session.abort`
// handlers and a real JobManager spawning a fixture child. The clause they pin
// is ADR 0025 decisions 1-4 and the M1.2 "no extra job, no turn" denial:
//
// - a paired control id listed in `--allow-execution` may execute; a different
//   paired control id, and a swarm peer that was not listed, are refused with
//   -32102 and leave no job and no prompt line behind. This covers exact,
//   canonical control ids only: credential lookup is exact while the policy is
//   case-insensitive, a recorded ADR 0025 limitation with no probe here;
// - a swarm-key request CLAIMING a listed control id is -32100 and inherits
//   nothing (no swarm-key fallback, extended from a read to execution);
// - delegation is authorised at the receiver as the direct agent principal: the
//   receiver's gate applies A's peer id and a paired client's grant never
//   travels with A's handoff to B (this does not exercise terminal forwarding);
// - reads need no grant, and `process.stop`/`session.abort` stay ungated and
//   job-scoped on the agent while the control plane's token/transport rule is
//   what protects them there (ADR 0008 §5, ADR 0014 §5).
//
// A swarm peer-id list is a convenience, NOT an independent per-peer grant
// (shared swarm key, ADR 0007 decision 7, ADR 0025 decision 1). These tests
// therefore assert the machine-wide opt-in and paired-control boundary, never
// distinct swarm membership.

import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAgentServer,
  createPiSpawner,
  createSkillRegistry,
  JobManager,
  parseSpawnPolicy,
  resolvePiBinary,
  sessionDirectory,
  SessionPresence,
  signedHeaders,
} from "../src/index.js";

const SESSION_ID = "123e4567-e89b-42d3-a456-426614174099";
const SERVER_ID = "11111111-1111-4111-8111-111111111111";
// The direct agent caller (agent A). Swarm key, claimed id.
const CALLER_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";
// Paired control ids must be UUIDs so they can be listed by the policy parser.
// They are all-numeric on purpose: credential lookup compares the claimed id
// exactly (`server.ts:677-679`) while the execution policy matches case
// insensitively (`spawn-policy.ts:106-113`). That pre-existing normalization
// discrepancy is recorded in ADR 0025 and M1.2; these tests pin exact-id
// allow/deny and deliberately add no case-variant exploit probe.
const CONTROL_ALLOW_ID = "44444444-4444-4444-8444-444444444444";
const CONTROL_DENY_ID = "55555555-5555-4555-8555-555555555555";
const KEY = Buffer.from("pi-mesh-vector-key-0123456789abc");
const CONTROL_ALLOW_KEY = Buffer.alloc(32, 7);
const CONTROL_DENY_KEY = Buffer.alloc(32, 8);
const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const serverIdentity = { peerId: SERVER_ID, name: "authority-server" };
const swarmCaller = { key: KEY, identity: { peerId: CALLER_ID, name: "a" } };
const otherSwarmCaller = {
  key: KEY,
  identity: { peerId: OTHER_ID, name: "other" },
};
const controlAllow = {
  key: CONTROL_ALLOW_KEY,
  identity: { peerId: CONTROL_ALLOW_ID, name: "control-allow" },
};
const controlDeny = {
  key: CONTROL_DENY_KEY,
  identity: { peerId: CONTROL_DENY_ID, name: "control-deny" },
};

type Signer = { key: Uint8Array; identity: { peerId: string; name: string } };

type RpcResponse = {
  result?: {
    task?: {
      id?: string;
      status?: {
        state?: string;
        message?: { parts?: { data?: { result?: unknown } }[] };
      };
    };
    message?: { parts?: { data?: { result?: unknown } }[] };
  };
  error?: {
    code?: number;
    message?: string;
    data?: { details?: { reason?: string }[] };
  };
};

type Harness = {
  jobs?: JobManager;
  presence: SessionPresence;
  port: number;
  project: string;
  root: string;
  sessionsRoot: string;
  stop: () => Promise<void>;
};

function fixtureSource(): string {
  return `#!/usr/bin/env node
import { appendFileSync } from "node:fs";
import { join } from "node:path";
let input = "";
const write = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const response = (id, value) => write({ type: "response", id, ...value });
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  input += chunk;
  let newline = input.indexOf("\\n");
  while (newline !== -1) {
    const line = input.slice(0, newline).replace(/\\r$/, "");
    input = input.slice(newline + 1);
    if (line) {
      const command = JSON.parse(line);
      if (command.type === "get_state") {
        response(command.id, {
          command: "get_state",
          success: true,
          data: {
            sessionId: ${JSON.stringify(SESSION_ID)},
            sessionFile: join(process.cwd(), "session.jsonl"),
          },
        });
      } else if (command.type === "prompt") {
        if (typeof command.message !== "string") throw new Error("prompt must be a string");
        process.stderr.write("prompt=" + JSON.stringify(command.message) + "\\n");
        appendFileSync(join(process.cwd(), "accepted-prompts.jsonl"), JSON.stringify(command.message) + "\\n");
        response(command.id, { success: true, accepted: true });
      } else if (command.type === "abort") {
        process.stderr.write("abort=1\\n");
        response(command.id, { success: true, accepted: true });
      } else {
        response(command.id, { success: false, error: "unsupported command" });
      }
    }
    newline = input.indexOf("\\n");
  }
});
process.stdin.on("end", () => process.exit(0));
`;
}

/**
 * A real agent with a real JobManager and both paired control credentials.
 * `policyValue` is the operator's `--allow-execution` value; empty/undefined
 * is the closed gate. `withJobs: false` builds the CLI-wired closed-gate
 * machine, where a closed gate constructs no JobManager at all.
 */
async function startHarness(options: {
  policyValue?: string;
  withJobs?: boolean;
  confidential?: boolean;
  implicitWorkspace?: boolean;
  namedWorkspaces?: boolean;
  realPi?: string;
}): Promise<Harness> {
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), "pi-mesh-authority-")),
  );
  temporaryDirectories.push(parent);
  const root = join(parent, "workspace");
  const project = join(root, "project");
  const sessionsRoot = join(parent, "sessions");
  const binary = join(parent, "pi-authority-fixture.mjs");
  await mkdir(project, { recursive: true });
  await mkdir(sessionsRoot, { recursive: true });
  await writeFile(binary, fixtureSource());
  await chmod(binary, 0o755);

  const second = join(parent, "workspace-two");
  if (options.namedWorkspaces) await mkdir(second);
  const workspace = options.namedWorkspaces
    ? {
        workspaces: [
          { name: "Primary", path: root },
          { name: "Other projects", path: second },
        ],
      }
    : { workspaceRoot: root };
  const withJobs = options.withJobs ?? true;
  const jobs = withJobs
    ? new JobManager({
        spawnJob: createPiSpawner({
          ...workspace,
          piBinary: options.realPi ?? binary,
          sessionsRoot,
          readinessTimeoutMs: options.realPi ? 15_000 : 2_000,
          logger,
        }),
        unacknowledgedTtlMs: 5_000,
        logger,
      })
    : undefined;
  // Pin the runs scan root: the real temp directory is machine state, and its
  // run-layout probe dominated these tests (~2s per call on a busy /tmp).
  // Pin EVERY scan root to the fixture: without `sessionsRoot` the store reads
  // this machine's real ~/.pi sessions, and the test would be asserting against
  // machine state (and paying ~2s per read for it).
  const presence = new SessionPresence();
  const skillRegistry = createSkillRegistry({
    ...(jobs === undefined ? {} : { jobs }),
    presence,
    ...(options.implicitWorkspace ? { workspaceRoot: "" } : workspace),
    runsTmp: root,
    sessionsRoot,
  });
  const server = createAgentServer({
    host: "127.0.0.1",
    port: 0,
    swarmKey: KEY,
    identity: serverIdentity,
    sessionsRoot,
    runsTmp: root,
    skillRegistry,
    ...(options.confidential === false ? { confidential: () => false } : {}),
    presence,
    ...(jobs === undefined ? {} : { jobs }),
    controlCredentials: [
      {
        controlId: CONTROL_ALLOW_ID,
        credential: CONTROL_ALLOW_KEY.toString("base64"),
        pairedAt: new Date().toISOString(),
      },
      {
        controlId: CONTROL_DENY_ID,
        credential: CONTROL_DENY_KEY.toString("base64"),
        pairedAt: new Date().toISOString(),
      },
    ],
    spawnPolicy: parseSpawnPolicy(options.policyValue, ""),
  });
  const address = await server.start();
  return {
    ...(jobs === undefined ? {} : { jobs }),
    presence,
    port: address.port,
    project,
    root,
    sessionsRoot,
    stop: async () => {
      await server.stop();
      await jobs?.shutdown();
    },
  };
}

function sendMessage(skill: string, input: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "message/send",
    params: {
      message: {
        messageId: "authority-message",
        role: "ROLE_USER",
        parts: [{ data: { skill, input } }],
      },
    },
  };
}

function post(
  port: number,
  signer: Signer,
  body: Record<string, unknown>,
): Promise<RpcResponse> {
  const text = JSON.stringify(body);
  const headers = signedHeaders(signer.key, signer.identity, {
    method: "POST",
    path: "/",
    recipientPeerId: SERVER_ID,
    body: text,
  });
  return new Promise((resolve, reject) => {
    const client = request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/",
        headers: {
          "A2A-Version": "1.0",
          "content-type": "application/json",
          connection: "close",
          ...headers,
        },
      },
      (response) => {
        let received = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (received += chunk));
        response.on("end", () => resolve(JSON.parse(received) as RpcResponse));
      },
    );
    client.on("error", reject);
    client.end(text);
  });
}

function skillResult(response: RpcResponse): unknown {
  return (
    response.result?.task?.status?.message?.parts?.[0]?.data?.result ??
    response.result?.message?.parts?.[0]?.data?.result
  );
}

/** Exact prompts the fixture process accepted, from its own ledger. */
async function acceptedPrompts(project: string): Promise<string[]> {
  try {
    const raw = await readFile(join(project, "accepted-prompts.jsonl"), "utf8");
    return raw
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as string);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Bounded wait for a positive synchronization point, never a settle sleep. */
async function waitFor(
  check: () => boolean | Promise<boolean>,
  what: string,
  ms = 2_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

function spawnInput(prompt: string, project: string) {
  return { project: "project", cwd: project, prompt };
}

function handoffInput(task: string) {
  return {
    task,
    project: "project",
    context: {},
    preferred_agent: null,
    deadline_ms: 2_000,
  };
}

function expectDenied(
  response: RpcResponse,
  clause: string,
  reason = "PI_MESH_SPAWN_DENIED",
): void {
  expect(response.error?.code, clause).toBe(-32102);
  expect(response.error?.data?.details?.[0]?.reason, clause).toBe(reason);
}

describe("M3 signed workspace selection", () => {
  const emptyJob = (cwd: string) => ({
    project: "empty",
    cwd,
    interactive: true,
  });

  it("promptless interactive start returns the live identity without a turn; first steer reaches that job once", async () => {
    const h = await startHarness({ policyValue: CONTROL_ALLOW_ID });
    const call = (skill: string, input: Record<string, unknown>) =>
      post(h.port, controlAllow, sendMessage(skill, input));
    try {
      const spawned = await call("process.spawn", emptyJob(h.project));
      expect(
        spawned.error,
        "paired promptless interactive spawn",
      ).toBeUndefined();
      const job = h.jobs!.list()[0]!;
      expect(job).toMatchObject({
        cwd: h.project,
        state: "running",
        interactive: true,
        sessionId: SESSION_ID,
        acknowledged: true,
      });
      expect(skillResult(spawned)).toEqual({
        job_id: job.id,
        pid: job.pid,
        session_id: SESSION_ID,
      });
      expect(await acceptedPrompts(h.project), "no implicit prompt").toEqual(
        [],
      );
      const first = await call("session.steer", {
        job_id: job.id,
        message: "first turn",
      });
      expect(first.error).toBeUndefined();
      expect(await acceptedPrompts(h.project)).toEqual(["first turn"]);
      expect(h.jobs!.list()).toHaveLength(1);
    } finally {
      await h.stop();
    }
  });

  it("promptless spawn requires the gate, paired origin, explicit workspace and confidential transport; blank is not omitted", async () => {
    for (const [options, signer, extra, code] of [
      [{ policyValue: CONTROL_ALLOW_ID }, controlDeny, {}, -32102],
      [
        { policyValue: "*" },
        swarmCaller,
        { _principalKind: "control" },
        -32100,
      ],
      [{ policyValue: "*", confidential: false }, controlAllow, {}, -32110],
      [{ policyValue: "*", implicitWorkspace: true }, controlAllow, {}, -32004],
      [{ policyValue: "*" }, controlAllow, { interactive: false }, -32602],
      [{ policyValue: "*" }, controlAllow, { prompt: " " }, -32602],
      [{ policyValue: "*" }, controlAllow, { prompt: null }, -32602],
    ] as const) {
      const h = await startHarness(options);
      try {
        const response = await post(
          h.port,
          signer,
          sendMessage("process.spawn", { ...emptyJob(h.project), ...extra }),
        );
        expect(response.error?.code, `promptless refusal ${code}`).toBe(code);
        expect(h.jobs!.list()).toHaveLength(0);
      } finally {
        await h.stop();
      }
    }
  });

  let realPi: string | undefined;
  try {
    realPi = resolvePiBinary();
  } catch {
    // CI has no installed Pi. The signed fixture clauses above still run.
  }
  it.skipIf(!realPi)(
    "real Pi: promptless job has a stable live session id but no transcript before the first turn",
    async () => {
      const h = await startHarness({
        policyValue: CONTROL_ALLOW_ID,
        realPi: realPi!,
      });
      vi.stubEnv("PI_CODING_AGENT_DIR", join(h.root, "isolated-agent"));
      try {
        const spawned = await post(
          h.port,
          controlAllow,
          sendMessage("process.spawn", emptyJob(h.project)),
        );
        expect(spawned.error, "real Pi promptless spawn").toBeUndefined();
        const { job_id, session_id } = skillResult(spawned) as {
          job_id: string;
          session_id: string;
        };
        expect(session_id).toMatch(/^[a-f0-9-]{36}$/);
        const state = await h.jobs!.send(job_id, { type: "get_state" });
        expect(state.data).toMatchObject({
          sessionId: session_id,
          isStreaming: false,
        });
        const { sessionFile } = state.data as { sessionFile: string };
        expect(sessionFile).toContain(
          sessionDirectory(h.project, h.sessionsRoot),
        );
        expect(sessionFile).toContain(session_id);
        await expect(
          stat(sessionFile),
          "no durable entry before a turn",
        ).rejects.toMatchObject({ code: "ENOENT" });
        expect(
          (await h.jobs!.send(job_id, { type: "get_messages" })).data,
        ).toEqual({ messages: [] });
      } finally {
        vi.unstubAllEnvs();
        await h.stop();
      }
    },
    20_000,
  );

  it("lists only directories, creates exactly one, then launches explicitly in the returned cwd", async () => {
    const h = await startHarness({ policyValue: CONTROL_ALLOW_ID });
    const call = (skill: string, input: Record<string, unknown>) =>
      post(h.port, controlAllow, sendMessage(skill, input));
    try {
      await writeFile(join(h.root, "file"), "preserve");
      await symlink(h.project, join(h.root, "alias"));
      expect(
        skillResult(await call("workspace.list", {})),
        "explicit roots",
      ).toEqual({
        directories: [{ name: "workspace", path: h.root }],
      });
      expect(
        skillResult(await call("workspace.list", { path: h.root })),
      ).toEqual({
        directories: [{ name: "project", path: h.project }],
      });
      const name = "new project \ufffd";
      const path = join(h.project, name);
      const created = await call("workspace.create", {
        parent: h.project,
        name,
      });
      expect(skillResult(created)).toEqual({ directory: { name, path } });
      expect(
        skillResult(await call("workspace.list", { path: h.project })),
        "valid UTF-8 names round-trip through create and list",
      ).toEqual({ directories: [{ name, path }] });
      expect(await readdir(path)).toEqual([]);
      expect(h.jobs!.list(), "mkdir does not launch Pi").toHaveLength(0);
      const launched = await call(
        "process.spawn",
        spawnInput("start here", path),
      );
      expect(launched.error).toBeUndefined();
      expect(
        await acceptedPrompts(path),
        "fixture wrote in the chosen cwd",
      ).toEqual(["start here"]);
      expect(h.jobs!.list()).toHaveLength(1);
    } finally {
      await h.stop();
    }
  });

  it("pins each named root and never follows a link or falls back to another root", async () => {
    const h = await startHarness({ policyValue: "*", namedWorkspaces: true });
    const call = (skill: string, input: Record<string, unknown> = {}) =>
      post(h.port, controlAllow, sendMessage(skill, input));
    try {
      const second = `${h.root}-two`;
      expect(skillResult(await call("workspace.list")), "named roots").toEqual({
        directories: [
          { name: "Primary", path: h.root },
          { name: "Other projects", path: second },
        ],
      });
      const path = join(second, "project");
      expect(
        skillResult(
          await call("workspace.create", { parent: second, name: "project" }),
        ),
      ).toEqual({ directory: { name: "project", path } });
      expect(
        skillResult(await call("workspace.list", { path: second })),
      ).toEqual({
        directories: [{ name: "project", path }],
      });
      const launch = await call("process.spawn", spawnInput("second", path));
      expect(launch.error, "prompted launch under second root").toBeUndefined();
      expect(await acceptedPrompts(path)).toEqual(["second"]);
      const link = join(second, "link");
      await symlink(h.project, link);
      for (const cwd of [link, h.sessionsRoot, `${path}/../project`]) {
        expectDenied(
          await call("workspace.list", { path: cwd }),
          `list ${cwd}`,
        );
        expectDenied(
          await call("workspace.create", { parent: cwd, name: "no" }),
          `create ${cwd}`,
        );
        expectDenied(
          await call("process.spawn", spawnInput("no", cwd)),
          `spawn ${cwd}`,
        );
      }
      for (const cwd of [undefined, "", "project"]) {
        expectDenied(
          await call("process.spawn", { project: "no", cwd, prompt: "no" }),
          `no default root for ${cwd}`,
        );
      }
      await rename(second, `${second}-old`);
      await mkdir(path, { recursive: true });
      for (const [skill, input] of [
        ["workspace.list", {}],
        ["workspace.list", { path }],
        ["workspace.create", { parent: path, name: "no" }],
        ["process.spawn", spawnInput("no", path)],
      ] as const) {
        expectDenied(await call(skill, input), `${skill} replaced second root`);
      }
      expect(await readdir(path)).toEqual([]);
      expect(h.jobs!.list()).toHaveLength(1);
      expect(
        skillResult(await call("workspace.list", { path: h.project })),
      ).toEqual({ directories: [] });
    } finally {
      await h.stop();
    }
  });

  it("rejects raw traversal even when normalization would stay in the workspace; peer spawn remains allowed", async () => {
    const h = await startHarness({ policyValue: "*" });
    try {
      for (const cwd of ["project/../project", `${h.project}/../project`]) {
        expectDenied(
          await post(
            h.port,
            swarmCaller,
            sendMessage("process.spawn", spawnInput("no", cwd)),
          ),
          `raw traversal ${cwd}`,
        );
      }
      expect(h.jobs!.list()).toHaveLength(0);
      const ok = await post(
        h.port,
        swarmCaller,
        sendMessage("process.spawn", spawnInput("peer", h.project)),
      );
      expect(ok.error).toBeUndefined();
      expect(await acceptedPrompts(h.project)).toEqual(["peer"]);
    } finally {
      await h.stop();
    }
  });

  it("checks the gate, paired origin, confidentiality and explicit root before either operation", async () => {
    for (const [options, signer, code] of [
      [{ policyValue: CONTROL_ALLOW_ID }, controlDeny, -32102],
      [{ policyValue: "*" }, swarmCaller, -32100],
      [{ policyValue: "*", confidential: false }, controlAllow, -32110],
      [{ policyValue: "*", implicitWorkspace: true }, controlAllow, -32004],
    ] as const) {
      const h = await startHarness(options);
      try {
        for (const [skill, input] of [
          ["workspace.list", {}],
          ["workspace.create", { parent: h.project, name: "denied" }],
        ] as const) {
          const response = await post(
            h.port,
            signer,
            sendMessage(skill, input),
          );
          expect(response.error?.code, `${skill} refusal ${code}`).toBe(code);
        }
        expect(await readdir(h.project)).toEqual([]);
      } finally {
        await h.stop();
      }
    }
  });

  it("refuses escapes, link components, malformed requests and all existing-name collisions", async () => {
    const h = await startHarness({ policyValue: "*" });
    const call = (skill: string, input: Record<string, unknown>) =>
      post(h.port, controlAllow, sendMessage(skill, input));
    try {
      await symlink(h.sessionsRoot, join(h.root, "escape"));
      await symlink(h.project, join(h.root, "internal"));
      await writeFile(join(h.root, "file"), "preserve");
      for (const path of [
        h.sessionsRoot,
        `${h.project}/..`,
        join(h.root, "escape"),
        join(h.root, "internal"),
        join(h.root, "file"),
      ]) {
        expectDenied(await call("workspace.list", { path }), `list ${path}`);
        expectDenied(
          await call("workspace.create", { parent: path, name: "bad" }),
          `create ${path}`,
        );
      }
      for (const name of [
        "",
        " ",
        ".",
        "..",
        "a/b",
        "a\\b",
        "bad\0name",
        "project",
        "file",
        "escape",
      ]) {
        expect(
          (await call("workspace.create", { parent: h.root, name })).error
            ?.code,
          `name ${name}`,
        ).toBe(-32602);
      }
      for (const input of [
        { path: "project" },
        { path: null },
        { root: h.root },
        { _principalKind: "control" },
      ]) {
        expect(
          (await call("workspace.list", input)).error?.code,
          `invalid workspace.list ${JSON.stringify(input)}`,
        ).toBe(-32602);
      }
      expect(await readFile(join(h.root, "file"), "utf8")).toBe("preserve");
      expect(await readdir(h.project)).toEqual([]);
      expect(await readdir(h.sessionsRoot)).toEqual([]);
      expectDenied(
        await call("process.spawn", spawnInput("no", join(h.root, "escape"))),
        "spawn escape",
      );
    } finally {
      await h.stop();
    }
  });

  it("refuses a replacement directory at the startup root even for a saved spawn path", async () => {
    const h = await startHarness({ policyValue: "*" });
    try {
      await rename(h.root, `${h.root}-old`);
      await mkdir(h.project, { recursive: true });
      for (const [skill, input] of [
        ["process.spawn", spawnInput("no", h.project)],
        ["workspace.list", {}],
        ["workspace.list", { path: h.project }],
        ["workspace.create", { parent: h.project, name: "no" }],
      ] as const) {
        expectDenied(
          await post(h.port, controlAllow, sendMessage(skill, input)),
          `${skill} startup identity`,
        );
      }
      expect(await readdir(h.project)).toEqual([]);
      expect(h.jobs!.list()).toHaveLength(0);
    } finally {
      await h.stop();
    }
  });

  it("refuses directory overflow instead of presenting a partial listing as complete", async () => {
    const h = await startHarness({ policyValue: "*" });
    try {
      await Promise.all(
        Array.from({ length: 257 }, (_, i) =>
          mkdir(join(h.project, String(i))),
        ),
      );
      const response = await post(
        h.port,
        controlAllow,
        sendMessage("workspace.list", { path: h.project }),
      );
      expect(response.error?.code).toBe(-32603);
      expect(response.error?.message).toMatch(/limit/);
    } finally {
      await h.stop();
    }
  });
});

describe("M1.2 execution authority", () => {
  it("a listed paired control executes spawn, handoff and steer; an unlisted paired control and an unlisted swarm peer are refused by code with no job and no turn", async () => {
    // ADR 0025 decision 2: a paired control id is credential-bound, so listing
    // it is a real boundary for exact canonical ids (the normalization caveat
    // is recorded in ADR 0025). Everyone else is refused before any handler runs.
    const harness = await startHarness({ policyValue: CONTROL_ALLOW_ID });
    const jobs = harness.jobs!;
    try {
      // --- Positive control: the listed paired client spawns one job. ---
      const spawned = await post(
        harness.port,
        controlAllow,
        sendMessage(
          "process.spawn",
          spawnInput("paired spawn", harness.project),
        ),
      );
      expect(
        spawned.error,
        "control: the listed paired client must be allowed to spawn",
      ).toBeUndefined();
      const spawnResult = skillResult(spawned) as
        { job_id?: string } | undefined;
      expect(
        spawnResult?.job_id,
        "control: spawn must return a job_id",
      ).toBeTypeOf("string");
      const jobId = spawnResult!.job_id as string;
      await waitFor(
        async () =>
          (await acceptedPrompts(harness.project)).includes("paired spawn"),
        "the spawn prompt to be accepted by the fixture",
      );
      expect(jobs.list()).toHaveLength(1);
      expect(
        jobs.list().find((job) => job.id === jobId)?.peerId,
        "the job owner is the paired control principal that was granted execution",
      ).toBe(CONTROL_ALLOW_ID);
      expect(
        jobs.list().find((job) => job.id === jobId)?.originKind,
        "a paired-control job records control origin at creation",
      ).toBe("control");

      // --- Refusals: unlisted paired control and unlisted swarm peer. ---
      for (const [who, signer] of [
        ["an unlisted paired control", controlDeny],
        ["an unlisted swarm peer", swarmCaller],
      ] as const) {
        expectDenied(
          await post(
            harness.port,
            signer,
            sendMessage(
              "process.spawn",
              spawnInput("refused spawn", harness.project),
            ),
          ),
          `${who} must be refused process.spawn by the gate`,
        );
        expectDenied(
          await post(
            harness.port,
            signer,
            sendMessage("mesh.handoff", handoffInput("refused handoff")),
          ),
          `${who} must be refused mesh.handoff by the gate`,
        );
        expectDenied(
          await post(
            harness.port,
            signer,
            sendMessage("session.steer", {
              job_id: jobId,
              message: "refused steer",
            }),
          ),
          `${who} must be refused session.steer by the gate`,
        );
      }
      // --- Positive control: handoff and steer as the listed paired client.
      // These also provide the positive synchronization point: the exact
      // accepted-prompt ledger and job table are asserted only after the
      // fixture has accepted prompts sent after every refused request. ---
      const handed = await post(
        harness.port,
        controlAllow,
        sendMessage("mesh.handoff", handoffInput("paired handoff")),
      );
      expect(
        handed.error,
        "control: the listed paired client must be allowed to hand off",
      ).toBeUndefined();
      const handoffResult = skillResult(handed) as
        { job_id?: string } | undefined;
      expect(handoffResult?.job_id).toBeTypeOf("string");
      const handoffJobId = handoffResult!.job_id as string;
      await waitFor(
        async () =>
          (await acceptedPrompts(harness.project)).includes("paired handoff"),
        "the handoff prompt to be accepted by the fixture",
      );
      expect(jobs.list().find((job) => job.id === handoffJobId)?.peerId).toBe(
        CONTROL_ALLOW_ID,
      );
      expect(
        jobs.list().find((job) => job.id === handoffJobId)?.originKind,
        "handoff preserves the direct caller's actual authenticated kind",
      ).toBe("control");

      const steered = await post(
        harness.port,
        controlAllow,
        sendMessage("session.steer", {
          job_id: jobId,
          message: "paired steer",
        }),
      );
      expect(
        steered.error,
        "control: the listed paired client must be allowed to steer",
      ).toBeUndefined();
      expect(skillResult(steered)).toMatchObject({ success: true });
      await waitFor(
        async () =>
          (await acceptedPrompts(harness.project)).includes("paired steer"),
        "the steer prompt to be accepted by the fixture",
      );
      expect(
        jobs
          .list()
          .map((job) => job.id)
          .sort(),
        "no refusal may add a job: exactly the accepted spawn and handoff jobs exist",
      ).toEqual([jobId, handoffJobId].sort());
      expect(
        await acceptedPrompts(harness.project),
        "no refusal may add a transcript turn: the fixture accepted exactly the positive-control prompt sequence",
      ).toEqual(["paired spawn", "paired handoff", "paired steer"]);
    } finally {
      await harness.stop();
    }
  }, 20_000);

  it("the agent's own identity is not a loopback bypass: unlisted self is refused and listed self executes", async () => {
    // M1.2 item 4 / ADR 0025: loopback is only transport. The same signed HTTP
    // path and the same gate apply when the caller presents the server's OWN
    // peer id. Positive controls synchronize the exact job/prompt evidence.
    const self = { key: KEY, identity: serverIdentity };
    const unlisted = await startHarness({ policyValue: CONTROL_ALLOW_ID });
    try {
      const jobs = unlisted.jobs!;
      expectDenied(
        await post(
          unlisted.port,
          self,
          sendMessage(
            "process.spawn",
            spawnInput("self refused spawn", unlisted.project),
          ),
        ),
        "the agent's own unlisted id must be refused process.spawn",
      );
      expectDenied(
        await post(
          unlisted.port,
          self,
          sendMessage("mesh.handoff", handoffInput("self refused handoff")),
        ),
        "the agent's own unlisted id must be refused mesh.handoff",
      );
      expectDenied(
        await post(
          unlisted.port,
          self,
          sendMessage("session.steer", {
            job_id: "00000000-0000-4000-8000-000000000000",
            message: "self refused steer",
          }),
        ),
        "the agent's own unlisted id must be refused session.steer",
      );

      const spawned = await post(
        unlisted.port,
        controlAllow,
        sendMessage(
          "process.spawn",
          spawnInput("positive control", unlisted.project),
        ),
      );
      expect(
        spawned.error,
        "control: the listed paired client must still spawn here",
      ).toBeUndefined();
      const spawnResult = skillResult(spawned) as
        { job_id?: string } | undefined;
      expect(spawnResult?.job_id).toBeTypeOf("string");
      await waitFor(
        async () =>
          (await acceptedPrompts(unlisted.project)).includes(
            "positive control",
          ),
        "the positive-control prompt to be accepted by the fixture",
      );
      expect(
        jobs.list(),
        "the refused self requests must leave no job",
      ).toHaveLength(1);
      expect(
        await acceptedPrompts(unlisted.project),
        "the refused self requests must leave no transcript turn",
      ).toEqual(["positive control"]);
    } finally {
      await unlisted.stop();
    }

    const listed = await startHarness({ policyValue: SERVER_ID });
    try {
      const jobs = listed.jobs!;
      const spawned = await post(
        listed.port,
        self,
        sendMessage("process.spawn", spawnInput("self spawn", listed.project)),
      );
      expect(
        spawned.error,
        "control: the listed self identity must be allowed to spawn",
      ).toBeUndefined();
      const spawnResult = skillResult(spawned) as
        { job_id?: string } | undefined;
      expect(spawnResult?.job_id).toBeTypeOf("string");
      const jobId = spawnResult!.job_id as string;
      await waitFor(
        async () =>
          (await acceptedPrompts(listed.project)).includes("self spawn"),
        "the self spawn prompt to be accepted by the fixture",
      );
      expect(jobs.list()).toHaveLength(1);
      expect(
        jobs.list().find((job) => job.id === jobId)?.peerId,
        "the job must record the server's own peer id",
      ).toBe(SERVER_ID);
      expect(
        jobs.list().find((job) => job.id === jobId)?.originKind,
        "a swarm-signed self job records peer origin, never control",
      ).toBe("peer");
      // Active collaboration (M1.3 slice 4): a live presence lease allows a
      // swarm peer's authorized steer; without one, remote known-id steer fails
      // closed. Register the fixture's session to model the live lease.
      listed.presence.register(SESSION_ID, "authority-self");

      expectDenied(
        await post(
          listed.port,
          otherSwarmCaller,
          sendMessage(
            "process.spawn",
            spawnInput("other refused spawn", listed.project),
          ),
        ),
        "another unlisted peer must still be refused process.spawn",
      );
      expectDenied(
        await post(
          listed.port,
          otherSwarmCaller,
          sendMessage("mesh.handoff", handoffInput("other refused handoff")),
        ),
        "another unlisted peer must still be refused mesh.handoff",
      );

      const steered = await post(
        listed.port,
        self,
        sendMessage("session.steer", {
          job_id: jobId,
          message: "self steer sentinel",
        }),
      );
      expect(
        steered.error,
        "control: the listed self identity must be allowed to steer",
      ).toBeUndefined();
      expect(skillResult(steered)).toMatchObject({ success: true });
      await waitFor(
        async () =>
          (await acceptedPrompts(listed.project)).includes(
            "self steer sentinel",
          ),
        "the self steer sentinel to be accepted by the fixture",
      );
      expect(
        jobs.list(),
        "the unlisted peer refusals must leave no job",
      ).toHaveLength(1);
      expect(
        await acceptedPrompts(listed.project),
        "the unlisted peer refusals must leave no transcript turn",
      ).toEqual(["self spawn", "self steer sentinel"]);
    } finally {
      await listed.stop();
    }
  }, 20_000);

  it("delegation is authorised at the receiver as the direct agent principal: a paired client's grant never travels with a handoff, and the receiver records the direct caller", async () => {
    // ADR 0025 decision 3, receiver-side only. These assertions establish that
    // B's gate applies the direct caller's peer id; they do not exercise
    // whether an initiating terminal forwards or withholds credentials.
    // B allows ONLY agent A's swarm peer id: A's handoff succeeds as A and the
    // job belongs to A; the paired control is refused.
    const allowAgent = await startHarness({ policyValue: CALLER_ID });
    try {
      const jobs = allowAgent.jobs!;
      expectDenied(
        await post(
          allowAgent.port,
          controlAllow,
          sendMessage(
            "process.spawn",
            spawnInput("control spawn", allowAgent.project),
          ),
        ),
        "control: B did not allow the paired control, so its spawn must be refused",
      );
      const handed = await post(
        allowAgent.port,
        swarmCaller,
        sendMessage("mesh.handoff", handoffInput("agent handoff")),
      );
      expect(
        handed.error,
        "control: B allowed agent A, so A's handoff must succeed",
      ).toBeUndefined();
      const handoffResult = skillResult(handed) as
        { job_id?: string } | undefined;
      expect(handoffResult?.job_id).toBeTypeOf("string");
      await waitFor(
        async () =>
          (await acceptedPrompts(allowAgent.project)).includes("agent handoff"),
        "the delegated prompt to be accepted by the fixture",
      );
      expect(jobs.list()).toHaveLength(1);
      const recorded = jobs
        .list()
        .find((job) => job.id === handoffResult?.job_id);
      expect(
        recorded?.peerId,
        "the job must record the direct agent caller, not any client",
      ).toBe(CALLER_ID);
      expect(recorded?.peerId).not.toBe(CONTROL_ALLOW_ID);
      expect(
        await acceptedPrompts(allowAgent.project),
        "the refused control spawn must leave no accepted prompt",
      ).toEqual(["agent handoff"]);
    } finally {
      await allowAgent.stop();
    }

    // The reverse: B allows ONLY the paired control id. A's handoff is refused,
    // so the control's grant did not travel with A's delegation. A swarm-key
    // request claiming the control id is -32100 and inherits nothing either.
    const allowControl = await startHarness({ policyValue: CONTROL_ALLOW_ID });
    try {
      const jobs = allowControl.jobs!;
      expectDenied(
        await post(
          allowControl.port,
          swarmCaller,
          sendMessage("mesh.handoff", handoffInput("delegated with no grant")),
        ),
        "A's handoff must not inherit the paired client's grant",
      );
      const claim = await post(
        allowControl.port,
        { key: KEY, identity: controlAllow.identity },
        sendMessage(
          "process.spawn",
          spawnInput("swarm claim", allowControl.project),
        ),
      );
      expect(
        claim.error?.code,
        "a swarm-key claim of a stored control id is an authentication failure",
      ).toBe(-32100);

      // Positive control and positive synchronization after both refusals: the
      // grant is in force, and the exact job/prompt evidence proves the
      // refusals added nothing.
      const spawned = await post(
        allowControl.port,
        controlAllow,
        sendMessage(
          "process.spawn",
          spawnInput("control only", allowControl.project),
        ),
      );
      expect(
        spawned.error,
        "control: the listed paired client must still be able to spawn here",
      ).toBeUndefined();
      await waitFor(
        async () =>
          (await acceptedPrompts(allowControl.project)).includes(
            "control only",
          ),
        "the positive-control prompt to be accepted by the fixture",
      );
      expect(
        jobs.list(),
        "no refusal may add a job: only the positive-control job exists",
      ).toHaveLength(1);
      expect(jobs.list().map((job) => job.peerId)).toEqual([CONTROL_ALLOW_ID]);
      expect(
        await acceptedPrompts(allowControl.project),
        "no refusal may add a turn: the fixture accepted only the positive-control prompt",
      ).toEqual(["control only"]);
    } finally {
      await allowControl.stop();
    }
  }, 20_000);

  it("reads need no grant while stop and abort stay ungated and job-scoped, and a closed-gate machine with no JobManager answers -32004", async () => {
    // ADR 0025 decision 4 / ADR 0008 §5. With the gate closed and a JobManager
    // present, a non-granted caller still reads, and still stops/aborts a job
    // by id (never by PID). Without a JobManager the same calls answer -32004,
    // not -32102: that is the CLI-wired closed-gate state, recorded honestly.
    const harness = await startHarness({ withJobs: true });
    try {
      const jobs = harness.jobs!;

      // Reads through the authenticated path, no grant needed.
      for (const [who, signer] of [
        ["paired control", controlDeny],
        ["swarm peer", swarmCaller],
        ["another swarm peer", otherSwarmCaller],
      ] as const) {
        const read = await post(
          harness.port,
          signer,
          sendMessage("session.list"),
        );
        expect(
          read.error,
          `read: ${who} must be allowed session.list with the gate closed`,
        ).toBeUndefined();
        expect(
          (skillResult(read) as { sessions?: unknown[] }).sessions,
          `${who} must see the empty fixture sessions root (a non-empty list would mean the real machine's sessions)`,
        ).toEqual([]);
      }
      // The gate itself is closed: execution still refuses.
      expectDenied(
        await post(
          harness.port,
          controlDeny,
          sendMessage(
            "process.spawn",
            spawnInput("closed gate", harness.project),
          ),
        ),
        "a closed gate must refuse process.spawn with -32102",
      );

      // A tracked job, created outside the gate (the fixture's job table).
      const record = await jobs.startReady({
        peerId: CALLER_ID,
        project: "project",
        cwd: harness.project,
        name: "project",
      });
      expect(jobs.list()).toHaveLength(1);

      // abort: ungated, reaches the process, job-id scoped.
      const aborted = await post(
        harness.port,
        swarmCaller,
        sendMessage("session.abort", { job_id: record.id }),
      );
      expect(aborted.error, "abort is ungated on the agent").toBeUndefined();
      expect(skillResult(aborted)).toMatchObject({ success: true });
      await waitFor(
        () => jobs.output(record.id).some((line) => line.trim() === "abort=1"),
        "the abort command to reach the fixture",
      );

      // stop: ungated, job-id scoped, idempotent.
      const stopped = await post(
        harness.port,
        controlDeny,
        sendMessage("process.stop", { job_id: record.id }),
      );
      expect(stopped.error, "stop is ungated on the agent").toBeUndefined();
      expect(skillResult(stopped)).toMatchObject({
        job_id: record.id,
        state: "exited",
      });
      const stoppedAgain = await post(
        harness.port,
        controlDeny,
        sendMessage("process.stop", { job_id: record.id }),
      );
      expect(stoppedAgain.error, "stop is idempotent").toBeUndefined();
      expect(skillResult(stoppedAgain)).toMatchObject({
        job_id: record.id,
        state: "exited",
      });

      // Unknown job ids are -32103 for both, never a signal to a PID.
      const missingJob = "00000000-0000-4000-8000-000000000000";
      for (const skill of ["process.stop", "session.abort"]) {
        const unknown = await post(
          harness.port,
          swarmCaller,
          sendMessage(skill, { job_id: missingJob }),
        );
        expect(
          unknown.error?.code,
          `${skill} on an unknown job must be -32103`,
        ).toBe(-32103);
      }
    } finally {
      await harness.stop();
    }

    // The closed-gate CLI wiring: no JobManager is constructed at all.
    const noJobs = await startHarness({ withJobs: false });
    try {
      const read = await post(
        noJobs.port,
        swarmCaller,
        sendMessage("session.list"),
      );
      expect(
        read.error,
        "reads still work without a JobManager",
      ).toBeUndefined();
      for (const skill of ["process.stop", "session.abort"]) {
        const refused = await post(
          noJobs.port,
          swarmCaller,
          sendMessage(skill, { job_id: "missing" }),
        );
        expect(
          refused.error?.code,
          `${skill} without a JobManager must be -32004, not a policy denial`,
        ).toBe(-32004);
      }
      expectDenied(
        await post(
          noJobs.port,
          swarmCaller,
          sendMessage("process.spawn", spawnInput("no jobs", noJobs.project)),
        ),
        "process.spawn stays -32102 with the gate closed, JobManager or not",
      );
    } finally {
      await noJobs.stop();
    }
  }, 20_000);
});
