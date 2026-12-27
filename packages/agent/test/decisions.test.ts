// SPDX-License-Identifier: GPL-3.0-or-later

// M2 (ADR 0026): interactive job decisions through the REAL signed server path
// (loopback HTTP, the one execution gate, the real JobManager and a real child
// process). These pin the clauses the roadmap names:
// - unattended jobs keep immediate cancellation; interactive mode is an
//   explicit paired-control opt-in and never available to a swarm-origin spawn;
// - real Pi choice/input/confirm are answered with exact typed matching, one
//   write, a receipt recording actor/authority/grant and no response text;
// - pending items survive client disconnects (no connection state), race
//   second answers are rejected, expiry/abort/stop/exit retire handles;
// - standing policies delegate only within trusted structured scope and exact
//   paired delegate identity, overrides replace one live job only, lookalike /
//   revoked / out-of-scope / conflicting / unowned questions require the owner,
//   and a single race resolves once with the winner attributed;
// - closed gate (-32102) and non-confidential transport (-32110) refuse the
//   decision skills before any handler runs.

import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAgentServer,
  createPiSpawner,
  createSkillRegistry,
  JobManager,
  parseSpawnPolicy,
  sessionDirectory,
  SessionPresence,
  signedHeaders,
  type JobReporter,
} from "../src/index.js";

const SESSION_ID = "123e4567-e89b-42d3-a456-426614174099";
const SERVER_ID = "11111111-1111-4111-8111-111111111111";
const SWARM_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_ID = "44444444-4444-4444-8444-444444444444";
const DELEGATE_ID = "55555555-5555-4555-8555-555555555555";
const STRANGER_ID = "66666666-6666-4666-8666-666666666666";
/**
 * Lettered UUIDs (ADR 0034): every position that has a case carries a hex
 * letter, so the uppercase and lowercase spellings differ by bytes. The ids
 * above are digits-only and cannot show a case-sensitivity defect at all.
 */
const LETTERED_OWNER_ID = "ABCDEF01-2345-4678-9ABC-DEF012345678";
const LETTERED_DELEGATE_ID = "ABCDEF02-2345-4678-9ABC-DEF012345679";
const KEY = Buffer.from("pi-mesh-vector-key-0123456789abc");
const OWNER_KEY = Buffer.alloc(32, 11);
const DELEGATE_KEY = Buffer.alloc(32, 12);
const STRANGER_KEY = Buffer.alloc(32, 13);
const LETTERED_OWNER_KEY = Buffer.alloc(32, 21);
const LETTERED_DELEGATE_KEY = Buffer.alloc(32, 22);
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

const serverIdentity = { peerId: SERVER_ID, name: "decision-server" };
type Signer = { key: Uint8Array; identity: { peerId: string; name: string } };
const owner: Signer = {
  key: OWNER_KEY,
  identity: { peerId: OWNER_ID, name: "owner" },
};
const delegate: Signer = {
  key: DELEGATE_KEY,
  identity: { peerId: DELEGATE_ID, name: "delegate" },
};
const stranger: Signer = {
  key: STRANGER_KEY,
  identity: { peerId: STRANGER_ID, name: "stranger" },
};
const swarmCaller: Signer = {
  key: KEY,
  identity: { peerId: SWARM_ID, name: "swarm" },
};
const letteredOwner: Signer = {
  // Signs with the uppercase spelling of its paired id.
  key: LETTERED_OWNER_KEY,
  identity: { peerId: LETTERED_OWNER_ID, name: "lettered-owner" },
};
const letteredDelegate: Signer = {
  // Signs with the lowercase spelling while a grant names the uppercase one.
  key: LETTERED_DELEGATE_KEY,
  identity: { peerId: LETTERED_DELEGATE_ID.toLowerCase(), name: "delegate" },
};

type RpcResponse = {
  result?: {
    message?: { parts?: { data?: { result?: unknown } }[] };
    task?: {
      status?: { message?: { parts?: { data?: { result?: unknown } }[] } };
    };
  };
  error?: {
    code?: number;
    message?: string;
    data?: { details?: { reason?: string }[] };
  };
};

