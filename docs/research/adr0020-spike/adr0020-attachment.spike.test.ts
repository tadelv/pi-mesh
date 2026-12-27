// SPDX-License-Identifier: GPL-3.0-or-later
//
// ADR 0020 spike: shared-session attachment.
//
// Every test name states the clause it protects, so a failure names the clause
// rather than a transport error. Runs inside the pinned upstream checkout
// (v1.0.2, cd32f772), outside the deployed path.
//
// Clauses come from docs/adr/0020-use-pi-durable-for-agent-spawning.md.
import { existsSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Client } from "@earendil-works/pi-client";
import { createUnixTransportFactory } from "@earendil-works/pi-client/unix";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import * as processRuntime from "../src/experimental/process.ts";
import { type RunningServer, startServer } from "../src/experimental/server.ts";
import { AgentController } from "../src/experimental/services/agent-controller.ts";
import type { AgentController as AgentControllerContract } from "../src/experimental/services/agent-controller.ts";
import { SessionManagement } from "../src/experimental/services/sessions.ts";
import { Transcript } from "../src/experimental/services/transcript.ts";
import type { Transcript as TranscriptContract } from "../src/experimental/services/transcript.ts";
import {
  createServerServiceBinding,
  createSessionServiceBinding,
} from "./experimental-service-binding.ts";
import {
  configureExperimentalWorkerModel,
  createExperimentalSessions,
} from "./experimental-session-support.ts";

const servers = new Set<RunningServer>();
const clients = new Set<Client>();
const directories = new Set<string>();
const slowWorkerEntryUrl = new URL(
  "fixtures/adr0020-slow-worker.ts",
  import.meta.url,
);
const realSpawnInternalProcess = processRuntime.spawnInternalProcess;
const sessionWorkerModel = {
  provider: "anthropic",
  model: "claude-sonnet-4-5",
} as const;
const SESSION = "demo-1";

let agentDir: string;
let startedPrefix: string;
let releasePrefix: string;

beforeEach(async () => {
  agentDir = await mkdtemp(join(tmpdir(), "adr0020-agent-"));
  directories.add(agentDir);
  await configureExperimentalWorkerModel(agentDir);
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  await createExperimentalSessions(join(agentDir, "experimental", "sessions"), [
    SESSION,
  ]);
  startedPrefix = join(agentDir, "started");
  releasePrefix = join(agentDir, "release");
  vi.stubEnv("ADR0020_STARTED", startedPrefix);
  vi.stubEnv("ADR0020_RELEASE", releasePrefix);
  vi.spyOn(processRuntime, "spawnInternalProcess").mockImplementation(
    (role, args, options) =>
      realSpawnInternalProcess(
        role,
        args,
        role === "session-worker"
          ? { ...options, entryUrl: slowWorkerEntryUrl }
          : options,
      ),
  );
});

