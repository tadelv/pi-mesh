// SPDX-License-Identifier: GPL-3.0-or-later

// M1.3 slice 4 (ADR 0024): origin binding and revocation through the REAL
// signed server path. Jobs bind the authenticated principal's actual kind and
// exact id at spawn/resume/handoff; remote known-id steer/set_model fail closed
// on an inactive/unregistered/expired lease unless the caller is the verified
// paired origin with the current execution grant; emergency abort/stop remain
// available to authenticated peers; removing the paired credential revokes new
// requests; and a swarm label matching a paired id is never promoted to that
// origin.

import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { utimes } from "node:fs/promises";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAgentServer,
  createPiSpawner,
  createSkillRegistry,
  JobManager,
  parseSpawnPolicy,
  SessionPresence,
  signedHeaders,
} from "../src/index.js";
import { sessionDirectory } from "../src/sessions.js";

const SESSION_ID = "123e4567-e89b-42d3-a456-426614174099";
const SERVER_ID = "11111111-1111-4111-8111-111111111111";
const PEER_ID = "22222222-2222-4222-8222-222222222222";
const CONTROL_ALLOW_ID = "44444444-4444-4444-8444-444444444444";
const CONTROL_DENY_ID = "55555555-5555-4555-8555-555555555555";
const KEY = Buffer.from("pi-mesh-vector-key-0123456789abc");
const CONTROL_ALLOW_KEY = Buffer.alloc(32, 7);
const CONTROL_DENY_KEY = Buffer.alloc(32, 8);
const MODEL = { id: "m1", provider: "p1", name: "Model One" };
const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const temporaryDirectories: string[] = [];
let credentialTicks = 0;

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