function fixtureSource(): string {
  return `#!/usr/bin/env node
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
const resumeIndex = process.argv.indexOf("--session");
const sessionFile = resumeIndex === -1 ? join(process.cwd(), "session.jsonl") : process.argv[resumeIndex + 1];
const sessionId = resumeIndex === -1 ? ${JSON.stringify(SESSION_ID)} : JSON.parse(readFileSync(sessionFile, "utf8").split("\\n")[0]).id;
let input = "";
const write = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
const response = (id, value) => write({ type: "response", id, ...value });
let dialogCounter = 0;
const ledger = (file, value) =>
  appendFileSync(join(process.cwd(), file), JSON.stringify(value) + "\\n");
const emitDialog = (method, extra) => {
  const id = "dialog-" + (++dialogCounter);
  write({ type: "extension_ui_request", id, method, ...extra });
};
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
            sessionId,
            sessionFile,
          },
        });
      } else if (command.type === "prompt") {
        ledger("accepted-prompts.jsonl", command.message);
        response(command.id, { success: true, accepted: true });
        if (typeof command.message === "string" && command.message.startsWith("ASK ")) {
          const parts = command.message.split(" ");
          const method = parts[1];
          const timeoutPart = parts.find((part) => part.startsWith("timeout="));
          const timeout = timeoutPart === undefined ? undefined : Number(timeoutPart.slice(8));
          const withTimeout = timeout === undefined || !Number.isFinite(timeout)
            ? {}
            : { timeout };
          if (method === "confirm") {
            emitDialog("confirm", { title: "Approve?", message: "harmless action", ...withTimeout });
          } else if (method === "select") {
            emitDialog("select", { title: "Pick one", options: ["alpha", "beta"], ...withTimeout });
          } else if (method === "input") {
            emitDialog("input", { title: "Name?", placeholder: "enter a name", defaultValue: "x", ...withTimeout });
          } else if (method === "editor") {
            emitDialog("editor", { title: "Edit text" });
          }
          if (parts.includes("exit")) {
            setTimeout(() => process.exit(0), 250);
          }
        }
      } else if (command.type === "extension_ui_response") {
        ledger("responses.jsonl", {
          id: command.id,
          ...(command.value === undefined ? {} : { value: command.value }),
          ...(command.confirmed === undefined ? {} : { confirmed: command.confirmed }),
          ...(command.cancelled === undefined ? {} : { cancelled: command.cancelled }),
        });
      } else if (command.type === "abort") {
        ledger("aborts.jsonl", 1);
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

/** A harness whose paired control credentials carry lettered ids. */
async function startLetteredHarness(): Promise<Harness> {
  const h = await startHarness();
  await writeCredentials(h.credentialsPath, [
    { controlId: LETTERED_OWNER_ID, credential: LETTERED_OWNER_KEY },
    { controlId: LETTERED_DELEGATE_ID, credential: LETTERED_DELEGATE_KEY },
  ]);
  return h;
}

type Harness = {
  jobs: JobManager;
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
    confidential?: boolean;
    implicitWorkspace?: boolean;
  } = {},
): Promise<Harness> {
  const parent = await realpath(
    await mkdtemp(join(tmpdir(), "pi-mesh-decisions-")),
  );
  temporaryDirectories.push(parent);
  const root = join(parent, "workspace");
  const project = join(root, "project");
  const sessionsRoot = join(parent, "sessions");
  const credentialsPath = join(parent, "control-credentials.json");
  const binary = join(parent, "pi-decisions-fixture.mjs");
  await mkdir(project, { recursive: true });
  await mkdir(sessionsRoot, { recursive: true });
  await writeFile(binary, fixtureSource());
  await chmod(binary, 0o755);
  await writeCredentials(credentialsPath, [
    { controlId: OWNER_ID, credential: OWNER_KEY },
    { controlId: DELEGATE_ID, credential: DELEGATE_KEY },
    { controlId: STRANGER_ID, credential: STRANGER_KEY },
  ]);
  const jobs = new JobManager({
    spawnJob: createPiSpawner({
      workspaceRoot: root,
      piBinary: binary,
      sessionsRoot,
      readinessTimeoutMs: 2_000,
      logger,
    }),
    unacknowledgedTtlMs: 5_000,
    perPeerStartLimit: { limit: 100, windowMs: 60_000 },
    logger,
  });
  const presence = new SessionPresence();
  const skillRegistry = createSkillRegistry({
    jobs,
    presence,
    workspaceRoot: options.implicitWorkspace ? "" : root,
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
    jobs,
    controlCredentialsPath: credentialsPath,
    spawnPolicy: parseSpawnPolicy(options.policyValue ?? "*", ""),
    ...(options.confidential === false ? { confidential: () => false } : {}),
  });
  const address = await server.start();
  return {
    jobs,
    port: address.port,
    project,
    root,
    sessionsRoot,
    credentialsPath,
    stop: async () => {
      await server.stop();
      await jobs.shutdown();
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
        messageId: "decision-message",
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

type ReceiptView = {
  handle: string;
  job_id: string;
  outcome: string;
  actor: { kind: string; id: string } | null;
  authority: string | null;
  grant_id: string | null;
  pi_acknowledged: boolean;
};
type DecisionView = {
  handle: string;
  job_id: string;
  method: string;
  options?: string[];
  placeholder?: string;
  authority?: string;
  answerable: boolean;
};
type SkillResult = {
  job_id: string;
  receipt: ReceiptView;
  standing: { id: string; delegate_id: string }[];
  decisions: DecisionView[];
  receipts: ReceiptView[];
};
type LedgerEntry = {
  id?: string;
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
};

function skillResult(response: RpcResponse): SkillResult {
  return (response.result?.message?.parts?.[0]?.data?.result ??
    response.result?.task?.status?.message?.parts?.[0]?.data
      ?.result) as SkillResult;
}

async function ledger(project: string, file: string): Promise<LedgerEntry[]> {
  try {
    const raw = await readFile(join(project, file), "utf8");
    return raw
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as LedgerEntry);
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
  ms = 3_000,
): Promise<void> {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(15);
  }
}

async function spawnInteractive(
  h: Harness,
  prompt: string,
  options: {
    project?: string;
    cwd?: string;
    interactive?: boolean;
    signer?: Signer;
  } = {},
): Promise<string> {
  const res = await post(
    h.port,
    options.signer ?? owner,
    sendMessage("process.spawn", {
      project: options.project ?? "project",
      cwd: options.cwd ?? h.project,
      prompt,
      interactive: options.interactive ?? true,
    }),
  );
  expect(res.error, `spawn ${prompt}`).toBeUndefined();
  return (skillResult(res) as { job_id: string }).job_id;
}

async function listDecisions(
  h: Harness,
  signer: Signer = owner,
  input: Record<string, unknown> = {},
): Promise<{
  decisions: DecisionView[];
  receipts: ReceiptView[];
  error?: RpcResponse["error"];
}> {
  const res = await post(
    h.port,
    signer,
    sendMessage("session.decisions", input),
  );
  if (res.error !== undefined)
    return { decisions: [], receipts: [], error: res.error };
  return skillResult(res);
}

async function waitDecision(
  h: Harness,
  signer: Signer,
  jobId: string,
): Promise<DecisionView> {
  let found: DecisionView | undefined;
  await waitFor(async () => {
    const list = await listDecisions(h, signer, { job_id: jobId });
    found = list.decisions?.find((item) => item.job_id === jobId);
    return found !== undefined;
  }, `pending decision for ${jobId}`);
  return found!;
}

function futureIso(ms = 60_000): string {
  return new Date(Date.now() + ms).toISOString();
}

function respond(
  h: Harness,
  signer: Signer,
  handle: string,
  answer: Record<string, unknown>,
  jobId?: string,
) {
  return post(
    h.port,
    signer,
    sendMessage("session.decision.respond", {
      handle,
      answer,
      ...(jobId === undefined ? {} : { job_id: jobId }),
    }),
  );
}

function configure(h: Harness, signer: Signer, input: Record<string, unknown>) {
  return post(
    h.port,
    signer,
    sendMessage("session.decisions.configure", input),
  );
}

function confirmGrant(h: Harness, overrides: Record<string, unknown> = {}) {
  return {
    delegate_id: DELEGATE_ID,
    // Scope matches the canonical real cwd, never the free project label.
    projects: [h.project],
    action_id: "confirm-harmless-action",
    decisions: ["confirm", "select"],
    allowed_answers: { confirm: [true], select: ["alpha"] },
    expires_at: futureIso(),
    ...overrides,
  };
}

function classify(
  h: Harness,
  signer: Signer,
  handle: string,
  actionId: string,
  jobId?: string,
) {
  return configure(h, signer, {
    action: "classify",
    handle,
    action_id: actionId,
    ...(jobId === undefined ? {} : { job_id: jobId }),
  });
}

describe("signed interactive resume", () => {
  const input = {
    session_id: SESSION_ID,
    acknowledge_concurrent_writers: true,
    interactive: true,
  };

  async function saveSession(h: Harness, withTurn = true) {
    const dir = sessionDirectory(h.project, h.sessionsRoot);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${SESSION_ID}.jsonl`);
    const timestamp = new Date().toISOString();
    const header = {
      type: "session",
      version: 3,
      id: SESSION_ID,
      timestamp,
      cwd: h.project,
    };
    const turn = {
      type: "message",
      id: "00000001",
      parentId: null,
      timestamp,
      message: { role: "user", content: "first turn", timestamp: Date.now() },
    };
    await writeFile(
      file,
      `${JSON.stringify(header)}\n${withTurn ? JSON.stringify(turn) + "\n" : ""}`,
    );
    return file;
  }

  it("opens the saved file on a fresh owner job without prompting and holds its next dialog for the owner", async () => {
    const h = await startHarness();
    const call = (skill: string, args: Record<string, unknown>) =>
      post(h.port, owner, sendMessage(skill, args));
    try {
      const original = await spawnInteractive(h, "first turn");
      const file = await saveSession(h);
      expect(
        (await call("process.stop", { job_id: original })).error,
      ).toBeUndefined();
      const resumed = await call("session.resume", input);
      expect(resumed.error).toBeUndefined();
      const { job_id } = skillResult(resumed);
      expect(job_id).not.toBe(original);
      expect(skillResult(resumed)).toMatchObject({ session_id: SESSION_ID });
      const job = h.jobs.list().find((item) => item.id === job_id)!;
      expect(job).toMatchObject({
        interactive: true,
        originKind: "control",
        peerId: OWNER_ID,
        cwd: h.project,
      });
      expect(
        job.argv.slice(
          job.argv.indexOf("--session"),
          job.argv.indexOf("--session") + 2,
        ),
      ).toEqual(["--session", file]);
      expect(await ledger(h.project, "accepted-prompts.jsonl")).toEqual([
        "first turn",
      ]);
      expect((await call("session.resume", input)).error?.code).toBe(-32107);
      expect(
        (await call("session.steer", { job_id, message: "ASK confirm" })).error,
      ).toBeUndefined();
      const decision = await waitDecision(h, owner, job_id);
      expect(decision.authority).toBe("owner");
      expect((await listDecisions(h, stranger)).decisions).toEqual([]);
      const answer = await respond(
        h,
        owner,
        decision.handle,
        { kind: "confirm", value: true },
        job_id,
      );
      expect(skillResult(answer).receipt.outcome).toBe("answered");
      await waitFor(
        async () =>
          (await ledger(h.project, "responses.jsonl")).some((r) => r.confirmed),
        "owner answer on resumed pipe",
      );
    } finally {
      await h.stop();
    }
  });

  it.each([
    ["execution grant", { policyValue: OWNER_ID }, stranger, {}, -32102],
    ["paired control", {}, swarmCaller, { _principalKind: "control" }, -32100],
    ["confidential connection", { confidential: false }, owner, {}, -32110],
    ["explicit workspace", { implicitWorkspace: true }, owner, {}, -32004],
    ["boolean opt-in", {}, owner, { interactive: "true" }, -32602],
    [
      "writer acknowledgement",
      {},
      owner,
      { acknowledge_concurrent_writers: false },
      -32602,
    ],
    ["saved turn", {}, owner, {}, -32101],
  ] as const)(
    "requires %s before starting a writer",
    async (clause, options, signer, extra, code) => {
      const h = await startHarness(options);
      try {
        await saveSession(h, clause !== "saved turn");
        const response = await post(
          h.port,
          signer,
          sendMessage("session.resume", { ...input, ...extra }),
        );
        expect(response.error?.code, clause).toBe(code);
        expect(h.jobs.list()).toHaveLength(0);
      } finally {
        await h.stop();
      }
    },
  );

  it("keeps unattended swarm resume available without confidential transport", async () => {
    const h = await startHarness({ confidential: false });
    try {
      await saveSession(h);
      const resumed = await post(
        h.port,
        swarmCaller,
        sendMessage("session.resume", { ...input, interactive: false }),
      );
      expect(resumed.error).toBeUndefined();
      expect(h.jobs.list()[0]).toMatchObject({
        interactive: false,
        originKind: "peer",
      });
    } finally {
      await h.stop();
    }
  });
});