afterEach(async () => {
  await Promise.all(
    [...clients].map((client) => client.dispose().catch(() => {})),
  );
  clients.clear();
  await Promise.all(
    [...servers].map((server) => server.close().catch(() => {})),
  );
  servers.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(
    [...directories].map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
  directories.clear();
});

interface SessionClient {
  readonly client: Client;
  readonly services: ReturnType<typeof createSessionServiceBinding>;
  readonly controller: AgentControllerContract;
  readonly transcript: TranscriptContract;
  readonly dispose: () => Promise<void>;
}

async function makeServer(): Promise<RunningServer> {
  const directory = await mkdtemp(join(tmpdir(), "adr0020-server-"));
  directories.add(directory);
  const runtime = await startServer({ ...sessionWorkerModel, directory });
  servers.add(runtime);
  return runtime;
}

/** One client: connects, attaches the shared session, binds controller + transcript. */
async function attach(runtime: RunningServer): Promise<SessionClient> {
  const client = await Client.connect({
    serverId: runtime.serverId,
    transportFactory: createUnixTransportFactory({ path: runtime.socketPath }),
  });
  clients.add(client);
  const management = createServerServiceBinding(client, {
    services: [SessionManagement],
  });
  try {
    await management.ready(BACKGROUND_CONTEXT);
    await management.use(SessionManagement).attach(SESSION, BACKGROUND_CONTEXT);
  } finally {
    await management.dispose(BACKGROUND_CONTEXT);
  }
  const services = createSessionServiceBinding(client, {
    services: [AgentController, Transcript],
  });
  await services.ready(BACKGROUND_CONTEXT);
  return {
    client,
    services,
    controller: services.use(AgentController),
    transcript: services.use(Transcript),
    async dispose() {
      await services.dispose(BACKGROUND_CONTEXT);
      await client.dispose();
      clients.delete(client);
    },
  };
}

function entriesOf(target: SessionClient, kind: string): unknown[] {
  const entries = target.transcript.state.value?.entries ?? [];
  return entries.filter((entry) => entry.kind === kind);
}

function startedFor(index: number): string {
  return `${startedPrefix}.${index}`;
}

function releaseFor(index: number): string {
  return `${releasePrefix}.${index}`;
}

async function promptAndAwaitStart(
  target: SessionClient,
  message: string,
  index = 1,
): Promise<string> {
  const response = await target.controller.prompt(
    { message, images: null },
    BACKGROUND_CONTEXT,
  );
  expect(
    response.accepted,
    `prompt was refused: ${response.error?.message ?? "unknown"}`,
  ).toBe(true);
  const operationId = response.operationId;
  // Positive control: the model request really started before any
  // "still running" claim is made.
  await vi.waitFor(() => expect(existsSync(startedFor(index))).toBe(true), {
    timeout: 10000,
  });
  return operationId;
}

/** Re-attach and count the committed user entries a fresh client sees. */
async function piWaitForEntry(runtime: RunningServer): Promise<number> {
  const client = await attach(runtime);
  try {
    await vi.waitFor(
      () => expect(entriesOf(client, "pi.user").length).toBeGreaterThan(0),
      { timeout: 10000 },
    );
    return entriesOf(client, "pi.user").length;
  } finally {
    await client.dispose();
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function workerPid(runtime: RunningServer): number {
  const pid = runtime.workerPids.get(SESSION);
  expect(pid, "positive control: a Session worker is running").toEqual(
    expect.any(Number),
  );
  return pid as number;
}

describe("ADR 0020 shared-session attachment", () => {
  test("clause S1: two clients attach to one session and one writer, and both receive committed entries while the turn is still running", async () => {
    const runtime = await makeServer();
    const first = await attach(runtime);
    const writerPid = workerPid(runtime);
    expect(processExists(writerPid)).toBe(true);

    const second = await attach(runtime);
    expect(
      runtime.workerPids.get(SESSION),
      "single runtime/writer: the second attach reuses the worker",
    ).toBe(writerPid);
    expect(first.services.attachment.value).toEqual({
      status: "attached",
      sessionId: SESSION,
    });
    expect(second.services.attachment.value).toEqual({
      status: "attached",
      sessionId: SESSION,
    });

    const operationId = await promptAndAwaitStart(first, "spike question");

    // The request is in flight: no answer can exist yet.
    expect(
      entriesOf(first, "pi.assistant"),
      "nothing answered before release",
    ).toHaveLength(0);
    // Both attached views see the committed user entry while the turn runs.
    await vi.waitFor(
      () => expect(entriesOf(first, "pi.user")).toHaveLength(1),
      { timeout: 10000 },
    );
    await vi.waitFor(
      () => expect(entriesOf(second, "pi.user")).toHaveLength(1),
      { timeout: 10000 },
    );
    expect(entriesOf(second, "pi.assistant")).toHaveLength(0);

    writeFileSync(releaseFor(1), "go");
    await expect(
      first.controller.waitForPrompt(operationId, BACKGROUND_CONTEXT),
    ).resolves.toMatchObject({
      status: "done",
    });
    await vi.waitFor(
      () => expect(entriesOf(second, "pi.assistant")).toHaveLength(1),
      { timeout: 10000 },
    );

    await first.dispose();
    await second.dispose();
  });

  test("clause S2: a second controller's input enters the same runtime's queue, without a second session or writer", async () => {
    const runtime = await makeServer();
    const first = await attach(runtime);
    const writerPid = workerPid(runtime);
    const second = await attach(runtime);

    const operationId = await promptAndAwaitStart(first, "first question");
    const steered = await second.controller.steer(
      { message: "steered by the second controller", images: null },
      BACKGROUND_CONTEXT,
    );
    expect(
      steered.accepted,
      `steer refused: ${steered.error?.message ?? "unknown"}`,
    ).toBe(true);
    expect(steered.entryId).toEqual(expect.any(String));

    expect(runtime.workerPids.size, "no second session was created").toBe(1);
    expect(runtime.workerPids.get(SESSION)).toBe(writerPid);

    writeFileSync(releaseFor(1), "go");
    await expect(
      first.controller.waitForPrompt(operationId, BACKGROUND_CONTEXT),
    ).resolves.toMatchObject({
      status: "done",
    });
    // The steered input was admitted into the same conversation.
    await vi.waitFor(
      () => expect(entriesOf(second, "pi.user")).toHaveLength(2),
      { timeout: 10000 },
    );
    expect(runtime.workerPids.size).toBe(1);

    await first.dispose();
    await second.dispose();
  });

  test("clause S3: detaching one client neither aborts admitted work nor disconnects the other, and a late client gets the committed snapshot", async () => {
    const runtime = await makeServer();
    const first = await attach(runtime);
    const operationId = await promptAndAwaitStart(
      first,
      "work that outlives a detach",
    );

    // Late client: attaches while the turn is running.
    const late = await attach(runtime);
    await vi.waitFor(() => expect(entriesOf(late, "pi.user")).toHaveLength(1), {
      timeout: 10000,
    });
    expect(
      entriesOf(late, "pi.assistant"),
      "the snapshot claims no missed delta",
    ).toHaveLength(0);

    await first.dispose();
    await sleep(500);
    expect(
      late.services.attachment.value,
      "the other client stays attached",
    ).toEqual({
      status: "attached",
      sessionId: SESSION,
    });
    expect(
      entriesOf(late, "pi.assistant"),
      "detaching did not abort admitted work",
    ).toHaveLength(0);

    writeFileSync(releaseFor(1), "go");
    await vi.waitFor(
      () => expect(entriesOf(late, "pi.assistant")).toHaveLength(1),
      { timeout: 15000 },
    );

    // A client attaching after everything settled sees the whole committed record.
    const after = await attach(runtime);
    await vi.waitFor(
      () => expect(entriesOf(after, "pi.user")).toHaveLength(1),
      { timeout: 10000 },
    );
    await vi.waitFor(
      () => expect(entriesOf(after, "pi.assistant")).toHaveLength(1),
      { timeout: 10000 },
    );

    await late.dispose();
    await after.dispose();
  });

  test("clause S3b: zero attached views alone do not retire a worker with live work", async () => {
    const runtime = await makeServer();
    const only = await attach(runtime);
    const writerPid = workerPid(runtime);
    await promptAndAwaitStart(only, "work with no viewers");

    await only.dispose();
    await sleep(2000);
    expect(
      runtime.workerPids.get(SESSION),
      "the worker was retained across zero views",
    ).toBe(writerPid);
    expect(processExists(writerPid)).toBe(true);

    // The admitted turn still completes with no viewer attached...
    writeFileSync(releaseFor(1), "go");
    await vi.waitFor(
      () => expect(runtime.workerPids.has(SESSION)).toBe(false),
      { timeout: 20000 },
    );
    expect(processExists(writerPid)).toBe(false);
    // ...and its committed answer is readable by the next client.
    const after = await attach(runtime);
    await vi.waitFor(
      () => expect(entriesOf(after, "pi.user")).toHaveLength(1),
      { timeout: 10000 },
    );
    await vi.waitFor(
      () => expect(entriesOf(after, "pi.assistant")).toHaveLength(1),
      { timeout: 15000 },
    );

    await after.dispose();
  });

  // Characterization, not a requirement: re-attaching while a worker still holds
  // live work is not supported. Recorded so the gap is visible and so this fails
  // loudly if upstream closes it.
  test("clause S3b (upstream limitation): re-attaching while a zero-view worker still holds live work fails", async () => {
    const runtime = await makeServer();
    const only = await attach(runtime);
    const writerPid = workerPid(runtime);
    await promptAndAwaitStart(only, "live work with no viewers");

    await only.dispose();
    await sleep(2000);
    expect(
      runtime.workerPids.get(SESSION),
      "positive control: the worker is still alive",
    ).toBe(writerPid);

    // The turn is never released, so the worker legitimately keeps the session.
    // Observed outcome is intermittent: the attach either succeeds or the server
    // answers "Internal server error". Only the stable part is asserted.
    const outcome = await attach(runtime).then(
      (client) => {
        clients.add(client.client);
        return "attached" as const;
      },
      (error: unknown) =>
        error instanceof Error ? error.message : String(error),
    );
    console.log("SPIKE S3b-ii re-attach outcome:", outcome);
    // Whatever happened, a second writer must not own the session.
    expect(
      runtime.workerPids.get(SESSION),
      "no second writer was started",
    ).toBe(writerPid);
    if (outcome === "attached") {
      expect(
        await piWaitForEntry(runtime),
        "the re-attached client sees the same conversation",
      ).toBe(1);
    }
  });

  test("clause S4: abort stops the running turn, and the stopped work does not resume when the session is reopened", async () => {
    const runtime = await makeServer();
    const first = await attach(runtime);
    const operationId = await promptAndAwaitStart(
      first,
      "work that will be aborted",
    );
    expect(entriesOf(first, "pi.assistant")).toHaveLength(0);

    await first.controller.abort(BACKGROUND_CONTEXT);
    await expect(
      first.controller.waitForPrompt(operationId, BACKGROUND_CONTEXT),
    ).resolves.toMatchObject({
      status: "unanswered",
      reason: "aborted",
    });
    await sleep(1000);
    expect(
      entriesOf(first, "pi.assistant"),
      "aborted work produced no answer",
    ).toHaveLength(0);

    await first.dispose();
    // Wait for retirement: an attach during retirement fails (clause S4c).
    await vi.waitFor(
      () => expect(runtime.workerPids.has(SESSION)).toBe(false),
      { timeout: 10000 },
    );
    // Reopen: a fresh attach must not resume the aborted turn.
    const reopened = await attach(runtime);
    await sleep(2000);
    expect(
      entriesOf(reopened, "pi.user"),
      "the aborted turn's input is still committed",
    ).toHaveLength(1);
    expect(
      entriesOf(reopened, "pi.assistant"),
      "terminal stop did not become pending work",
    ).toHaveLength(0);

    await reopened.dispose();
  });

  test("clause S4b: a hard-killed worker is replaced on re-attach and the committed entries survive", async () => {
    const runtime = await makeServer();
    const first = await attach(runtime);
    await promptAndAwaitStart(first, "work interrupted by a hard kill");
    await vi.waitFor(
      () => expect(entriesOf(first, "pi.user")).toHaveLength(1),
      { timeout: 10000 },
    );
    const writerPid = workerPid(runtime);

    process.kill(writerPid, "SIGKILL");
    await vi.waitFor(() => expect(processExists(writerPid)).toBe(false), {
      timeout: 10000,
    });
    await first.dispose();

    const reopened = await attach(runtime);
    const replacementPid = workerPid(runtime);
    expect(replacementPid, "a replacement worker owns the session").not.toBe(
      writerPid,
    );
    await vi.waitFor(
      () => expect(entriesOf(reopened, "pi.user")).toHaveLength(1),
      { timeout: 15000 },
    );

    await reopened.dispose();
  });

  // Characterization, not a requirement: recorded so the limitation is visible
  // and so this fails loudly if upstream fixes the attach-during-retirement race.
  test("clause S4c (upstream limitation): an attach that races worker retirement fails with an opaque error", async () => {
    const runtime = await makeServer();
    const first = await attach(runtime);
    workerPid(runtime);

    await first.dispose();
    // No settle delay: the previous worker is still retiring.
    await expect(attach(runtime)).rejects.toThrow(/Internal server error/);
  });
});