const serverIdentity = { peerId: SERVER_ID, name: "origin-server" };
const swarmCaller = { key: KEY, identity: { peerId: PEER_ID, name: "peer" } };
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
      status?: { message?: { parts?: { data?: { result?: unknown } }[] } };
    };
    message?: { parts?: { data?: { result?: unknown } }[] };
  };
  error?: {
    code?: number;
    message?: string;
    data?: { details?: { reason?: string }[] };
  };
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
      } else if (command.type === "get_available_models") {
        response(command.id, { success: true, data: { models: [${JSON.stringify(MODEL)}] } });
      } else if (command.type === "set_model") {
        if (command.provider !== "p1" || command.modelId !== "m1") {
          response(command.id, { success: false, error: "Model not found" });
        } else {
          appendFileSync(join(process.cwd(), "accepted-models.jsonl"), JSON.stringify(command.provider + "/" + command.modelId) + "\\n");
          response(command.id, { success: true, data: ${JSON.stringify(MODEL)} });
        }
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

async function writeCredentials(
  path: string,
  entries: { controlId: string; credential: Uint8Array }[],
): Promise<void> {
  await writeFile(
    path,
    `${JSON.stringify({
      credentials: entries.map((entry) => ({
        controlId: entry.controlId,
        credential: Buffer.from(entry.credential).toString("base64"),
        pairedAt: new Date().toISOString(),
      })),
    })}\n`,
    { mode: 0o600 },
  );
  const later = new Date(Date.now() + 5_000 * ++credentialTicks);
  await utimes(path, later, later);
}

type Harness = {
  jobs: JobManager;
  presence: SessionPresence;
  advance(ms: number): void;
  port: number;
  project: string;
  root: string;
  sessionsRoot: string;
  credentialsPath: string;
  stop: () => Promise<void>;
};

async function startHarness(
  options: {
    policyValue?: string;
    withJobs?: boolean;
  } = {},
): Promise<Harness> {
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), "pi-mesh-origin-")),
  );
  temporaryDirectories.push(parent);
  const root = join(parent, "workspace");
  const project = join(root, "project");
  const sessionsRoot = join(parent, "sessions");
  const credentialsPath = join(parent, "control-credentials.json");
  const binary = join(parent, "pi-origin-fixture.mjs");
  await mkdir(project, { recursive: true });
  await mkdir(sessionsRoot, { recursive: true });
  await writeFile(binary, fixtureSource());
  await chmod(binary, 0o755);
  await writeCredentials(credentialsPath, [
    { controlId: CONTROL_ALLOW_ID, credential: CONTROL_ALLOW_KEY },
    { controlId: CONTROL_DENY_ID, credential: CONTROL_DENY_KEY },
  ]);

  const withJobs = options.withJobs ?? true;
  const jobs = withJobs
    ? new JobManager({
        spawnJob: createPiSpawner({
          workspaceRoot: root,
          piBinary: binary,
          sessionsRoot,
          readinessTimeoutMs: 2_000,
          logger,
        }),
        unacknowledgedTtlMs: 5_000,
        logger,
      })
    : (undefined as unknown as JobManager);
  let now = 0;
  const presence = new SessionPresence({ now: () => now });
  const skillRegistry = createSkillRegistry({
    ...(withJobs ? { jobs } : {}),
    presence,
    workspaceRoot: root,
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
    presence,
    ...(withJobs ? { jobs } : {}),
    controlCredentialsPath: credentialsPath,
    spawnPolicy: parseSpawnPolicy(options.policyValue, ""),
  });
  const address = await server.start();
  return {
    jobs,
    presence,
    advance(ms: number) {
      now += ms;
    },
    port: address.port,
    project,
    root,
    sessionsRoot,
    credentialsPath,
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
        messageId: "origin-message",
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

async function ledger(project: string, file: string): Promise<string[]> {
  try {
    const raw = await readFile(join(project, file), "utf8");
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

function expectUnauthorized(response: RpcResponse, clause: string): void {
  expect(response.error?.code, clause).toBe(-32100);
}

describe("M1.3 slice 4 origin binding, revocation and lease fail-closed", () => {
  it("binds spawn and handoff to the direct caller's actual principal kind and exact id", async () => {
    const harness = await startHarness({ policyValue: "*" });
    try {
      const controlSpawn = await post(
        harness.port,
        controlAllow,
        sendMessage(
          "process.spawn",
          spawnInput("control origin spawn", harness.project),
        ),
      );
      expect(controlSpawn.error).toBeUndefined();
      const controlJob = (skillResult(controlSpawn) as { job_id: string })
        .job_id;

      const controlHandoff = await post(
        harness.port,
        controlAllow,
        sendMessage("mesh.handoff", handoffInput("control origin handoff")),
      );
      expect(controlHandoff.error).toBeUndefined();
      const handoffTask = controlHandoff.result?.task as
        | {
            status?: {
              message?: { parts?: { data?: { result?: unknown } }[] };
            };
          }
        | undefined;
      const handoffJobId = (
        handoffTask?.status?.message?.parts?.[0]?.data?.result as
          { job_id?: string } | undefined
      )?.job_id as string;

      const peerSpawn = await post(
        harness.port,
        swarmCaller,
        sendMessage(
          "process.spawn",
          spawnInput("peer origin spawn", harness.project),
        ),
      );
      expect(peerSpawn.error).toBeUndefined();
      const peerJob = (skillResult(peerSpawn) as { job_id: string }).job_id;

      await waitFor(
        async () =>
          (await ledger(harness.project, "accepted-prompts.jsonl")).includes(
            "peer origin spawn",
          ),
        "peer spawn prompt",
      );
      const records = harness.jobs.list();
      const byId = (id: string) => records.find((job) => job.id === id);
      expect(byId(controlJob)?.peerId).toBe(CONTROL_ALLOW_ID);
      expect(byId(controlJob)?.originKind).toBe("control");
      expect(byId(handoffJobId)?.peerId).toBe(CONTROL_ALLOW_ID);
      expect(byId(handoffJobId)?.originKind).toBe("control");
      expect(byId(peerJob)?.peerId).toBe(PEER_ID);
      expect(byId(peerJob)?.originKind).toBe("peer");
    } finally {
      await harness.stop();
    }
  }, 20_000);

  it("binds session.resume to the swarm peer origin, never promoted to control", async () => {
    const harness = await startHarness({ policyValue: "*" });
    try {
      const directory = sessionDirectory(harness.project, harness.sessionsRoot);
      await mkdir(directory, { recursive: true });
      const sessionFile = join(directory, `${SESSION_ID}.jsonl`);
      await writeFile(
        sessionFile,
        `${JSON.stringify({ type: "session", version: 3, id: SESSION_ID, timestamp: "2025-01-01T00:00:00.000Z", cwd: harness.project })}\n`,
      );
      const resumed = await post(
        harness.port,
        swarmCaller,
        sendMessage("session.resume", {
          session_id: SESSION_ID,
          acknowledge_concurrent_writers: true,
        }),
      );
      expect(
        resumed.error,
        "the swarm caller has the gate grant and a valid session file",
      ).toBeUndefined();
      const jobId = (skillResult(resumed) as { job_id: string }).job_id;
      const record = harness.jobs.list().find((job) => job.id === jobId);
      expect(record?.peerId).toBe(PEER_ID);
      expect(record?.originKind).toBe("peer");
      expect(
        await ledger(harness.project, "accepted-prompts.jsonl"),
        "resume sends no prompt",
      ).toEqual([]);
    } finally {
      await harness.stop();
    }
  }, 20_000);

  it("fails closed on inactive, expired and withdrawn leases; preserves the paired origin, revocation, same-label wrong-kind refusal, lease re-entry and emergency stop/abort", async () => {
    const harness = await startHarness({ policyValue: "*" });
    try {
      const spawned = await post(
        harness.port,
        controlAllow,
        sendMessage(
          "process.spawn",
          spawnInput("origin task", harness.project),
        ),
      );
      expect(spawned.error).toBeUndefined();
      const jobId = (skillResult(spawned) as { job_id: string }).job_id;
      await waitFor(
        async () =>
          (await ledger(harness.project, "accepted-prompts.jsonl")).includes(
            "origin task",
          ),
        "origin spawn prompt",
      );

      const steer = (signer: Signer, message: string) =>
        post(
          harness.port,
          signer,
          sendMessage("session.steer", { job_id: jobId, message }),
        );
      const setModel = (signer: Signer) =>
        post(
          harness.port,
          signer,
          sendMessage("session.set_model", {
            job_id: jobId,
            provider: MODEL.provider,
            model_id: MODEL.id,
          }),
        );
      const prompts = () => ledger(harness.project, "accepted-prompts.jsonl");
      const models = () => ledger(harness.project, "accepted-models.jsonl");

      // Signed visibility positive/negative without a lease: only the actual
      // paired origin sees its job; others fail closed.
      const originList = await post(
        harness.port,
        controlAllow,
        sendMessage("process.list"),
      );
      expect(
        (skillResult(originList) as { jobs: { job_id: string }[] }).jobs.map(
          (job) => job.job_id,
        ),
      ).toEqual([jobId]);
      for (const signer of [controlDeny, swarmCaller]) {
        const list = await post(
          harness.port,
          signer,
          sendMessage("process.list"),
        );
        expect(
          (skillResult(list) as { jobs: { job_id: string }[] }).jobs,
          "non-origin sees no unleased job",
        ).toEqual([]);
      }

      // Inactive/unregistered lease: fail closed for non-origin callers.
      expectUnauthorized(
        await steer(controlDeny, "deny steer"),
        "a different paired control cannot steer an inactive-lease job",
      );
      expectUnauthorized(
        await setModel(controlDeny),
        "a different paired control cannot set_model on an inactive-lease job",
      );
      expectUnauthorized(
        await steer(swarmCaller, "peer steer inactive"),
        "a swarm peer cannot steer an inactive-lease job",
      );
      expectUnauthorized(
        await setModel(swarmCaller),
        "a swarm peer cannot set_model an inactive-lease job",
      );

      // The verified initiating paired origin keeps control without a lease.
      const originSteer = await steer(controlAllow, "origin steer");
      expect(originSteer.error).toBeUndefined();
      expect(skillResult(originSteer)).toMatchObject({ success: true });
      const originModel = await setModel(controlAllow);
      expect(originModel.error).toBeUndefined();
      await waitFor(
        async () => (await prompts()).includes("origin steer"),
        "origin steer prompt",
      );
      await waitFor(
        async () => (await models()).includes("p1/m1"),
        "origin set_model wire effect",
      );

      // Active lease allows collaboration; expiry denies; re-entry allows.
      harness.presence.register(SESSION_ID, "origin-test");
      const activeSteer = await steer(swarmCaller, "active steer");
      expect(activeSteer.error).toBeUndefined();
      await waitFor(
        async () => (await prompts()).includes("active steer"),
        "active steer prompt",
      );
      harness.advance(46_000);
      expectUnauthorized(
        await steer(swarmCaller, "expired steer"),
        "expired lease refuses remote steer",
      );
      harness.presence.register(SESSION_ID, "origin-test");
      const reentrySteer = await steer(swarmCaller, "reentry steer");
      expect(reentrySteer.error).toBeUndefined();
      await waitFor(
        async () => (await prompts()).includes("reentry steer"),
        "re-entry steer prompt",
      );
      harness.presence.withdraw(SESSION_ID, "origin-test");
      expectUnauthorized(
        await steer(swarmCaller, "withdrawn steer"),
        "withdrawn lease refuses remote steer",
      );

      // Revocation: removing the paired credential makes new requests fail at
      // authentication, and a swarm-signed caller claiming the SAME label is
      // authenticated as a peer and must not inherit the control origin.
      await writeCredentials(harness.credentialsPath, [
        { controlId: CONTROL_DENY_ID, credential: CONTROL_DENY_KEY },
      ]);
      expectUnauthorized(
        await post(
          harness.port,
          controlAllow,
          sendMessage("session.steer", { job_id: jobId, message: "revoked" }),
        ),
        "a revoked paired origin loses access on a new request",
      );
      const sameLabelWrongKind = {
        key: KEY,
        identity: { peerId: CONTROL_ALLOW_ID, name: "swarm-claim" },
      };
      expectUnauthorized(
        await steer(sameLabelWrongKind, "same label wrong kind steer"),
        "a swarm label matching the paired id is not the paired origin",
      );
      expectUnauthorized(
        await setModel(sameLabelWrongKind),
        "a swarm label matching the paired id cannot set_model the control-origin job",
      );
      const wrongKindList = await post(
        harness.port,
        sameLabelWrongKind,
        sendMessage("process.list"),
      );
      expect(
        (skillResult(wrongKindList) as { jobs: unknown[] }).jobs,
        "same-label wrong-kind also loses origin visibility",
      ).toEqual([]);

      // Emergency control remains for authenticated peers, ungated, idempotent.
      const aborted = await post(
        harness.port,
        swarmCaller,
        sendMessage("session.abort", { job_id: jobId }),
      );
      expect(aborted.error).toBeUndefined();
      expect(skillResult(aborted)).toMatchObject({ success: true });
      await waitFor(
        () =>
          harness.jobs.output(jobId).some((line) => line.trim() === "abort=1"),
        "abort reached the fixture",
      );
      const stopped = await post(
        harness.port,
        controlDeny,
        sendMessage("process.stop", { job_id: jobId }),
      );
      expect(stopped.error).toBeUndefined();
      expect(skillResult(stopped)).toMatchObject({
        job_id: jobId,
        state: "exited",
      });
      const stoppedAgain = await post(
        harness.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: jobId }),
      );
      expect(stoppedAgain.error).toBeUndefined();
      expect(skillResult(stoppedAgain)).toMatchObject({
        job_id: jobId,
        state: "exited",
      });

      expect(
        await prompts(),
        "refusals added no transcript turn; only accepted steers changed the fixture",
      ).toEqual([
        "origin task",
        "origin steer",
        "active steer",
        "reentry steer",
      ]);
      expect(
        await models(),
        "refused set_model calls never reached Pi; only the origin's accepted change did",
      ).toEqual(["p1/m1"]);
    } finally {
      await harness.stop();
    }
  }, 30_000);

  it("keeps the execution gate first for a control-origin job when the machine has no grant", async () => {
    const harness = await startHarness();
    try {
      const record = await harness.jobs.startReady({
        peerId: CONTROL_ALLOW_ID,
        originKind: "control",
        project: "project",
        cwd: harness.project,
        name: "closed gate origin",
      });
      for (const response of [
        await post(
          harness.port,
          controlAllow,
          sendMessage("session.steer", {
            job_id: record.id,
            message: "gate closed steer",
          }),
        ),
        await post(
          harness.port,
          controlAllow,
          sendMessage("session.set_model", {
            job_id: record.id,
            provider: MODEL.provider,
            model_id: MODEL.id,
          }),
        ),
      ]) {
        expect(response.error?.code).toBe(-32102);
        expect(response.error?.data?.details?.[0]?.reason).toBe(
          "PI_MESH_SPAWN_DENIED",
        );
      }
      expect(
        await ledger(harness.project, "accepted-prompts.jsonl"),
        "gate refusals add no turn",
      ).toEqual([]);
      expect(
        await ledger(harness.project, "accepted-models.jsonl"),
        "gate refusals add no model change",
      ).toEqual([]);

      // Ungated emergency control still works for an authenticated peer.
      const stopped = await post(
        harness.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: record.id }),
      );
      expect(stopped.error).toBeUndefined();
      expect(skillResult(stopped)).toMatchObject({ state: "exited" });
    } finally {
      await harness.stop();
    }
  }, 20_000);

  it("re-checks the lease after awaiting the model catalog: an opt-out during the catalog wait blocks set_model, and the positive control still applies it", async () => {
    const parent = await realpath(
      await mkdtemp(join(tmpdir(), "pi-mesh-model-race-")),
    );
    temporaryDirectories.push(parent);
    const root = join(parent, "workspace");
    const sessionsRoot = join(parent, "sessions");
    await mkdir(root, { recursive: true });
    await mkdir(sessionsRoot, { recursive: true });

    // One run of the same race with the catalog read held open: the test
    // decides exactly when the awaited reply lands, so the outcome cannot be
    // timing-dependent. `optOutDuringCatalog` is the only variable between the
    // negative case and the positive control.
    const run = async (optOutDuringCatalog: boolean) => {
      const presence = new SessionPresence();
      const commands: string[] = [];
      let releaseCatalog: (() => void) | undefined;
      const record = {
        id: "race-job",
        state: "running",
        sessionId: SESSION_ID,
        peerId: CONTROL_ALLOW_ID,
        originKind: "control" as const,
      };
      const jobs = {
        get: (id: string) => (id === record.id ? record : undefined),
        list: () => [record],
        send: async (_id: string, command: { type: string }) => {
          commands.push(command.type);
          if (command.type === "get_available_models") {
            await new Promise<void>((resolve) => {
              releaseCatalog = resolve;
            });
            return { data: { models: [MODEL] } };
          }
          return { data: { ...MODEL } };
        },
      };
      const skills = createSkillRegistry({
        jobs: jobs as unknown as JobManager,
        presence,
        workspaceRoot: root,
        sessionsRoot,
        runsTmp: root,
      });
      try {
        presence.register(SESSION_ID, "race-instance");
        const pending = skills.invoke("session.set_model", {
          job_id: record.id,
          provider: MODEL.provider,
          model_id: MODEL.id,
          // A swarm peer, not the job's paired origin: its only authority is
          // the live lease, so withdrawing it must revoke the write.
          _peerId: PEER_ID,
          _principalKind: "peer",
        });
        await waitFor(
          () => releaseCatalog !== undefined,
          "model catalog read to start",
        );
        if (optOutDuringCatalog) presence.withdraw(SESSION_ID, "race-instance");
        releaseCatalog!();
        const settled = await pending.then(
          (value) => ({ ok: true as const, value }),
          (error: unknown) => ({ ok: false as const, error }),
        );
        return { commands, settled };
      } finally {
        await skills.close();
      }
    };

    const optedOut = await run(true);
    expect(
      optedOut.settled.ok,
      "set_model after an opt-out during the catalog wait must be refused",
    ).toBe(false);
    expect(
      (optedOut.settled as { error?: { code?: number } }).error?.code,
      "the late refusal is the lease/origin refusal",
    ).toBe(-32100);
    expect(
      optedOut.commands,
      "the opt-out changed no model: the write never reached Pi",
    ).toEqual(["get_available_models"]);

    // Positive control: the very same call with the lease still live must
    // reach set_model, so the refusal above is the re-check and not a stub
    // that swallows the write.
    const live = await run(false);
    expect(
      live.settled.ok,
      "positive control: an active lease still applies the model",
    ).toBe(true);
    expect(
      live.commands,
      "positive control: the catalog read was followed by the write",
    ).toEqual(["get_available_models", "set_model"]);
    expect(
      (live.settled as { value?: unknown }).value,
      "positive control: Pi's set_model answer is returned",
    ).toEqual({ ...MODEL });
  }, 20_000);

  it("refuses a malformed origin marker on session.resume without leaving the session guard stuck", async () => {
    const parent = await realpath(
      await mkdtemp(join(tmpdir(), "pi-mesh-resume-guard-")),
    );
    temporaryDirectories.push(parent);
    const root = join(parent, "workspace");
    const project = join(root, "project");
    const sessionsRoot = join(parent, "sessions");
    await mkdir(project, { recursive: true });
    await mkdir(sessionsRoot, { recursive: true });
    const directory = sessionDirectory(project, sessionsRoot);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, `${SESSION_ID}.jsonl`),
      `${JSON.stringify({ type: "session", version: 3, id: SESSION_ID, timestamp: "2025-01-01T00:00:00.000Z", cwd: project })}\n`,
    );
    const started: unknown[] = [];
    const jobs = {
      list: () => [],
      startReady: async (spec: unknown) => {
        started.push(spec);
        return { id: "resumed-job", pid: 4242, sessionId: SESSION_ID };
      },
    };
    const skills = createSkillRegistry({
      jobs: jobs as unknown as JobManager,
      workspaceRoot: root,
      sessionsRoot,
      runsTmp: root,
    });
    try {
      const resume = (markers: Record<string, unknown>) =>
        skills.invoke("session.resume", {
          session_id: SESSION_ID,
          acknowledge_concurrent_writers: true,
          ...markers,
        });
      const malformed = await resume({ _principalKind: "peer" }).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      );
      expect(
        malformed.ok,
        "a partial principal marker is refused before any resume starts",
      ).toBe(false);
      expect(
        (malformed as { error?: { code?: number } }).error?.code,
        "the refusal is the malformed-marker input error",
      ).toBe(-32602);
      expect(started, "the malformed call started no job").toEqual([]);

      // The refused call must not have claimed the per-session resume guard:
      // the very next resume of the same id still succeeds.
      const valid = await resume({
        _peerId: PEER_ID,
        _principalKind: "peer",
      });
      expect(
        valid,
        "the refused call left the session guard unclaimed",
      ).toMatchObject({ job_id: "resumed-job", session_id: SESSION_ID });
      expect(started).toHaveLength(1);
    } finally {
      await skills.close();
    }
  }, 20_000);
});