describe("M2 interactive job decisions", () => {
  it("keeps default immediate cancellation, requires paired-control opt-in, answers real confirm/select/input once with owner attribution and no response text", async () => {
    const h = await startHarness();
    try {
      // Default (no interactive flag): immediate cancellation, unchanged.
      const plain = await spawnInteractive(h, "ASK confirm plain", {
        interactive: false,
      });
      await waitFor(async () => {
        const responses = await ledger(h.project, "responses.jsonl");
        return responses.some((r) => r.cancelled === true);
      }, "unattended cancellation");
      expect((await listDecisions(h)).decisions).toEqual([]);

      // A swarm-origin interactive opt-in is refused, never waits for a human.
      const swarmInteractive = await post(
        h.port,
        swarmCaller,
        sendMessage("process.spawn", {
          project: "project",
          cwd: h.project,
          prompt: "ASK confirm swarm",
          interactive: true,
        }),
      );
      expect(swarmInteractive.error?.code).toBe(-32100);

      // Real confirm, select and input, each answered once.
      const confirmJob = await spawnInteractive(h, "ASK confirm action");
      const selectJob = await spawnInteractive(h, "ASK select action");
      const inputJob = await spawnInteractive(h, "ASK input secret");
      const confirmItem = await waitDecision(h, owner, confirmJob);
      const selectItem = await waitDecision(h, owner, selectJob);
      const inputItem = await waitDecision(h, owner, inputJob);
      expect(confirmItem.method).toBe("confirm");
      expect(confirmItem.authority).toBe("owner");
      expect(selectItem.options).toEqual(["alpha", "beta"]);
      expect(inputItem.placeholder).toBe("enter a name");

      // Wrong type/value is -32602 and leaves the item pending.
      const wrongSelect = await respond(h, owner, selectItem.handle, {
        kind: "choice",
        value: "gamma",
      });
      expect(wrongSelect.error?.code).toBe(-32602);
      expect(
        (await listDecisions(h, owner, { job_id: selectJob })).decisions,
      ).toHaveLength(1);

      const confirmReceipt = await respond(h, owner, confirmItem.handle, {
        kind: "confirm",
        value: true,
      });
      expect(confirmReceipt.error).toBeUndefined();
      expect(skillResult(confirmReceipt).receipt).toMatchObject({
        handle: confirmItem.handle,
        job_id: confirmJob,
        outcome: "answered",
        actor: { kind: "control", id: OWNER_ID },
        authority: "owner",
        grant_id: null,
        pi_acknowledged: false,
      });
      const selectReceipt = await respond(h, owner, selectItem.handle, {
        kind: "choice",
        value: "beta",
      });
      expect(skillResult(selectReceipt).receipt.outcome).toBe("answered");
      const inputReceipt = await respond(h, owner, inputItem.handle, {
        kind: "text",
        value: "secret-response-value",
      });
      expect(skillResult(inputReceipt).receipt.outcome).toBe("answered");

      await waitFor(async () => {
        const responses = await ledger(h.project, "responses.jsonl");
        return responses.filter((r) => r.cancelled !== true).length >= 3;
      }, "three wrote answers");
      const responses = await ledger(h.project, "responses.jsonl");
      const byConfirmed = responses.filter((r) => r.confirmed === true);
      expect(byConfirmed).toHaveLength(1);
      expect(responses.filter((r) => r.value === "beta")).toHaveLength(1);
      expect(
        responses.filter((r) => r.value === "secret-response-value"),
      ).toHaveLength(1);

      // Records carry actor/grant, never the response text.
      const listed = await listDecisions(h);
      expect(listed.decisions).toEqual([]);
      expect(listed.receipts).toHaveLength(3);
      expect(JSON.stringify(listed)).not.toContain("secret-response-value");

      // Abort/stop cleanup still works through the ungated emergency controls.
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: plain }),
      );
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: confirmJob }),
      );
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: selectJob }),
      );
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: inputJob }),
      );
    } finally {
      await h.stop();
    }
  }, 30_000);

  it("survives reconnect, rejects races/duplicates/cross-job answers and retires on expiry, abort, stop and exit", async () => {
    const h = await startHarness();
    try {
      // Reconnect: no connection state, a fresh client lists the same handle.
      const firstJob = await spawnInteractive(h, "ASK confirm race");
      const item = await waitDecision(h, owner, firstJob);
      const reconnect = await listDecisions(h, owner, { job_id: firstJob });
      expect(reconnect.decisions.map((d) => d.handle)).toContain(item.handle);

      // Race two conflicting answers: one succeeds, the other is -32112, and
      // the child receives exactly one response (one continuation).
      const [first, second] = await Promise.all([
        respond(h, owner, item.handle, { kind: "confirm", value: true }),
        respond(h, owner, item.handle, { kind: "confirm", value: false }),
      ]);
      const winners = [first, second].filter((r) => r.error === undefined);
      const losers = [first, second].filter((r) => r.error !== undefined);
      expect(winners).toHaveLength(1);
      expect(losers).toHaveLength(1);
      expect(losers[0]!.error?.code).toBe(-32112);
      await waitFor(async () => {
        const responses = await ledger(h.project, "responses.jsonl");
        return responses.some(
          (r) => r.confirmed === true || r.confirmed === false,
        );
      }, "one raced answer written");
      await sleep(80);
      const raced = (await ledger(h.project, "responses.jsonl")).filter(
        (r) => r.confirmed === true || r.confirmed === false,
      );
      expect(raced).toHaveLength(1);
      const duplicate = await respond(h, owner, item.handle, {
        kind: "confirm",
        value: true,
      });
      expect(duplicate.error?.code).toBe(-32112);
      // The receipt is the reconciliation record after reconnect.
      const reconciled = await listDecisions(h, owner, { job_id: firstJob });
      expect(reconciled.receipts).toHaveLength(1);
      expect(reconciled.receipts[0]!.outcome).toBe("answered");
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: firstJob }),
      );

      // Cross-job answer: a handle from job B supplied with job A's id.
      const jobA = await spawnInteractive(h, "ASK confirm a");
      const jobB = await spawnInteractive(h, "ASK confirm b");
      const itemB = await waitDecision(h, owner, jobB);
      const cross = await respond(
        h,
        owner,
        itemB.handle,
        { kind: "confirm", value: true },
        jobA,
      );
      expect(cross.error?.code).toBe(-32111);
      expect(
        (await listDecisions(h, owner, { job_id: jobB })).decisions,
      ).toHaveLength(1);
      await respond(h, owner, itemB.handle, { kind: "confirm", value: true });
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: jobB }),
      );

      // Expiry: Pi's timeout shortened the wait; handle retires and is cancelled.
      const expiryJob = await spawnInteractive(
        h,
        "ASK confirm expire timeout=160",
      );
      const expiryItem = await waitDecision(h, owner, expiryJob);
      await waitFor(async () => {
        const list = await listDecisions(h, owner, { job_id: expiryJob });
        return list.decisions.length === 0 && list.receipts.length === 1;
      }, "expired decision receipt");
      const afterExpiry = await respond(h, owner, expiryItem.handle, {
        kind: "confirm",
        value: true,
      });
      expect(afterExpiry.error?.code).toBe(-32111);
      const expiredReceipt = (
        await listDecisions(h, owner, { job_id: expiryJob })
      ).receipts[0];
      expect(expiredReceipt).toMatchObject({
        outcome: "expired",
        actor: null,
        authority: null,
      });
      const cancelledForExpiry = (
        await ledger(h.project, "responses.jsonl")
      ).filter((r) => r.cancelled === true);
      expect(cancelledForExpiry).toHaveLength(1);
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: expiryJob }),
      );
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: jobA }),
      );

      // Abort retires pending with a cancel on the original pipe.
      const abortJob = await spawnInteractive(h, "ASK confirm abort");
      const abortItem = await waitDecision(h, owner, abortJob);
      const aborted = await post(
        h.port,
        swarmCaller,
        sendMessage("session.abort", { job_id: abortJob }),
      );
      expect(aborted.error).toBeUndefined();
      expect(
        (
          await respond(h, owner, abortItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32111);
      expect(
        (await listDecisions(h, owner, { job_id: abortJob })).receipts[0]!
          .outcome,
      ).toBe("aborted");
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: abortJob }),
      );

      // Stop retires pending.
      const stopJob = await spawnInteractive(h, "ASK confirm stop");
      const stopItem = await waitDecision(h, owner, stopJob);
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: stopJob }),
      );
      expect(
        (
          await respond(h, owner, stopItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32111);
      expect(
        (await listDecisions(h, owner, { job_id: stopJob })).receipts[0]!
          .outcome,
      ).toBe("stopped");

      // Job exit retires pending without claiming a write.
      const exitJob = await spawnInteractive(h, "ASK confirm exit");
      const exitItem = await waitDecision(h, owner, exitJob);
      await waitFor(async () => {
        const list = await listDecisions(h, owner, { job_id: exitJob });
        return list.receipts.some((r) => r.outcome === "exited");
      }, "exit receipt");
      expect(
        (
          await respond(h, owner, exitItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32111);

      for (const job of [abortJob, stopJob, exitJob]) {
        await post(
          h.port,
          swarmCaller,
          sendMessage("process.stop", { job_id: job }),
        );
      }
    } finally {
      await h.stop();
    }
  }, 35_000);

  it("delegates only within trusted structured scope and exact paired identity; overrides bind one live job; races resolve once with attribution", async () => {
    const h = await startHarness();
    try {
      const standing = await configure(h, owner, {
        action: "set_standing",
        grant: confirmGrant(h),
      });
      expect(standing.error).toBeUndefined();
      const granted = skillResult(standing).standing;
      const grantId = granted[0]!.id;
      expect(granted[0]).toMatchObject({
        action_id: "confirm-harmless-action",
      });

      // Two sessions under one standing policy. Both ask the IDENTICAL prompt,
      // but neither handle is classified yet: confirm + confirm:[true] is not
      // trusted action evidence, so both escalate to the owner.
      const jobA = await spawnInteractive(h, "ASK confirm a");
      const jobB = await spawnInteractive(h, "ASK confirm identical");
      const itemA = await waitDecision(h, owner, jobA);
      const itemB = await waitDecision(h, owner, jobB);
      const observed = await listDecisions(h, delegate);
      expect(
        observed.decisions.filter(
          (d) => d.job_id === jobA || d.job_id === jobB,
        ),
      ).toHaveLength(2);
      expect(
        observed.decisions.find((d) => d.handle === itemA.handle)?.answerable,
      ).toBe(false);
      expect(
        observed.decisions.find((d) => d.handle === itemA.handle)?.authority,
      ).toBe("delegate");
      expect(
        observed.decisions.find((d) => d.handle === itemB.handle)?.answerable,
      ).toBe(false);
      expect(
        (
          await respond(h, delegate, itemA.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32100);

      // The owner's structured per-handle attestation is the only evidence:
      // classifying A makes A answerable, while the identical unclassified
      // prompt on B still escalates.
      const classifiedA = await classify(
        h,
        owner,
        itemA.handle,
        "confirm-harmless-action",
        jobA,
      );
      expect(classifiedA.error).toBeUndefined();
      expect(skillResult(classifiedA)).toMatchObject({
        classified: {
          handle: itemA.handle,
          job_id: jobA,
          action_id: "confirm-harmless-action",
        },
      });
      expect(
        (await listDecisions(h, delegate, { job_id: jobA })).decisions[0]
          ?.answerable,
      ).toBe(true);
      expect(
        (await listDecisions(h, delegate, { job_id: jobB })).decisions[0]
          ?.answerable,
      ).toBe(false);
      // Classification is immutable and owner-only; no caller spoof.
      expect(
        (await classify(h, owner, itemA.handle, "changed-action", jobA)).error
          ?.code,
      ).toBe(-32602);
      expect(
        (await classify(h, delegate, itemB.handle, "confirm-harmless-action"))
          .error?.code,
      ).toBe(-32100);
      expect(
        (
          await post(
            h.port,
            owner,
            sendMessage("session.decision.respond", {
              handle: itemA.handle,
              answer: { kind: "confirm", value: true },
              action_id: "confirm-harmless-action",
            }),
          )
        ).error?.code,
      ).toBe(-32602);

      const delegated = await respond(h, delegate, itemA.handle, {
        kind: "confirm",
        value: true,
      });
      expect(delegated.error).toBeUndefined();
      expect(skillResult(delegated).receipt).toMatchObject({
        outcome: "answered",
        actor: { kind: "control", id: DELEGATE_ID },
        authority: "delegate",
        grant_id: grantId,
        pi_acknowledged: false,
      });
      await waitFor(async () => {
        const responses = await ledger(h.project, "responses.jsonl");
        return responses.filter((r) => r.confirmed === true).length >= 1;
      }, "delegated answer continued the job");
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: jobA }),
      );

      // Override job B to require human review; B no longer delegates, A's
      // policy stays intact, the delegate still observes and escalates, and a
      // reconnect (fresh list) does not reset it. Classify B first so the
      // override is proven to replace a classified standing grant.
      expect(
        (
          await classify(
            h,
            owner,
            itemB.handle,
            "confirm-harmless-action",
            jobB,
          )
        ).error,
      ).toBeUndefined();
      expect(
        (await listDecisions(h, delegate, { job_id: jobB })).decisions[0]
          ?.answerable,
      ).toBe(true);
      const override = await configure(h, owner, {
        action: "set_override",
        job_id: jobB,
        override: { mode: "require_human" },
      });
      expect(override.error).toBeUndefined();
      const afterOverride = await listDecisions(h, delegate, { job_id: jobB });
      expect(afterOverride.decisions[0]?.answerable).toBe(false);
      const refusedB = await respond(h, delegate, itemB.handle, {
        kind: "confirm",
        value: true,
      });
      expect(refusedB.error?.code).toBe(-32100);
      // Override survives a fresh list and owner can still answer B.
      expect(
        (await listDecisions(h, delegate, { job_id: jobB })).decisions[0]
          ?.answerable,
      ).toBe(false);
      const ownerB = await respond(h, owner, itemB.handle, {
        kind: "confirm",
        value: true,
      });
      expect(skillResult(ownerB).receipt).toMatchObject({
        authority: "owner",
        grant_id: null,
      });
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: jobB }),
      );

      // A fresh job inherits only the standing policy, not the override; it
      // still needs its own per-handle classification before delegation.
      const jobC = await spawnInteractive(h, "ASK confirm c");
      const itemC = await waitDecision(h, owner, jobC);
      expect(
        (await listDecisions(h, delegate, { job_id: jobC })).decisions[0]
          ?.answerable,
      ).toBe(false);
      await classify(h, owner, itemC.handle, "confirm-harmless-action", jobC);
      expect(
        (await listDecisions(h, delegate, { job_id: jobC })).decisions[0]
          ?.answerable,
      ).toBe(true);
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: jobC }),
      );

      // Out-of-scope canonical cwd: even a differently labelled project is
      // outside the grant, so the delegate neither observes nor answers it.
      const otherCwd = join(h.root, "other");
      await mkdir(otherCwd, { recursive: true });
      const outsideJob = await spawnInteractive(h, "ASK confirm outside", {
        project: "project",
        cwd: otherCwd,
      });
      const outsideItem = await waitDecision(h, owner, outsideJob);
      await classify(
        h,
        owner,
        outsideItem.handle,
        "confirm-harmless-action",
        outsideJob,
      );
      expect(
        (await listDecisions(h, delegate, { job_id: outsideJob })).error?.code,
      ).toBe(-32100);
      expect(
        (
          await respond(h, delegate, outsideItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32100);
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: outsideJob }),
      );

      // Answer constraint is exact structured scope: select beta is outside
      // allowed_answers ["alpha"], even on a covered project.
      const selectJob = await spawnInteractive(h, "ASK select scope");
      const selectItem = await waitDecision(h, owner, selectJob);
      await classify(
        h,
        owner,
        selectItem.handle,
        "confirm-harmless-action",
        selectJob,
      );
      expect(
        (
          await respond(h, delegate, selectItem.handle, {
            kind: "choice",
            value: "beta",
          })
        ).error?.code,
      ).toBe(-32100);
      const allowedSelect = await respond(h, delegate, selectItem.handle, {
        kind: "choice",
        value: "alpha",
      });
      expect(allowedSelect.error).toBeUndefined();
      expect(skillResult(allowedSelect).receipt.authority).toBe("delegate");
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: selectJob }),
      );

      // Conflicting applicable grants are ambiguous: owner must answer.
      const second = await configure(h, owner, {
        action: "set_standing",
        grant: confirmGrant(h, { delegate_id: STRANGER_ID }),
      });
      expect(second.error).toBeUndefined();
      const conflictJob = await spawnInteractive(h, "ASK confirm conflict");
      const conflictItem = await waitDecision(h, owner, conflictJob);
      await classify(
        h,
        owner,
        conflictItem.handle,
        "confirm-harmless-action",
        conflictJob,
      );
      expect(
        (
          await respond(h, delegate, conflictItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32100);
      // Clear the conflicting grant; delegate works again.
      const secondId = skillResult(second).standing.find(
        (g) => g.delegate_id === STRANGER_ID,
      )!.id;
      await configure(h, owner, {
        action: "clear_standing",
        grant_id: secondId,
      });
      expect(
        (
          await respond(h, delegate, conflictItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error,
      ).toBeUndefined();
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: conflictJob }),
      );

      // A swarm label is never a delegate identity: a peer request claiming a
      // non-paired id (kind peer) is refused at the handler; a swarm signature
      // claiming the paired delegate id is refused at authentication.
      const raceJob = await spawnInteractive(h, "ASK confirm race");
      const raceItem = await waitDecision(h, owner, raceJob);
      await classify(
        h,
        owner,
        raceItem.handle,
        "confirm-harmless-action",
        raceJob,
      );
      expect((await listDecisions(h, swarmCaller)).error?.code).toBe(-32100);
      expect(
        (
          await respond(h, swarmCaller, raceItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32100);
      const fakeDelegate: Signer = {
        key: KEY,
        identity: { peerId: DELEGATE_ID, name: "fake" },
      };
      const forged = await post(
        h.port,
        fakeDelegate,
        sendMessage("session.decision.respond", {
          handle: raceItem.handle,
          answer: { kind: "confirm", value: true },
        }),
      );
      expect(forged.error?.code).toBe(-32100);

      // Owner vs Overseer race: exactly one response, correct attribution.
      const confirmBeforeRace = (
        await ledger(h.project, "responses.jsonl")
      ).filter((r) => r.confirmed === true).length;
      const [ownerRace, delegateRace] = await Promise.all([
        respond(h, owner, raceItem.handle, { kind: "confirm", value: true }),
        respond(h, delegate, raceItem.handle, { kind: "confirm", value: true }),
      ]);
      const raceWinners = [ownerRace, delegateRace].filter(
        (r) => r.error === undefined,
      );
      const raceLosers = [ownerRace, delegateRace].filter(
        (r) => r.error !== undefined,
      );
      expect(raceWinners).toHaveLength(1);
      expect(raceLosers[0]!.error?.code).toBe(-32112);
      const winnerReceipt = skillResult(raceWinners[0]!).receipt;
      if (winnerReceipt.actor?.id === OWNER_ID) {
        expect(winnerReceipt.authority).toBe("owner");
        expect(winnerReceipt.grant_id).toBeNull();
      } else {
        expect(winnerReceipt.actor?.id).toBe(DELEGATE_ID);
        expect(winnerReceipt.authority).toBe("delegate");
        expect(winnerReceipt.grant_id).toBe(grantId);
      }
      await sleep(80);
      const confirmAfterRace = (
        await ledger(h.project, "responses.jsonl")
      ).filter((r) => r.confirmed === true).length;
      expect(confirmAfterRace).toBe(confirmBeforeRace + 1);
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: raceJob }),
      );

      // Revoked grant: clearing the standing policy requires the owner.
      await configure(h, owner, {
        action: "clear_standing",
        grant_id: grantId,
      });
      const revokedJob = await spawnInteractive(h, "ASK confirm revoked");
      const revokedItem = await waitDecision(h, owner, revokedJob);
      expect(
        (await listDecisions(h, delegate, { job_id: revokedJob })).error?.code,
      ).toBe(-32100);
      expect(
        (
          await respond(h, delegate, revokedItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32100);
      expect(
        (
          await respond(h, owner, revokedItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error,
      ).toBeUndefined();

      // A different paired control (not the configured delegate) is refused.
      expect(
        (await listDecisions(h, stranger, { job_id: revokedJob })).error?.code,
      ).toBe(-32100);

      for (const job of [revokedJob]) {
        await post(
          h.port,
          swarmCaller,
          sendMessage("process.stop", { job_id: job }),
        );
      }
    } finally {
      await h.stop();
    }
  }, 45_000);

  it("requires structured evidence for handle-less grants, allows explicit handle grants, bounds policy and honors node/handle scope and pairing revocation", async () => {
    const h = await startHarness();
    try {
      // allowed_answers.confirm:[true] alone is NOT action evidence.
      const noAction = await configure(h, owner, {
        action: "set_standing",
        grant: { ...confirmGrant(h), action_id: undefined },
      });
      expect(noAction.error?.code).toBe(-32602);
      // delegate_id must differ from the owner.
      const selfDelegate = await configure(h, owner, {
        action: "set_standing",
        grant: confirmGrant(h, { delegate_id: OWNER_ID }),
      });
      expect(selfDelegate.error?.code).toBe(-32602);
      // Policy bytes are bounded.
      const huge = await configure(h, owner, {
        action: "set_standing",
        grant: confirmGrant(h, {
          allowed_answers: { confirm: [true], select: ["x".repeat(9000)] },
        }),
      });
      expect(huge.error?.code).toBe(-32602);

      // Node scope uses the server-injected actual node id; a wrong node does
      // not even grant observation.
      const wrongNode = await configure(h, owner, {
        action: "set_standing",
        grant: confirmGrant(h, { nodes: ["some-other-node"] }),
      });
      expect(wrongNode.error).toBeUndefined();
      const wrongId = skillResult(wrongNode).standing[0]!.id;
      const nodeJob = await spawnInteractive(h, "ASK confirm nodes");
      const nodeItem = await waitDecision(h, owner, nodeJob);
      await classify(
        h,
        owner,
        nodeItem.handle,
        "confirm-harmless-action",
        nodeJob,
      );
      expect(
        (await listDecisions(h, delegate, { job_id: nodeJob })).error?.code,
      ).toBe(-32100);
      expect(
        (
          await respond(h, delegate, nodeItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32100);
      await configure(h, owner, {
        action: "clear_standing",
        grant_id: wrongId,
      });
      await configure(h, owner, {
        action: "set_standing",
        grant: confirmGrant(h, { nodes: [SERVER_ID] }),
      });
      const nodeObserved = await listDecisions(h, delegate, {
        job_id: nodeJob,
      });
      expect(nodeObserved.decisions[0]).toMatchObject({
        authority: "delegate",
        answerable: true,
      });
      const byNode = await respond(h, delegate, nodeItem.handle, {
        kind: "confirm",
        value: true,
      });
      expect(byNode.error).toBeUndefined();
      expect(skillResult(byNode).receipt).toMatchObject({
        authority: "delegate",
        actor: { kind: "control", id: DELEGATE_ID },
      });
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: nodeJob }),
      );

      // Explicit owner per-handle grant is still allowed without classification.
      const handleJob = await spawnInteractive(h, "ASK confirm handle");
      const handleItem = await waitDecision(h, owner, handleJob);
      const handleOverride = await configure(h, owner, {
        action: "set_override",
        job_id: handleJob,
        override: {
          mode: "grant",
          grant: {
            delegate_id: DELEGATE_ID,
            job_id: handleJob,
            handle: handleItem.handle,
            decisions: ["confirm"],
            expires_at: futureIso(),
          },
        },
      });
      expect(handleOverride.error).toBeUndefined();
      expect(
        (await listDecisions(h, delegate, { job_id: handleJob })).decisions[0]
          ?.answerable,
      ).toBe(true);
      const byHandle = await respond(h, delegate, handleItem.handle, {
        kind: "confirm",
        value: true,
      });
      expect(byHandle.error).toBeUndefined();
      expect(skillResult(byHandle).receipt).toMatchObject({
        authority: "delegate",
        actor: { kind: "control", id: DELEGATE_ID },
      });
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: handleJob }),
      );

      // Revoking the owner's paired credential removes delegated authority
      // immediately, even with a still-present, unexpired grant.
      const revokeJob = await spawnInteractive(h, "ASK confirm revoke");
      const revokeItem = await waitDecision(h, owner, revokeJob);
      await classify(
        h,
        owner,
        revokeItem.handle,
        "confirm-harmless-action",
        revokeJob,
      );
      await writeCredentials(h.credentialsPath, [
        { controlId: DELEGATE_ID, credential: DELEGATE_KEY },
        { controlId: STRANGER_ID, credential: STRANGER_KEY },
      ]);
      expect(
        (await listDecisions(h, delegate, { job_id: revokeJob })).error?.code,
      ).toBe(-32100);
      expect(
        (
          await respond(h, delegate, revokeItem.handle, {
            kind: "confirm",
            value: true,
          })
        ).error?.code,
      ).toBe(-32100);
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: revokeJob }),
      );
    } finally {
      await h.stop();
    }
  }, 45_000);

  it("keeps a job override across a peer abort until stop", async () => {
    let report: JobReporter | undefined;
    const jobs = new JobManager({
      spawnJob: (_spec, reporter) => {
        report = reporter;
        return {
          pid: undefined,
          argv: [],
          stdioClosed: false,
          command: async () => ({}),
          answerDialog: () => true,
          close: async () => undefined,
        };
      },
      logger,
    });
    try {
      const job = jobs.start({
        peerId: OWNER_ID,
        originKind: "control",
        project: "p",
        cwd: "/canonical/cwd",
        name: "p",
        interactive: true,
      });
      report!.dialog!({ id: "d1", method: "confirm", title: "Approve?" });
      const owner = { kind: "control" as const, id: OWNER_ID };
      const delegate = { kind: "control" as const, id: DELEGATE_ID };
      const expires = new Date(Date.now() + 60_000).toISOString();
      jobs.decisions.configure(owner, {
        action: "set_standing",
        grant: {
          delegate_id: DELEGATE_ID,
          projects: ["/canonical/cwd"],
          action_id: "approve",
          decisions: ["confirm"],
          allowed_answers: { confirm: [true] },
          expires_at: expires,
        },
      });
      const first = jobs.decisions.list(owner, { nodeId: "" }).decisions[0]!;
      jobs.decisions.configure(owner, {
        action: "classify",
        handle: first.handle,
        action_id: "approve",
      });
      expect(
        jobs.decisions.list(delegate, { nodeId: "" }).decisions[0]?.answerable,
      ).toBe(true);
      jobs.decisions.configure(owner, {
        action: "set_override",
        job_id: job.id,
        override: { mode: "require_human" },
      });
      expect(
        jobs.decisions.list(delegate, { nodeId: "" }).decisions[0]?.answerable,
      ).toBe(false);

      // A peer abort retires the pending handle but RETAINS the override for
      // the still-running job; the next classified dialog stays owner-only.
      await jobs.send(job.id, { type: "abort" });
      report!.dialog!({ id: "d2", method: "confirm", title: "Approve?" });
      const second = jobs.decisions
        .list(owner, { nodeId: "" })
        .decisions.find((item) => item.handle !== first.handle)!;
      jobs.decisions.configure(owner, {
        action: "classify",
        handle: second.handle,
        action_id: "approve",
      });
      expect(
        jobs.decisions
          .list(delegate, { nodeId: "" })
          .decisions.find((item) => item.handle === second.handle)?.answerable,
      ).toBe(false);
      await expect(
        jobs.decisions.respond(delegate, {
          handle: second.handle,
          answer: { kind: "confirm", value: true },
          nodeId: "",
        }),
      ).rejects.toMatchObject({ code: -32100 });

      // Stop (and exit/shutdown) still clear the override.
      await jobs.stop(job.id);
      expect(
        jobs.decisions.configure(owner, { action: "list" }).overrides,
      ).toEqual([]);
    } finally {
      await jobs.shutdown();
    }
  });

  it("shows a scoped delegate its covered receipts and hides them from everyone else", async () => {
    const jobs = new JobManager({
      spawnJob: (_spec, report) => {
        report.dialog?.({ id: "d1", method: "confirm", title: "Approve?" });
        return {
          pid: undefined,
          argv: [],
          stdioClosed: false,
          command: async () => ({}),
          answerDialog: () => true,
          close: async () => undefined,
        };
      },
      logger,
    });
    try {
      jobs.start({
        peerId: OWNER_ID,
        originKind: "control",
        project: "p",
        cwd: "/canonical/cwd",
        name: "p",
        interactive: true,
      });
      const owner = { kind: "control" as const, id: OWNER_ID };
      const delegate = { kind: "control" as const, id: DELEGATE_ID };
      const stranger = { kind: "control" as const, id: STRANGER_ID };
      jobs.decisions.configure(owner, {
        action: "set_standing",
        grant: {
          delegate_id: DELEGATE_ID,
          projects: ["/canonical/cwd"],
          action_id: "approve",
          decisions: ["confirm"],
          allowed_answers: { confirm: [true] },
          expires_at: new Date(Date.now() + 60_000).toISOString(),
        },
      });
      const handle = jobs.decisions.list(owner, { nodeId: "" }).decisions[0]!
        .handle;
      jobs.decisions.configure(owner, {
        action: "classify",
        handle,
        action_id: "approve",
      });
      const receipt = await jobs.decisions.respond(delegate, {
        handle,
        answer: { kind: "confirm", value: true },
        nodeId: "",
      });
      expect(receipt.outcome).toBe("answered");
      expect(
        jobs.decisions
          .list(delegate, { nodeId: "" })
          .receipts.map((r) => r.handle),
      ).toEqual([handle]);
      expect(jobs.decisions.list(stranger, { nodeId: "" }).receipts).toEqual(
        [],
      );
    } finally {
      await jobs.shutdown();
    }
  });

  it("records an asynchronous failed write as write_uncertain without retrying", async () => {
    let release: ((ok: boolean) => void) | undefined;
    let writes = 0;
    const jobs = new JobManager({
      spawnJob: (_spec, report) => {
        report.dialog?.({ id: "d1", method: "confirm", title: "Approve?" });
        return {
          pid: undefined,
          argv: [],
          stdioClosed: false,
          command: async () => ({}),
          answerDialog: () => {
            writes += 1;
            return new Promise<boolean>((resolve) => {
              release = resolve;
            });
          },
          close: async () => undefined,
        };
      },
      logger,
    });
    try {
      jobs.start({
        peerId: OWNER_ID,
        originKind: "control",
        project: "p",
        cwd: "/canonical/cwd",
        name: "p",
        interactive: true,
      });
      const owner = { kind: "control" as const, id: OWNER_ID };
      const handle = jobs.decisions.list(owner, { nodeId: "" }).decisions[0]!
        .handle;
      const settling = jobs.decisions.respond(owner, {
        handle,
        answer: { kind: "confirm", value: true },
        nodeId: "",
      });
      // Reservation is synchronous: a racing second answer is already resolved
      // while the single write's outcome is still settling.
      await expect(
        jobs.decisions.respond(owner, {
          handle,
          answer: { kind: "confirm", value: false },
          nodeId: "",
        }),
      ).rejects.toMatchObject({ code: -32112 });
      release!(false);
      const receipt = await settling;
      expect(receipt.outcome).toBe("write_uncertain");
      expect(writes).toBe(1);
      expect(
        jobs.decisions.list(owner, { nodeId: "" }).receipts[0]?.outcome,
      ).toBe("write_uncertain");
    } finally {
      await jobs.shutdown();
    }
  });

  it("buffers a dialog reported before the job record exists instead of dropping it", async () => {
    const answer = () => true;
    const jobs = new JobManager({
      spawnJob: (_spec, report) => {
        report.dialog?.({
          id: "early-dialog",
          method: "confirm",
          title: "Early?",
        });
        return {
          pid: undefined,
          argv: [],
          stdioClosed: false,
          command: async () => ({}),
          answerDialog: answer,
          close: async () => undefined,
        };
      },
      logger,
    });
    try {
      jobs.start({
        peerId: OWNER_ID,
        originKind: "control",
        project: "p",
        cwd: "/canonical/cwd",
        name: "p",
        interactive: true,
      });
      const listed = jobs.decisions.list(
        { kind: "control", id: OWNER_ID },
        { nodeId: "" },
      );
      expect(listed.decisions).toHaveLength(1);
      expect(listed.decisions[0]).toMatchObject({
        method: "confirm",
        authority: "owner",
        answerable: true,
      });
    } finally {
      await jobs.shutdown();
    }
  });

  it("enforces the existing execution gate and a confidential transport before any handler runs", async () => {
    // Closed gate: decision skills are gated execution, refused -32102.
    const closed = await startHarness({ policyValue: "" });
    try {
      const listed = await post(
        closed.port,
        owner,
        sendMessage("session.decisions", {}),
      );
      expect(listed.error?.code).toBe(-32102);
      expect(listed.error?.data?.details?.[0]?.reason).toBe(
        "PI_MESH_SPAWN_DENIED",
      );
      const answered = await post(
        closed.port,
        owner,
        sendMessage("session.decision.respond", {
          handle: "nope",
          answer: { kind: "cancel" },
        }),
      );
      expect(answered.error?.code).toBe(-32102);
      const configured = await configure(closed, owner, { action: "list" });
      expect(configured.error?.code).toBe(-32102);
    } finally {
      await closed.stop();
    }

    // Open gate but non-confidential transport: -32110 before handlers.
    const insecure = await startHarness({ confidential: false });
    try {
      const listed = await post(
        insecure.port,
        owner,
        sendMessage("session.decisions", {}),
      );
      expect(listed.error?.code).toBe(-32110);
      expect(listed.error?.data?.details?.[0]?.reason).toBe(
        "PI_MESH_CONFIDENTIAL_REQUIRED",
      );
      const configured = await configure(insecure, owner, { action: "list" });
      expect(configured.error?.code).toBe(-32110);
      const answered = await post(
        insecure.port,
        owner,
        sendMessage("session.decision.respond", {
          handle: "nope",
          answer: { kind: "cancel" },
        }),
      );
      expect(answered.error?.code).toBe(-32110);
    } finally {
      await insecure.stop();
    }
  }, 20_000);
});

describe("canonical control identity (ADR 0034)", () => {
  it("delegates to a paired control whose id a grant spells in another case", async () => {
    const h = await startLetteredHarness();
    try {
      const job = await spawnInteractive(h, "ASK confirm lettered delegate", {
        signer: letteredOwner,
      });
      const item = await waitDecision(h, letteredOwner, job);
      await classify(
        h,
        letteredOwner,
        item.handle,
        "confirm-harmless-action",
        job,
      );

      // The grant names the delegate in the uppercase spelling of its paired
      // id; the delegate signs with the canonical lowercase spelling.
      const configured = await configure(h, letteredOwner, {
        action: "set_standing",
        grant: confirmGrant(h, { delegate_id: LETTERED_DELEGATE_ID }),
      });
      expect(configured.error).toBeUndefined();

      const observed = await listDecisions(h, letteredDelegate, {
        job_id: job,
      });
      expect(observed.error).toBeUndefined();
      expect(observed.decisions[0]).toMatchObject({
        authority: "delegate",
        answerable: true,
      });

      const answered = await respond(h, letteredDelegate, item.handle, {
        kind: "confirm",
        value: true,
      });
      expect(answered.error).toBeUndefined();
      expect(skillResult(answered).receipt).toMatchObject({
        authority: "delegate",
        actor: { kind: "control", id: LETTERED_DELEGATE_ID.toLowerCase() },
      });
      // Stored canonically: one spelling of the delegate in the grant too.
      expect(skillResult(configured).standing).toContainEqual(
        expect.objectContaining({
          delegate_id: LETTERED_DELEGATE_ID.toLowerCase(),
        }),
      );
      await post(
        h.port,
        swarmCaller,
        sendMessage("process.stop", { job_id: job }),
      );
    } finally {
      await h.stop();
    }
  }, 30_000);

  it("rejects an owner alias as delegate_id whatever its case", async () => {
    const h = await startLetteredHarness();
    try {
      // Positive control: a distinct lettered delegate is accepted, so the
      // refusals below are about the owner's identity and not the grant shape.
      const distinct = await configure(h, letteredOwner, {
        action: "set_standing",
        grant: confirmGrant(h, { delegate_id: LETTERED_DELEGATE_ID }),
      });
      expect(distinct.error).toBeUndefined();

      for (const alias of [
        LETTERED_OWNER_ID,
        LETTERED_OWNER_ID.toLowerCase(),
        "AbCdEf01-2345-4678-9aBc-DeF012345678",
      ]) {
        const selfDelegate = await configure(h, letteredOwner, {
          action: "set_standing",
          grant: confirmGrant(h, { delegate_id: alias }),
        });
        expect(selfDelegate.error?.code, `owner alias ${alias}`).toBe(-32602);
      }
    } finally {
      await h.stop();
    }
  }, 30_000);
});
