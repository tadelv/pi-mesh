// SPDX-License-Identifier: GPL-3.0-or-later
// Node built-in test runner; no dependencies installed.
// Run: node --test experiments/pocket/provider.test.mjs

import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createAgentServer,
  getSessionStorageDir,
  JobManager,
  parseSpawnPolicy,
  SessionPresence,
} from "../../packages/agent/dist/index.js";
import provider from "./provider.mjs";

const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const CONTROL_ID = "44444444-4444-4444-8444-444444444444";
const SESSION_ID = "123e4567-e89b-42d3-a456-426614174099";
const OTHER_SESSION_ID = "123e4567-e89b-42d3-a456-426614174088";
const CONTROL_KEY = Buffer.alloc(32, 7);
const SWARM_KEY = Buffer.alloc(32, 9);
const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
const ENV_KEYS = [
  "POCKET_MESH_NODES",
  "POCKET_MESH_LIFECYCLE_DIR",
  "POCKET_MESH_HOST",
  "POCKET_MESH_PORT",
  "POCKET_MESH_PEER_ID",
  "POCKET_MESH_JOB_ID",
  "POCKET_MESH_SESSION_ID",
  "POCKET_MESH_HOME",
  "POCKET_MESH_CONTROL_ID",
  "POCKET_MESH_CONTROL_CREDENTIALS",
  "HOME",
];

function messageEntry(id, parentId, iso, message) {
  return {
    type: "message",
    id,
    parentId,
    timestamp: iso,
    message,
  };
}

function richSessionEntries(cwd) {
  const entries = [
    {
      type: "session",
      version: 3,
      id: SESSION_ID,
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd,
    },
    messageEntry("m1", null, "2026-01-01T00:00:01.000Z", {
      role: "user",
      content: "hello history",
      timestamp: 1_767_225_601_000,
    }),
    messageEntry("m2", "m1", "2026-01-01T00:00:02.000Z", {
      role: "assistant",
      content: [
        { type: "text", text: "world" },
        { type: "thinking", thinking: "SECRET_THINKING" },
      ],
      timestamp: 1_767_225_602_000,
    }),
    messageEntry("m3", "m2", "2026-01-01T00:00:03.000Z", {
      role: "toolResult",
      content: "TOOL_OUTPUT_SHOULD_NOT_APPEAR",
      timestamp: 1_767_225_603_000,
    }),
    messageEntry("m4", "m3", "2026-01-01T00:00:04.000Z", {
      role: "assistant",
      content: [{ type: "thinking", thinking: "ONLY_THINKING" }],
      timestamp: 1_767_225_604_000,
    }),
    messageEntry("m5", "m4", "2026-01-01T00:00:05.000Z", {
      role: "user",
      content: "A".repeat(5_000),
    }),
  ];
  return entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

function boundSessionEntries(cwd) {
  const entries = [
    {
      type: "session",
      version: 3,
      id: SESSION_ID,
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd,
    },
  ];
  let parentId = null;
  for (let index = 1; index <= 250; index += 1) {
    const id = `b${index}`;
    entries.push(
      messageEntry(
        id,
        parentId,
        new Date(1_767_225_600_000 + index * 1_000).toISOString(),
        {
          role: index % 2 === 1 ? "user" : "assistant",
          content: `msg-${index}`,
          timestamp: 1_767_225_600_000 + index * 1_000,
        },
      ),
    );
    parentId = id;
  }
  return entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
}

async function writeSession(sessionsRoot, cwd, id, content) {
  const directory = getSessionStorageDir(cwd, sessionsRoot);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, `${id}.jsonl`), content);
}

async function setup(options = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "mesh-pocket-")));
  const agentId = options.agentId ?? AGENT_ID;
  const controlId = options.controlId ?? CONTROL_ID;
  const key = options.key ?? CONTROL_KEY;
  const homeDir = join(root, "home");
  const credentialsPath = join(homeDir, ".pi-mesh", "control-credentials.json");
  const project = options.project ?? "/fixture/project";
  const cwd = join(root, "project");
  const sessionsRoot = join(root, "sessions");
  await mkdir(cwd, { recursive: true });
  await mkdir(join(homeDir, ".pi-mesh"), { recursive: true, mode: 0o700 });
  await mkdir(sessionsRoot, { recursive: true });
  const writeCredentials = async (credential = key) => {
    await writeFile(
      credentialsPath,
      JSON.stringify({
        credentials: [
          {
            controlId,
            credential: credential.toString("base64"),
            pairedAt: new Date().toISOString(),
          },
        ],
      }),
      { mode: 0o600 },
    );
  };
  await writeCredentials();
  await writeSession(
    sessionsRoot,
    cwd,
    SESSION_ID,
    options.sessionContent ?? richSessionEntries(cwd),
  );
  // An unrelated session must never be exposed by the provider.
  await writeSession(
    sessionsRoot,
    join(root, "other-project"),
    OTHER_SESSION_ID,
    JSON.stringify({
      type: "session",
      version: 3,
      id: OTHER_SESSION_ID,
      timestamp: "2026-01-01T00:00:00.000Z",
      cwd: join(root, "other-project"),
    }) + "\n",
  );

  const commands = [];
  const answers = [];
  const reports = [];
  let spawnCount = 0;
  const state = { failNextCommand: false, sessionId: SESSION_ID, models: [] };
  const jobOptions = {
    maxJobs: options.maxJobs,
    spawnJob: (spec, report) => {
      spawnCount += 1;
      reports.push(report);
      let markReady = () => undefined;
      const ready = new Promise((resolve) => {
        markReady = resolve;
      });
      queueMicrotask(() => {
        report.session(state.sessionId);
        markReady();
      });
      return {
        pid: 100 + spawnCount,
        argv: [],
        stdioClosed: false,
        ready,
        command: async (command) => {
          commands.push(command);
          if (state.failNextCommand) {
            state.failNextCommand = false;
            throw new Error("fixture steer failure");
          }
          if (command.type === "get_state")
            return {
              type: "response",
              command: "get_state",
              success: true,
              data: {
                model: state.model,
                sessionId: state.sessionId,
                isStreaming: state.busy ?? false,
                pendingMessageCount: state.pending ?? 0,
              },
            };
          if (command.type === "get_session_stats")
            return { success: true, data: { cost: 1 } };
          if (command.type === "get_available_models")
            return { success: true, data: { models: state.models } };
          if (command.type === "set_model") {
            const model = state.models.find(
              (m) =>
                m.provider === command.provider && m.id === command.modelId,
            );
            if (!model) throw new Error("Model not found");
            if (!options.ignoreSet)
              state.model = { ...model, name: "Read back" };
            return { success: true, data: model };
          }
          if (command.type === "prompt" && state.promptError)
            return { success: false, error: state.promptError };
          if (command.type === "prompt")
            return {
              type: "response",
              command: "prompt",
              success: true,
              data: { disposition: state.disposition ?? "started" },
            };
          if (command.type === "abort") return { success: true };
          throw new Error("Unexpected Pi command");
        },
        answerDialog(id, response) {
          answers.push({ id, response });
          return !options.failWrite;
        },
        close: async () => report.exited({ code: 0, signal: null }),
      };
    },
    unacknowledgedTtlMs: 10_000,
    logger,
  };
  let jobs = new JobManager(jobOptions);
  const presence = new SessionPresence();
  if (options.otherOwner) presence.register(SESSION_ID, "fixture");
  const serverOptions = {
    host: "127.0.0.1",
    port: 0,
    swarmKey: SWARM_KEY,
    identity: { peerId: agentId, name: "adapter-agent" },
    controlCredentials: [
      {
        controlId,
        credential: key.toString("base64"),
        pairedAt: new Date().toISOString(),
      },
      {
        controlId: "other-owner",
        credential: Buffer.alloc(32, 8).toString("base64"),
        pairedAt: new Date().toISOString(),
      },
    ],
    workspaceRoot: cwd,
    presence,
    sessionsRoot,
    runsTmp: root,
    spawnPolicy: parseSpawnPolicy(options.closed ? "" : controlId, ""),
  };
  let server = createAgentServer({ ...serverOptions, jobs });
  const address = await server.start();
  const record = await jobs.startReady({
    peerId: options.otherOwner ? "other-owner" : controlId,
    originKind: "control",
    interactive: options.interactive === true,
    project,
    cwd,
    name: "fixture-job",
  });
  jobs.acknowledge(record.id);

  const envBaseline = {};
  for (const key of ENV_KEYS) envBaseline[key] = process.env[key];
  const setEnv = (overrides = {}) => {
    const defaults = {
      POCKET_MESH_HOST: "127.0.0.1",
      POCKET_MESH_PORT: String(address.port),
      POCKET_MESH_PEER_ID: agentId,
      POCKET_MESH_JOB_ID: record.id,
      POCKET_MESH_SESSION_ID: SESSION_ID,
      POCKET_MESH_HOME: homeDir,
    };
    for (const key of ENV_KEYS) {
      if (key !== "HOME") delete process.env[key];
    }
    const merged = { ...defaults, ...overrides };
    for (const [key, value] of Object.entries(merged)) {
      if (value !== undefined) process.env[key] = value;
    }
  };
  setEnv();

  const report = () => reports.at(-1);
  const cleanup = async () => {
    await server.stop().catch(() => undefined);
    await jobs.shutdown().catch(() => undefined);
    for (const key of ENV_KEYS) {
      if (envBaseline[key] === undefined) delete process.env[key];
      else process.env[key] = envBaseline[key];
    }
    await rm(root, { recursive: true, force: true });
  };
  return {
    root,
    homeDir,
    credentialsPath,
    writeCredentials,
    project,
    cwd,
    sessionsRoot,
    jobs,
    server,
    node: {
      id: agentId,
      name: options.name ?? "First node",
      host: "127.0.0.1",
      port: address.port,
      controlId,
      credentialsPath,
    },
    port: address.port,
    record,
    commands,
    answers,
    reports,
    report,
    state,
    spawnCount: () => spawnCount,
    async restart() {
      await server.stop();
      await jobs.shutdown();
      jobs = new JobManager(jobOptions);
      server = createAgentServer({ ...serverOptions, jobs });
      this.jobs = jobs;
      this.server = server;
      this.node.port = (await server.start()).port;
    },
    setEnv,
    cleanup,
  };
}

async function withHarness(options, run) {
  const harness = await setup(options);
  try {
    await run(harness);
  } finally {
    await harness.cleanup();
  }
}

test("list returns the one pinned live job and history returns bounded user/assistant text only", async () => {
  await withHarness({}, async (harness) => {
    const listed = await provider.list();
    assert.deepEqual(listed, [
      {
        id: SESSION_ID,
        title: "/fixture/project",
        cwd: harness.cwd,
      },
    ]);

    const history = await provider.history(SESSION_ID);
    assert.deepEqual(history, [
      { role: "user", text: "hello history", timestamp: 1_767_225_601_000 },
      { role: "assistant", text: "world", timestamp: 1_767_225_602_000 },
      { role: "user", text: "A".repeat(4_000), timestamp: 1_767_225_605_000 },
    ]);
    assert.equal(
      history.some((entry) => entry.text.includes("TOOL_OUTPUT")),
      false,
      "tool results must be excluded",
    );
    assert.equal(
      history.some((entry) => entry.text.includes("SECRET_THINKING")),
      false,
      "thinking content must be excluded",
    );
    assert.equal(
      history.every(
        (entry) =>
          (entry.role === "user" || entry.role === "assistant") &&
          typeof entry.text === "string" &&
          typeof entry.timestamp === "number",
      ),
      true,
    );
    assert.equal(harness.spawnCount(), 1, "provider must not spawn a Pi job");
  });
});

test("history is bounded to 200 messages", async () => {
  await withHarness({ sessionContent: undefined }, async (harness) => {
    // Rewrite the session fixture for this harness before calling history.
    await writeSession(
      harness.sessionsRoot,
      harness.cwd,
      SESSION_ID,
      boundSessionEntries(harness.cwd),
    );
    const history = await provider.history(SESSION_ID);
    assert.equal(history.length, 200);
    assert.equal(history[0].text, "msg-51");
    assert.equal(history[199].text, "msg-250");
    assert.equal(harness.spawnCount(), 1);
  });
});

test("send calls session.steer exactly once and does not retry or spawn", async () => {
  await withHarness({}, async (harness) => {
    await provider.send(SESSION_ID, "steer from pocket");
    assert.equal(harness.spawnCount(), 1);
    assert.deepEqual(harness.commands, [
      {
        type: "prompt",
        message: "steer from pocket",
        streamingBehavior: "steer",
      },
    ]);

    harness.state.failNextCommand = true;
    await assert.rejects(
      provider.send(SESSION_ID, "once only"),
      /Internal error|steer/i,
    );
    assert.equal(
      harness.commands.length,
      2,
      "a failed steer must be attempted exactly once, with no retry",
    );
    assert.deepEqual(harness.commands[1], {
      type: "prompt",
      message: "once only",
      streamingBehavior: "steer",
    });
    assert.equal(harness.spawnCount(), 1);
  });
});

// Observe the signed requests, but still let the real loopback agent verify and
// execute them. Drop an ACK only after consuming the response from the agent.
function observeCalls(t, loseAck = false) {
  const calls = [];
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { skill, input } = JSON.parse(init.body).params.message.parts[0].data;
    calls.push({ skill, job: input.job_id, input, redirect: init.redirect });
    const response = await fetch(url, init);
    if (
      loseAck === skill ||
      (loseAck === true && skill === "session.decision.respond")
    ) {
      await response.arrayBuffer();
      throw new Error("lost ACK: PRIVATE_TEXT");
    }
    return response;
  });
  return calls;
}

test("signed queue preserves a settlement between idle reads without sending or streaming", async () => {
  await withHarness({}, async (h) => {
    assert.equal(
      provider.backgroundQueue,
      true,
      "opt in to closed-session revision checks",
    );
    const before = await provider.queue(SESSION_ID);
    h.report().event({ type: "agent_settled" });
    const after = await provider.queue(SESSION_ID);
    assert.equal(before.busy, false);
    assert.equal(after.busy, false);
    assert.equal(after.revision, 1);
    assert.equal(before.revision, 0);
    assert.deepEqual(
      h.commands.map((c) => c.type),
      ["get_state", "get_state"],
    );
  });
});

test("signed queue accepts a legacy agent but not an invalid settlement revision", async (t) => {
  await withHarness({}, async (h) => {
    const legacy = { busy: false, steering: [], followUp: [] };
    let snapshot = legacy;
    t.mock.method(h.jobs, "queueSnapshot", async () => snapshot);
    assert.deepEqual(await provider.queue(SESSION_ID), legacy);
    for (const revision of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, "private"]) {
      snapshot = { ...legacy, revision };
      await assert.rejects(provider.queue(SESSION_ID), /malformed result/);
    }
  });
});

test("signed queue and enqueue use the selected job and preserve Pi's modes, text and dispositions", async (t) => {
  const calls = observeCalls(t);
  await withHarness({}, async (a) => {
    await withHarness(SECOND_NODE, async (b) => {
      useNodes(a.node, b.node);
      const [, { id }] = await provider.list();
      calls.length = 0;
      const job = { job_id: b.record.id };
      assert.deepEqual(await provider.queue(id), {
        revision: 0,
        busy: false,
        steering: [],
        followUp: [],
      });
      const pending = { steering: ["same", "same"], followUp: [" later "] };
      b.state.busy = true;
      b.state.pending = 3;
      b.report().event({ type: "queue_update", ...pending });
      assert.deepEqual(await provider.queue(id), {
        busy: true,
        revision: 0,
        ...pending,
      });
      const expected = [
        ["process.list", {}],
        ["session.queue", job],
        ["process.list", {}],
        ["session.queue", job],
      ];
      const prompts = [];
      for (const [mode, message, disposition] of [
        ["steer", " change course ", "queued"],
        ["followUp", "é".repeat(2048), "started"],
        ["followUp", "/custom", "handled"],
      ]) {
        b.state.disposition = disposition;
        assert.deepEqual(await provider.enqueue(id, mode, message), {
          disposition,
        });
        expected.push(
          ["process.list", {}],
          ["session.enqueue", { ...job, mode, message }],
        );
        prompts.push({ type: "prompt", message, streamingBehavior: mode });
      }
      assert.deepEqual(
        calls.map(({ skill, input }) => [skill, input]),
        expected,
      );
      assert.ok(calls.every((c) => c.redirect === "error"));
      assert.deepEqual(
        b.commands.filter((c) => c.type === "prompt"),
        prompts,
      );
      assert.deepEqual(a.commands, []);
      assert.equal(b.spawnCount(), 1);
    });
  });
});

test("enqueue rejects invalid input before submission; a lost ACK never retries, falls back or replaces the send anchor", async (t) => {
  const calls = observeCalls(t, "session.enqueue");
  await withHarness({}, async (h) => {
    await provider.send(SESSION_ID, "original");
    h.state.busy = true;
    h.state.disposition = "queued";
    calls.length = 0;
    for (const [mode, message] of [
      ["follow_up", "not the wire mode"],
      ["steer", "  "],
      ["followUp", 3],
      ["steer", "é".repeat(2049)],
    ]) {
      await assert.rejects(
        provider.enqueue(SESSION_ID, mode, message),
        /mode|message/i,
      );
    }
    assert.deepEqual(calls, []);
    await assert.rejects(
      provider.enqueue(SESSION_ID, "followUp", "PRIVATE_TEXT"),
      { message: "session.enqueue outcome unknown; do not retry" },
    );
    assert.deepEqual(
      calls.map((c) => c.skill),
      ["process.list", "session.enqueue"],
    );
    assert.deepEqual(
      h.commands.filter((c) => c.type === "prompt").map((c) => c.message),
      ["original", "PRIVATE_TEXT"],
    );
    assert.equal(h.spawnCount(), 1);
    const { event } = h.report();
    event(userStart("original", ANCHOR_TS));
    event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "ok" },
    });
    event({ type: "agent_settled", aborted: false });
    assert.deepEqual(
      await withDeadline(Array.fromAsync(provider.stream(SESSION_ID))),
      [{ type: "delta", text: "ok" }, { type: "end" }],
    );
  });
});

test("enqueue distinguishes idle refusal from an unconfirmed Pi disposition and never resubmits", async (t) => {
  const calls = observeCalls(t);
  await withHarness({}, async (h) => {
    await assert.rejects(provider.enqueue(SESSION_ID, "steer", "idle"), {
      code: -32113,
    });
    assert.deepEqual(h.commands, [{ type: "get_state" }]);
    h.state.busy = true;
    h.state.disposition = "delivered";
    await assert.rejects(
      provider.enqueue(SESSION_ID, "followUp", "next"),
      /outcome unknown.*do not retry/,
    );
    assert.deepEqual(
      calls.map((c) => c.skill),
      ["process.list", "session.enqueue", "process.list", "session.enqueue"],
    );
    assert.deepEqual(h.commands.slice(1), [
      { type: "get_state" },
      { type: "prompt", message: "next", streamingBehavior: "followUp" },
    ]);
  });
});

test("queue and enqueue propagate a closed gate without calling Pi or falling back to steer", async (t) => {
  const calls = observeCalls(t);
  await withHarness({ closed: true }, async (h) => {
    await assert.rejects(provider.queue(SESSION_ID), { code: -32102 });
    await assert.rejects(provider.enqueue(SESSION_ID, "steer", "private"), {
      code: -32102,
    });
    assert.deepEqual(
      calls.map((c) => c.skill),
      ["process.list", "session.queue", "process.list", "session.enqueue"],
    );
    assert.deepEqual(h.commands, []);
  });
});

const MODEL = { provider: "second", id: "exact/v1" };

test("signed model list and change use only the selected job, project safe fields and read back fresh status", async (t) => {
  const calls = observeCalls(t);
  await withHarness({}, async (a) => {
    await withHarness(SECOND_NODE, async (b) => {
      useNodes(a.node, b.node);
      const [, { id }] = await provider.list();
      assert.deepEqual(await provider.models(id), {
        current: null,
        models: [],
      });
      const first = { provider: "first", id: MODEL.id, name: "One" };
      b.state.model = { ...first, headers: { authorization: "SECRET" } };
      b.state.models = [b.state.model, { ...MODEL, apiKey: "SECRET" }];
      calls.length = 0;
      assert.deepEqual(await provider.models(id), {
        current: first,
        models: [first, MODEL],
      });
      assert.deepEqual(await provider.setModel(id, MODEL), {
        current: { ...MODEL, name: "Read back" },
      });
      const job = { job_id: b.record.id };
      assert.deepEqual(
        calls.map(({ skill, input }) => [skill, input]),
        [
          ["process.list", {}],
          ["session.status", job],
          ["session.models", job],
          ["process.list", {}],
          ["session.models", job],
          [
            "session.set_model",
            { ...job, provider: MODEL.provider, model_id: MODEL.id },
          ],
          ["session.status", job],
        ],
      );
      assert.deepEqual(a.commands, []);
      assert.equal(b.spawnCount(), 1);
      b.state.models = [first];
      calls.length = 0;
      for (const choice of [
        MODEL,
        { ...first, id: "exact" },
        { ...first, id: "exact/v1 " },
      ]) {
        await assert.rejects(provider.setModel(id, choice), /catalog/i);
      }
      assert.equal(
        calls.some((c) => c.skill === "session.set_model"),
        false,
      );
    });
  });
});

test("model changes never retry after a closed gate, lost ACK or mismatched status", async (t) => {
  for (const options of [
    { closed: true },
    { ignoreSet: true },
    { lost: true },
  ]) {
    const calls = observeCalls(t, options.lost && "session.set_model");
    await withHarness(options, async (h) => {
      h.state.models = [MODEL];
      h.state.model = { ...MODEL, provider: "other" };
      await assert.rejects(
        provider.setModel(SESSION_ID, MODEL),
        options.closed ? { code: -32102 } : /unknown.*do not retry/i,
      );
      assert.equal(
        calls.filter((c) => c.skill === "session.set_model").length,
        1,
      );
      assert.equal(
        h.commands.filter((c) => c.type === "set_model").length,
        options.closed ? 0 : 1,
      );
      assert.equal(h.spawnCount(), 1);
    });
    t.mock.restoreAll();
  }
});

test("owner reconnects and answers exact choice, input, false and cancel on the original pipe", async (t) => {
  const calls = observeCalls(t);
  await withHarness({ interactive: true }, async (h) => {
    const { dialog } = h.report();
    dialog({
      id: 1,
      method: "select",
      title: "<untrusted>",
      options: ["A", " B "],
    });
    dialog({ id: 2, method: "input", title: "Text", placeholder: "hint" });
    dialog({ id: 3, method: "confirm", title: "Proceed?", message: "Check" });
    dialog({ id: 4, method: "confirm", title: "Cancel?" });
    const snapshot = await provider.decisions(SESSION_ID);
    assert.deepEqual(await provider.decisions(SESSION_ID), snapshot);
    const { decisions } = snapshot;
    assert.deepEqual(
      decisions.map((d) => d.title),
      ["<untrusted>", "Text", "Proceed?", "Cancel?"],
    );
    assert.equal(decisions[1].placeholder, "hint");
    assert.equal(decisions[2].message, "Check");
    for (const [index, answer] of [
      [0, { kind: "choice", value: "B" }],
      [1, { kind: "text", value: "é".repeat(2049) }],
      [2, { kind: "confirm", value: "false" }],
      [2, { kind: "text", value: "PRIVATE_TEXT" }],
      [2, { kind: "confirm", value: true, extra: true }],
      [3, { kind: "cancel", value: false }],
    ]) {
      await assert.rejects(
        provider.answer(SESSION_ID, decisions[index].handle, answer),
        /invalid decision answer/i,
      );
    }
    assert.equal(
      calls.some((c) => c.skill === "session.decision.respond"),
      false,
    );
    const receipts = [];
    for (const [i, answer] of [
      { kind: "choice", value: " B " },
      { kind: "text", value: " PRIVATE_TEXT " },
      { kind: "confirm", value: false },
      { kind: "cancel" },
    ].entries()) {
      const { handle } = decisions[i];
      const { receipt } = await provider.answer(SESSION_ID, handle, answer);
      assert.deepEqual(receipt, {
        handle,
        job_id: h.record.id,
        actor: { kind: "control", id: CONTROL_ID },
        authority: "owner",
        grant_id: null,
        at: receipt.at,
        pi_acknowledged: false,
        outcome: i === 3 ? "cancelled" : "answered",
      });
      receipts.push(receipt);
    }
    await assert.rejects(
      provider.answer(SESSION_ID, decisions[0].handle, { kind: "cancel" }),
      /pending owner/i,
    );
    assert.deepEqual(await provider.decisions(SESSION_ID), {
      decisions: [],
      receipts,
    });
    assert.deepEqual(h.answers, [
      { id: 1, response: { value: " B " } },
      { id: 2, response: { value: " PRIVATE_TEXT " } },
      { id: 3, response: { confirmed: false } },
      { id: 4, response: { cancelled: true } },
    ]);
    assert.equal(
      calls.filter((c) => c.skill === "session.decision.respond").length,
      4,
    );
    for (const call of calls) {
      if (call.skill !== "process.list") assert.equal(call.job, h.record.id);
      assert.equal(call.redirect, "error");
    }
    assert.deepEqual(h.commands, []);
    assert.equal(h.spawnCount(), 1);
  });
});

test("even an answerable paired delegate cannot view or answer through Pocket", async (t) => {
  const calls = observeCalls(t);
  await withHarness({ interactive: true, otherOwner: true }, async (h) => {
    h.report().dialog({ id: 1, method: "confirm", title: "Private" });
    const owner = { kind: "control", id: "other-owner" };
    const filter = { jobId: h.record.id, nodeId: AGENT_ID };
    const [{ handle }] = h.jobs.decisions.list(owner, filter).decisions;
    h.jobs.decisions.configure(owner, {
      action: "set_standing",
      grant: {
        delegate_id: CONTROL_ID,
        job_id: h.record.id,
        handle,
        decisions: ["confirm"],
        allow_cancel: false,
        expires_at: new Date(Date.now() + 60_000).toISOString(),
      },
    });
    const delegate = { kind: "control", id: CONTROL_ID };
    const [view] = h.jobs.decisions.list(delegate, filter).decisions;
    assert.equal(view.authority, "delegate");
    assert.equal(view.answerable, true);
    assert.deepEqual(await provider.decisions(SESSION_ID), {
      decisions: [],
      receipts: [],
    });
    const answer = { kind: "confirm", value: true };
    await assert.rejects(
      provider.answer(SESSION_ID, handle, answer),
      /pending owner/i,
    );
    assert.deepEqual(h.answers, []);
    assert.equal(
      calls.some((c) => c.skill === "session.decision.respond"),
      false,
    );
    await h.jobs.decisions.respond(delegate, { ...filter, handle, answer });
    assert.equal(
      h.jobs.decisions.list(delegate, filter).receipts[0].authority,
      "delegate",
    );
    assert.deepEqual((await provider.decisions(SESSION_ID)).receipts, []);
  });
});

test("lost ACK reconciles once by pinned job, handle and owner; never retries or claims Pi consumption", async (t) => {
  const calls = observeCalls(t, true);
  await withHarness({ interactive: true }, async (h) => {
    const store = h.jobs.decisions;
    const list = store.list.bind(store);
    for (const id of [1, 2]) {
      h.report().dialog({ id, method: "input", title: "Name?" });
      const [{ handle }] = (await provider.decisions(SESSION_ID)).decisions;
      if (id === 2) {
        // Keep the first real receipt and inject lookalikes for the lost one.
        store.list = (...args) => {
          const result = list(...args);
          const r = result.receipts[0];
          result.receipts = [
            r,
            { ...r, handle, job_id: "wrong" },
            { ...r, handle, actor: { kind: "control", id: "other-owner" } },
            { ...r, handle, authority: "delegate", grant_id: "g" },
            { ...r, handle, actor: null, authority: null },
          ];
          return result;
        };
      }
      calls.length = 0;
      const answer = provider.answer(SESSION_ID, handle, {
        kind: "text",
        value: "PRIVATE_TEXT",
      });
      if (id === 1) {
        const { receipt } = await answer;
        assert.equal(receipt.handle, handle);
        assert.equal(receipt.outcome, "answered");
        assert.equal(receipt.pi_acknowledged, false);
      } else {
        await assert.rejects(answer, (error) => {
          assert.match(error.message, /outcome unknown/i);
          assert.doesNotMatch(error.message, /PRIVATE_TEXT/);
          return true;
        });
      }
      assert.deepEqual(
        calls.map((c) => c.skill),
        [
          "process.list",
          "session.decisions",
          "session.decision.respond",
          "session.decisions",
        ],
      );
      assert.equal(h.answers.length, id);
    }
  });
});

test("write_uncertain is final; a coded race refusal is not a lost ACK", async (t) => {
  const calls = observeCalls(t);
  await withHarness({ interactive: true, failWrite: true }, async (h) => {
    h.report().dialog({ id: 1, method: "confirm", title: "Proceed?" });
    const [{ handle }] = (await provider.decisions(SESSION_ID)).decisions;
    const store = h.jobs.decisions;
    const stale = store.list.bind(store);
    const snapshot = stale(
      { kind: "control", id: CONTROL_ID },
      { jobId: h.record.id, nodeId: AGENT_ID },
    );
    const { receipt } = await provider.answer(SESSION_ID, handle, {
      kind: "cancel",
    });
    assert.equal(receipt.outcome, "write_uncertain");
    assert.equal(calls.at(-1).skill, "session.decision.respond");
    store.list = () => snapshot;
    await assert.rejects(
      provider.answer(SESSION_ID, handle, { kind: "confirm", value: true }),
      { code: -32112 },
    );
    assert.equal(calls.at(-1).skill, "session.decision.respond");
    assert.equal(h.answers.length, 1);
  });
});

test("abort retires pending handles and reaches Pi even when decisions are gated off", async (t) => {
  const calls = observeCalls(t);
  for (const closed of [false, true]) {
    await withHarness({ interactive: true, closed }, async (h) => {
      h.report().dialog({ id: 1, method: "confirm", title: "Proceed?" });
      if (closed)
        await assert.rejects(provider.decisions(SESSION_ID), { code: -32102 });
      calls.length = 0;
      await provider.abort(SESSION_ID);
      assert.deepEqual(
        calls.map((c) => c.skill),
        ["process.list", "session.abort"],
      );
      assert.deepEqual(h.commands, [{ type: "abort" }]);
      assert.deepEqual(h.answers, [{ id: 1, response: { cancelled: true } }]);
      if (!closed) {
        const { decisions, receipts } = await provider.decisions(SESSION_ID);
        assert.deepEqual(decisions, []);
        assert.equal(receipts[0].actor, null);
        assert.equal(receipts[0].outcome, "aborted");
      }
    });
  }
});

// Fixture durable tail from richSessionEntries is 1_767_225_605_000.
const DURABLE_TAIL = 1_767_225_605_000;
const ANCHOR_TS = DURABLE_TAIL + 5_000;

function userStart(text, timestamp) {
  const message = { role: "user", content: [{ type: "text", text }] };
  if (timestamp !== undefined) message.timestamp = timestamp;
  return { type: "message_start", message };
}

function assistantStart(timestamp) {
  return {
    type: "message_start",
    message: { role: "assistant", content: [], timestamp },
  };
}

async function withDeadline(
  promise,
  ms = 2_000,
  message = "provider.stream hung waiting for an event",
) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function failure(errorMessage, timestamp = ANCHOR_TS + 1) {
  return {
    role: "assistant",
    stopReason: "error",
    errorMessage,
    timestamp,
    content: [{ type: "text", text: "SECRET failed content" }],
  };
}

async function persistTurn(h, messages) {
  const lines = messages.map((message, i) =>
    JSON.stringify(
      messageEntry(
        `t${i}`,
        i === 0 ? "m5" : `t${i - 1}`,
        new Date(message.timestamp).toISOString(),
        message,
      ),
    ),
  );
  await writeSession(
    h.sessionsRoot,
    h.cwd,
    SESSION_ID,
    richSessionEntries(h.cwd) + lines.join("\n") + "\n",
  );
}

test("durable history keeps only final errors per prompt, never raw provider details or failed content", async () => {
  await withHarness({}, async (h) => {
    await persistTurn(h, [
      failure("429 SECRET"),
      {
        role: "assistant",
        timestamp: ANCHOR_TS + 2,
        content: "recovered",
        stopReason: "stop",
      },
      userStart("next", ANCHOR_TS + 3).message,
      failure("getaddrinfo ENOTFOUND SECRET.private.example", ANCHOR_TS + 4),
      {
        ...failure("401 Unauthorized: Bearer SECRET", ANCHOR_TS + 5),
        content: [],
      },
      userStart("again", ANCHOR_TS + 6).message,
      failure("SECRET prompt with no known cause", ANCHOR_TS + 7),
    ]);
    assert.deepEqual((await provider.history(SESSION_ID)).slice(3), [
      { role: "assistant", timestamp: ANCHOR_TS + 2, text: "recovered" },
      { role: "user", timestamp: ANCHOR_TS + 3, text: "next" },
      {
        role: "assistant",
        timestamp: ANCHOR_TS + 5,
        text: "",
        error: "Provider authentication failed.",
      },
      { role: "user", timestamp: ANCHOR_TS + 6, text: "again" },
      {
        role: "assistant",
        timestamp: ANCHOR_TS + 7,
        text: "",
        error: "Model request failed.",
      },
    ]);
  });
});

test("signed stream covers automatic follow-ups until agent_settled; history restores distinct turns", async () => {
  await withHarness({}, async (h) => {
    await provider.send(SESSION_ID, "first");
    const { event } = h.report();
    const first = userStart("first", ANCHOR_TS);
    const next = userStart("next", ANCHOR_TS + 1);
    const reply = (content, timestamp) => ({
      role: "assistant",
      stopReason: "stop",
      content,
      timestamp,
    });
    const a = reply("one", ANCHOR_TS + 2);
    const b = reply("two", ANCHOR_TS + 3);
    event({ type: "agent_start" });
    event(first);
    h.state.busy = true;
    h.state.disposition = "queued";
    assert.deepEqual(await provider.enqueue(SESSION_ID, "followUp", "next"), {
      disposition: "queued",
    });
    event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: a.content },
    });
    const stream = provider.stream(SESSION_ID);
    assert.deepEqual((await withDeadline(stream.next())).value, {
      type: "delta",
      text: "one",
    });
    event({ type: "message_end", message: a });
    event({
      type: "agent_end",
      messages: [first.message, a],
      willRetry: false,
    });
    event({ type: "queue_update", steering: [], followUp: ["next"] });
    event({ type: "agent_start" });
    event({ type: "queue_update", steering: [], followUp: [] });
    event(next);
    event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: b.content },
    });
    event({ type: "message_end", message: b });
    event({ type: "agent_end", messages: [next.message, b], willRetry: false });
    await persistTurn(h, [first.message, a, next.message, b]);
    event({ type: "agent_settled", aborted: false });
    assert.deepEqual(await withDeadline(Array.fromAsync(stream)), [
      { type: "delta", text: "two" },
      { type: "end" },
    ]);
    assert.deepEqual((await provider.history(SESSION_ID)).slice(-4), [
      { role: "user", text: "first", timestamp: ANCHOR_TS },
      { role: "assistant", text: "one", timestamp: a.timestamp },
      { role: "user", text: "next", timestamp: ANCHOR_TS + 1 },
      { role: "assistant", text: "two", timestamp: b.timestamp },
    ]);
  });
});

test("a sparse follow-up settlement checks its own durable reply, not the first streamed answer", async () => {
  await withHarness({}, async (h) => {
    await provider.send(SESSION_ID, "first");
    const { event } = h.report();
    const start = userStart("first", ANCHOR_TS);
    const next = userStart("next", ANCHOR_TS + 1);
    event(start);
    event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "ok" },
    });
    event(next);
    await persistTurn(h, [
      start.message,
      { role: "assistant", content: "ok", timestamp: ANCHOR_TS + 2 },
      next.message,
      failure("429 SECRET", ANCHOR_TS + 3),
    ]);
    event({ type: "agent_settled", aborted: false });
    assert.deepEqual(
      await withDeadline(Array.fromAsync(provider.stream(SESSION_ID))),
      [
        { type: "delta", text: "ok" },
        { type: "error", message: "Provider rate limit reached." },
      ],
    );
  });
});

test("signed stream skips retrying agent_end and does not mark a later success as failed", async () => {
  await withHarness({}, async (h) => {
    await provider.send(SESSION_ID, "try");
    const { event } = h.report();
    event(userStart("try", ANCHOR_TS));
    const message = failure("429 SECRET");
    event({ type: "message_end", message });
    event({ type: "turn_end", message });
    event({ type: "agent_end", messages: [message], willRetry: true });
    event({ type: "auto_retry_start", errorMessage: message.errorMessage });
    event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "ok" },
    });
    event({
      type: "message_end",
      message: { role: "assistant", stopReason: "stop", content: "ok" },
    });
    event({ type: "auto_retry_end", success: true });
    event({ type: "agent_settled" });
    assert.deepEqual(
      await withDeadline(Array.fromAsync(provider.stream(SESSION_ID))),
      [{ type: "delta", text: "ok" }, { type: "end" }],
    );
  });
});

test("an omitted retry attempt is not final while waiting, and a durable recovery survives a sparse live tail", async () => {
  await withHarness({}, async (h) => {
    await provider.send(SESSION_ID, "recover");
    const start = userStart("recover", ANCHOR_TS);
    const failed = failure("429 SECRET");
    const { event } = h.report();
    event(start);
    event({ type: "agent_end", messages: [failed], willRetry: true });
    event({ type: "auto_retry_start", errorMessage: failed.errorMessage });
    const iso = new Date(ANCHOR_TS).toISOString();
    const lines = [
      messageEntry("u", "m5", iso, start.message),
      messageEntry("a", "u", iso, failed),
      {
        type: "context_edit",
        id: "edit",
        parentId: "a",
        timestamp: iso,
        targetId: "a",
        replacement: null,
      },
    ];
    const persist = () =>
      writeSession(
        h.sessionsRoot,
        h.cwd,
        SESSION_ID,
        richSessionEntries(h.cwd) +
          lines.map((line) => JSON.stringify(line)).join("\n") +
          "\n",
      );
    await persist();
    assert.equal(
      (await provider.history(SESSION_ID)).at(-1).text,
      "recover",
      "omitted attempt is not final",
    );
    lines.push(
      messageEntry("b", "edit", iso, {
        role: "assistant",
        timestamp: ANCHOR_TS + 2,
        content: "recovered",
        stopReason: "stop",
      }),
    );
    await persist();
    event({ type: "auto_retry_end", success: true });
    event({ type: "agent_settled" });
    assert.deepEqual(
      await withDeadline(Array.fromAsync(provider.stream(SESSION_ID))),
      [{ type: "delta", text: "recovered" }, { type: "end" }],
    );
  });
});

test("signed stream reports one safe final error and history retains the same failure on refresh", async () => {
  for (const [detail, expected, source] of [
    [
      "getaddrinfo ENOTFOUND api.openai.com SECRET prompt",
      "DNS lookup failed for api.openai.com.",
      "message_end",
    ],
    [
      "getaddrinfo EAI_AGAIN SECRET.example.org",
      "DNS lookup failed for the model provider.",
      "agent_end",
    ],
    ["HTTP 429 PRIVATE_PROMPT", "Provider rate limit reached.", "turn_end"],
    ["invalid API key: SECRET", "Provider authentication failed.", "durable"],
    [
      '403: {"message":"Key limit exceeded (total limit). SECRET","metadata":{"limit_source":"openrouter_key_limit"}}',
      "OpenRouter API key spending limit reached. Switch providers or review the key limit.",
      "agent_end",
    ],
  ]) {
    await withHarness({}, async (h) => {
      await provider.send(SESSION_ID, "try");
      const start = userStart("try", ANCHOR_TS);
      const message = failure(detail);
      const { event } = h.report();
      event(start);
      if (source === "agent_end")
        event({ type: source, messages: [message], willRetry: false });
      else if (source !== "durable") event({ type: source, message });
      event({ type: "agent_settled" });
      if (source === "durable") await persistTurn(h, [start.message, message]);
      assert.deepEqual(
        await withDeadline(Array.fromAsync(provider.stream(SESSION_ID))),
        [{ type: "error", message: expected }],
        source,
      );
      if (source !== "durable") await persistTurn(h, [start.message, message]);
      assert.deepEqual((await provider.history(SESSION_ID)).at(-1), {
        role: "assistant",
        text: "",
        timestamp: message.timestamp,
        error: expected,
      });
    });
  }
});

test("an empty settlement never silently succeeds or replays an earlier answer; rejected prompts are sanitized", async () => {
  await withHarness({}, async (h) => {
    await provider.send(SESSION_ID, "empty");
    h.report().event(userStart("empty", ANCHOR_TS));
    h.report().event({ type: "agent_settled" });
    assert.deepEqual(
      await withDeadline(Array.fromAsync(provider.stream(SESSION_ID))),
      [{ type: "error", message: "No assistant text was received." }],
    );
    h.state.promptError = "401 Unauthorized: Bearer SECRET prompt";
    await assert.rejects(provider.send(SESSION_ID, "private"), {
      message: "Provider authentication failed.",
    });
  });
});

test("stream survives intermediate tool turn_end and returns final text before settling", async () => {
  await withHarness({}, async (harness) => {
    const steerText = "steer from pocket";
    await provider.send(SESSION_ID, steerText);
    const report = harness.report();
    assert.ok(report?.event !== undefined);
    report.event({ type: "turn_start" });
    report.event(userStart(steerText, ANCHOR_TS));
    report.event({
      type: "message_update",
      assistantMessageEvent: {
        type: "thinking_delta",
        delta: "SECRET_THINKING",
      },
    });
    report.event({
      type: "message_update",
      assistantMessageEvent: { type: "toolcall_start", toolName: "bash" },
    });
    report.event({ type: "turn_end", message: { stopReason: "toolUse" } });
    report.event({ type: "turn_start" });
    report.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "live-1" },
    });
    report.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "live-2" },
    });
    report.event({ type: "turn_end" });
    report.event({ type: "agent_settled" });

    const events = [];
    for await (const event of provider.stream(SESSION_ID)) events.push(event);
    assert.deepEqual(events, [
      { type: "delta", text: "live-1" },
      { type: "delta", text: "live-2" },
      { type: "end" },
    ]);
    assert.equal(harness.spawnCount(), 1);
  });
});

test("stream rejects stale ring replay with old identical user text, stale turn_end and stale agent_settled", async () => {
  await withHarness({}, async (harness) => {
    const steerText = "Reply with exactly M3-BRIDGED and nothing else.";
    await provider.send(SESSION_ID, steerText);
    const report = harness.report();
    assert.ok(report?.event !== undefined);

    // Older turn: IDENTICAL user text, timestamp at/below the durable tail,
    // and no timestamp on an even earlier copy. None may anchor the stream.
    report.event(userStart(steerText));
    report.event({ type: "agent_start" });
    report.event({ type: "turn_start" });
    report.event(userStart(steerText, DURABLE_TAIL - 500));
    report.event(assistantStart(DURABLE_TAIL - 450));
    report.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "M3-ORIGINAL" },
    });
    report.event({
      type: "turn_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "M3-ORIGINAL" }],
        timestamp: DURABLE_TAIL - 450,
      },
    });
    report.event({ type: "agent_settled" });

    // Current turn: same text, timestamp after the pre-send durable tail.
    report.event({ type: "agent_start" });
    report.event({ type: "turn_start" });
    report.event(userStart(steerText, ANCHOR_TS));
    report.event(assistantStart(ANCHOR_TS + 1));
    report.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "M3-" },
    });
    report.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "BRIDGED" },
    });
    report.event({ type: "turn_end" });
    report.event({ type: "agent_settled" });

    const events = [];
    for await (const event of provider.stream(SESSION_ID)) events.push(event);
    assert.deepEqual(events, [
      { type: "delta", text: "M3-" },
      { type: "delta", text: "BRIDGED" },
      { type: "end" },
    ]);
    assert.equal(
      events.some(
        (event) => event.type === "delta" && event.text.includes("ORIGINAL"),
      ),
      false,
      "stale ring replay must never be presented as this turn",
    );
    assert.equal(harness.spawnCount(), 1);
  });
});

test("stream without a send anchor refuses live frames", async () => {
  await withHarness({}, async (harness) => {
    const report = harness.report();
    report.event({ type: "turn_start" });
    report.event(userStart("unsent", ANCHOR_TS));
    await assert.rejects(
      () => withDeadline(provider.stream(SESSION_ID).next()),
      /refusing live session stream without a recorded send anchor/i,
    );
  });
});

test("a fresh user message with different text is not the anchor and fails fast", async () => {
  await withHarness({}, async (harness) => {
    const steerText = "anchor target";
    await provider.send(SESSION_ID, steerText);
    const report = harness.report();
    report.event({ type: "agent_start" });
    report.event({ type: "turn_start" });
    report.event(userStart("not the sent text", ANCHOR_TS));
    await assert.rejects(
      () => withDeadline(provider.stream(SESSION_ID).next()),
      /does not match the sent-message anchor/i,
    );
  });
});

test("a fresh assistant turn with no user anchor fails fast", async () => {
  await withHarness({}, async (harness) => {
    const steerText = "anchor target";
    await provider.send(SESSION_ID, steerText);
    const report = harness.report();
    report.event({ type: "agent_start" });
    report.event({ type: "turn_start" });
    report.event(assistantStart(ANCHOR_TS + 10));
    report.event({
      type: "message_update",
      assistantMessageEvent: { type: "text_delta", delta: "unexpected" },
    });
    report.event({ type: "turn_end" });
    await assert.rejects(
      () => withDeadline(provider.stream(SESSION_ID).next()),
      /without the sent user message anchor/i,
    );
  });
});

test("stale-only replay whose stream closes rejects without hanging or yielding end", async () => {
  await withHarness({}, async (harness) => {
    const steerText = "anchor target";
    await provider.send(SESSION_ID, steerText);
    const originalLiveStream = harness.jobs.liveStream.bind(harness.jobs);
    let delivered = false;
    harness.jobs.liveStream = () => ({
      async next() {
        if (delivered) return { value: undefined, done: true };
        delivered = true;
        return {
          value: {
            data: {
              ...userStart(steerText, DURABLE_TAIL - 10),
              source: "live",
            },
          },
          done: false,
        };
      },
      async return() {
        return { value: undefined, done: true };
      },
    });
    try {
      await assert.rejects(
        () => withDeadline(provider.stream(SESSION_ID).next()),
        /without the sent user message anchor|missing or unmatched/i,
      );
    } finally {
      harness.jobs.liveStream = originalLiveStream;
    }
  });
});

test("stream rejects durable file replay when the job stops before attach", async () => {
  await withHarness({}, async (harness) => {
    const originalLiveStream = harness.jobs.liveStream.bind(harness.jobs);
    harness.jobs.liveStream = () => undefined;
    try {
      const iterator = provider.stream(SESSION_ID);
      await assert.rejects(
        () => iterator.next(),
        /durable file replay|non-live|refusing/i,
      );
    } finally {
      harness.jobs.liveStream = originalLiveStream;
    }
    assert.equal(harness.spawnCount(), 1);
  });
});

test("wrong job, wrong session, wrong id and ambiguous session are refused without fallback", async () => {
  await withHarness({}, async (harness) => {
    const validJobId = harness.record.id;
    try {
      // Wrong conversation id, before any network call.
      for (const call of [
        () => provider.history(OTHER_SESSION_ID),
        () => provider.models(OTHER_SESSION_ID),
        () => provider.setModel(OTHER_SESSION_ID, MODEL),
        () => provider.send(OTHER_SESSION_ID, "x"),
        () => provider.queue(OTHER_SESSION_ID),
        () => provider.enqueue(OTHER_SESSION_ID, "steer", "x"),
        () => provider.stream(OTHER_SESSION_ID).next(),
        () => provider.decisions(OTHER_SESSION_ID),
        () => provider.answer(OTHER_SESSION_ID, "x", { kind: "cancel" }),
        () => provider.abort(OTHER_SESSION_ID),
      ]) {
        await assert.rejects(call, /conversation id/);
      }
      assert.equal(harness.commands.length, 0);

      // Wrong pinned job id.
      harness.setEnv({
        POCKET_MESH_JOB_ID: "00000000-0000-4000-8000-000000000000",
      });
      await assert.rejects(() => provider.list(), /not listed/i);
      await assert.rejects(() => provider.send(SESSION_ID, "x"), /not listed/i);
      assert.equal(harness.commands.length, 0);

      // Job exists but is bound to a different session.
      harness.setEnv({ POCKET_MESH_SESSION_ID: OTHER_SESSION_ID });
      await assert.rejects(() => provider.list(), /different session/i);
      await assert.rejects(
        () => provider.send(OTHER_SESSION_ID, "x"),
        /different session/i,
      );
      assert.equal(harness.commands.length, 0);

      // Restore, then make the session ambiguous with a second running job.
      harness.setEnv();
      const second = await harness.jobs.startReady({
        peerId: CONTROL_ID,
        originKind: "control",
        project: "second",
        cwd: harness.cwd,
        name: "second",
      });
      harness.jobs.acknowledge(second.id);
      await assert.rejects(
        () => provider.list(),
        /different or ambiguous|ambiguous/i,
      );
      await assert.rejects(
        () => provider.stream(SESSION_ID).next(),
        /different or ambiguous|ambiguous/i,
      );
      for (const call of [
        () => provider.decisions(SESSION_ID),
        () => provider.queue(SESSION_ID),
        () => provider.enqueue(SESSION_ID, "followUp", "x"),
        () => provider.answer(SESSION_ID, "x", { kind: "cancel" }),
        () => provider.abort(SESSION_ID),
      ]) {
        await assert.rejects(call, /ambiguous/i);
      }
      assert.equal(harness.commands.length, 0);
      assert.equal(validJobId.length > 0, true);
    } finally {
      harness.setEnv();
    }
  });
});

function useNodes(...nodes) {
  process.env.POCKET_MESH_NODES = JSON.stringify(nodes);
}

const SECOND_NODE = {
  agentId: "22222222-2222-4222-8222-222222222222",
  controlId: "55555555-5555-4555-8555-555555555555",
  key: Buffer.alloc(32, 4),
  name: "Second node",
  interactive: true,
};

const ACK = { acknowledgeConcurrentWriters: true };
const RUNNING = { archived: false, state: "running", resumable: false };

async function lifecycle(...nodes) {
  useNodes(...nodes.map((h) => h.node));
  const dir = join(nodes[0].root, "pocket");
  await mkdir(dir, { mode: 0o700 });
  process.env.POCKET_MESH_LIFECYCLE_DIR = dir;
  return dir;
}

test("lifecycle keeps existing opaque ids, isolates archives, and recovers only observed sessions after Pocket and agent restarts", async (t) => {
  const calls = observeCalls(t);
  await withHarness({ project: "PRIVATE_PROJECT_LABEL" }, async (a) => {
    await withHarness(SECOND_NODE, async (b) => {
      useNodes(a.node, b.node);
      const [old, other] = await provider.list();
      const dir = await lifecycle(a, b);
      assert.deepEqual(
        await provider.list(),
        [
          { ...old, ...RUNNING },
          { ...other, ...RUNNING },
        ],
        "lifecycle must extend, not replace, current job ids",
      );
      await assert.rejects(provider.archive(old.id, "yes"), /boolean/);
      assert.equal(await provider.archive(old.id, true), undefined);
      assert.deepEqual(
        (await provider.list()).map((r) => r.archived),
        [true, false],
      );
      assert.equal(a.jobs.list()[0].state, "running");
      assert.ok(
        !calls.some(
          (c) => c.skill === "process.stop" || c.skill === "session.abort",
        ),
      );
      await provider.send(old.id, "PRIVATE_PROMPT");
      await a.restart();
      useNodes(a.node, b.node);
      const { default: pocket } = await import("./provider.mjs?restart");
      const rows = await pocket.list();
      assert.equal(rows.length, 2, "session.list is not an import source");
      const [stopped, live] = rows;
      assert.deepEqual(live, { ...other, ...RUNNING });
      assert.deepEqual(stopped, {
        ...old,
        title: `${a.node.name}: ${a.cwd}`,
        archived: true,
        state: "stopped",
        resumable: true,
      });
      assert.equal((await pocket.history(old.id))[0].text, "hello history");
      await pocket.archive(old.id, false);
      assert.equal((await pocket.list())[0].archived, false);
      await assert.rejects(pocket.send(old.id, "not running"));
      await assert.rejects(pocket.resume(other.id, ACK));
      const files = await readdir(dir);
      assert.ok(files.length > 0);
      for (const file of files) {
        assert.equal((await stat(join(dir, file))).mode & 0o777, 0o600);
        const metadata = await readFile(join(dir, file), "utf8");
        for (const secret of [
          "hello history",
          "SECRET_THINKING",
          "PRIVATE_PROMPT",
          "PRIVATE_PROJECT_LABEL",
          OTHER_SESSION_ID,
          CONTROL_KEY.toString("base64"),
          SECOND_NODE.key.toString("base64"),
          a.credentialsPath,
        ])
          assert.ok(
            !metadata.includes(secret),
            "metadata only, never prompts, labels, credentials or unrelated sessions",
          );
      }
      await b.server.stop();
      assert.deepEqual(
        (await pocket.list()).map((r) => r.id),
        [old.id],
      );
      await assert.rejects(pocket.resume(other.id, ACK));
      await assert.rejects(pocket.stop(other.id));
      assert.equal(calls.filter((c) => c.skill === "session.resume").length, 0);
    });
  });
});

test("lifecycle exact stop is idempotent; acknowledged interactive resume replaces the job, not the archive flag", async (t) => {
  const calls = observeCalls(t);
  await withHarness({}, async (h) => {
    await lifecycle(h);
    const [old] = await provider.list();
    await provider.archive(old.id, true);
    assert.equal(await provider.stop(old.id), undefined);
    assert.equal(h.jobs.list()[0].state, "exited");
    await provider.stop(old.id);
    assert.deepEqual(
      (await provider.list()).map((r) => [r.state, r.resumable]),
      [["stopped", true]],
    );
    assert.equal((await provider.history(old.id))[1].text, "world");
    for (const input of [
      undefined,
      {},
      { acknowledgeConcurrentWriters: false },
      { acknowledgeConcurrentWriters: 1 },
    ])
      await assert.rejects(provider.resume(old.id, input), /acknowledge/i);
    const resumed = await provider.resume(old.id, ACK);
    assert.notEqual(resumed.id, old.id);
    assert.equal(resumed.cwd, old.cwd);
    assert.equal(resumed.archived, true);
    assert.equal(resumed.state, "running");
    assert.equal(resumed.resumable, false);
    assert.deepEqual(await provider.list(), [resumed]);
    await Promise.all(
      [
        provider.stop(old.id),
        provider.archive(old.id, false),
        provider.resume(old.id, ACK),
        provider.send(old.id, "stale"),
        provider.abort(old.id),
        provider.history(old.id),
      ].map((request) => assert.rejects(request, /replaced/)),
    );
    assert.deepEqual(h.commands, []);
    assert.deepEqual(
      calls
        .filter((c) =>
          [
            "process.stop",
            "session.resume",
            "session.abort",
            "process.spawn",
          ].includes(c.skill),
        )
        .map(({ skill, input }) => [skill, input]),
      [
        ["process.stop", { job_id: h.record.id }],
        [
          "session.resume",
          {
            session_id: SESSION_ID,
            acknowledge_concurrent_writers: true,
            interactive: true,
          },
        ],
      ],
    );
    assert.ok(calls.every((c) => c.redirect === "error"));
    await provider.send(resumed.id, "next");
    assert.equal(
      calls.at(-1).job,
      h.jobs.list().find((j) => j.state === "running").id,
    );
    await h.restart();
    useNodes(h.node);
    assert.deepEqual(
      (await provider.list()).map((r) => [r.id, r.archived, r.state]),
      [[resumed.id, true, "stopped"]],
    );
  });
});

test("lifecycle persists an empty start before a first list but never resumes an unwritten transcript", async (t) => {
  const calls = observeCalls(t);
  await withHarness({}, async (h) => {
    await lifecycle(h);
    workspaceFixture(h);
    const started = await provider.startSession(h.node.id, h.cwd);
    assert.deepEqual(started, { ...started, ...RUNNING });
    await h.restart();
    useNodes(h.node);
    const stopped = (await provider.list()).find((r) => r.id === started.id);
    assert.equal(stopped.state, "stopped");
    assert.equal(stopped.resumable, false);
    assert.deepEqual(await provider.history(stopped.id), []);
    await assert.rejects(
      provider.resume(stopped.id, ACK),
      /transcript|resumable/i,
    );
    // A header alone makes session.list but is not a saved first turn.
    await writeSession(
      h.sessionsRoot,
      h.cwd,
      h.state.sessionId,
      JSON.stringify({
        type: "session",
        version: 3,
        id: h.state.sessionId,
        timestamp: "2026-01-01T00:00:00.000Z",
        cwd: h.cwd,
      }) + "\n",
    );
    assert.equal(
      (await provider.list()).find((r) => r.id === started.id).resumable,
      false,
      "a header without a saved first turn cannot be resumed",
    );
    await assert.rejects(
      provider.resume(stopped.id, ACK),
      /transcript|resumable/i,
    );
    assert.ok(!calls.some((c) => c.skill === "session.resume"));
  });
});

test("lifecycle refuses ambiguous jobs, stale ids and duplicate saved files without mutating either job", async (t) => {
  const calls = observeCalls(t);
  await withHarness({}, async (h) => {
    await lifecycle(h);
    const [old] = await provider.list();
    const other = await h.jobs.startReady({
      peerId: CONTROL_ID,
      originKind: "control",
      project: h.project,
      cwd: h.cwd,
      name: "replacement",
    });
    h.jobs.acknowledge(other.id);
    assert.deepEqual(await provider.list(), []);
    await assert.rejects(provider.stop(old.id));
    await assert.rejects(provider.resume(old.id, ACK));
    await h.jobs.stop(h.record.id);
    await assert.rejects(provider.stop(old.id));
    const [current] = await provider.list();
    assert.notEqual(current.id, old.id);
    await h.jobs.stop(other.id);
    await writeSession(
      h.sessionsRoot,
      h.cwd,
      "duplicate",
      richSessionEntries(h.cwd),
    );
    assert.equal((await provider.list())[0].resumable, false);
    await assert.rejects(provider.history(current.id));
    await assert.rejects(provider.resume(current.id, ACK));
    assert.ok(
      !calls.some((c) =>
        ["process.stop", "session.resume", "session.abort"].includes(c.skill),
      ),
    );
  });
});

test("lifecycle requires fresh confirmation even after a successful stop acknowledgement", async (t) => {
  const calls = observeCalls(t);
  await withHarness({}, async (h) => {
    await lifecycle(h);
    const [old] = await provider.list();
    const list = h.jobs.list.bind(h.jobs);
    h.jobs.list = () => list().map((job) => ({ ...job, state: "running" }));
    calls.length = 0;
    await assert.rejects(provider.stop(old.id), /unknown.*do not retry/);
    assert.equal(list()[0].state, "exited");
    assert.deepEqual(
      calls.map((c) => c.skill),
      ["process.list", "process.stop", "process.list"],
    );
  });
});

test("lifecycle serializes concurrent observations and archives in the same scope", async () => {
  await withHarness({}, async (h) => {
    await lifecycle(h);
    const [first] = await provider.list();
    workspaceFixture(h);
    const second = await provider.startSession(h.node.id, h.cwd);
    await Promise.all([
      provider.archive(first.id, true),
      provider.list(),
      provider.archive(second.id, true),
    ]);
    assert.deepEqual(
      (await provider.list()).map((r) => [r.id, r.archived]),
      [
        [first.id, true],
        [second.id, true],
      ],
    );
  });
});

test("lifecycle never retries a lost stop or resume acknowledgement", async (t) => {
  for (const skill of ["process.stop", "session.resume"]) {
    const calls = observeCalls(t, skill);
    await withHarness({}, async (h) => {
      await lifecycle(h);
      const [old] = await provider.list();
      if (skill === "session.resume") await h.jobs.stop(h.record.id);
      await assert.rejects(
        skill === "process.stop"
          ? provider.stop(old.id)
          : provider.resume(old.id, ACK),
        /unknown.*do not retry/,
      );
      assert.equal(calls.filter((c) => c.skill === skill).length, 1);
      const [actual] = await provider.list();
      assert.equal(
        actual.state,
        skill === "process.stop" ? "stopped" : "running",
      );
      assert.equal(actual.id === old.id, skill === "process.stop");
      assert.deepEqual(h.commands, []);
    });
    t.mock.restoreAll();
  }
});

test("lifecycle resume preserves capacity and gate refusals, and checks fresh job cwd and session", async (t) => {
  const calls = observeCalls(t);
  for (const options of [
    { maxJobs: 1 },
    { closed: true },
    { cwd: "/wrong" },
    { sessionId: OTHER_SESSION_ID },
  ]) {
    await withHarness(options, async (h) => {
      await lifecycle(h);
      const [old] = await provider.list();
      await h.jobs.stop(h.record.id);
      if (options.maxJobs) {
        workspaceFixture(h);
        await provider.startSession(h.node.id, h.cwd);
        h.state.sessionId = SESSION_ID;
      }
      const list = h.jobs.list.bind(h.jobs);
      if (options.cwd || options.sessionId)
        h.jobs.list = () =>
          list().map((j) => (j.id === h.record.id ? j : { ...j, ...options }));
      calls.length = 0;
      await assert.rejects(
        provider.resume(old.id, ACK),
        options.closed
          ? { code: -32102 }
          : options.maxJobs
            ? { code: "SESSION_LIMIT" }
            : /unknown.*do not retry/,
      );
      assert.equal(calls.filter((c) => c.skill === "session.resume").length, 1);
      assert.deepEqual(h.commands, []);
    });
  }
});

test("lifecycle requires an explicit existing private directory and will not overwrite a corrupt ledger", async () => {
  await withHarness({}, async (h) => {
    useNodes(h.node);
    const [old] = await provider.list();
    await assert.rejects(provider.stop(old.id), /LIFECYCLE_DIR/);
    const dir = join(h.root, "ledger");
    process.env.POCKET_MESH_LIFECYCLE_DIR = dir;
    await assert.rejects(provider.list());
    await mkdir(dir);
    await chmod(dir, 0o755);
    await assert.rejects(provider.list());
    await chmod(dir, 0o700);
    const link = join(h.root, "link");
    await symlink(dir, link);
    process.env.POCKET_MESH_LIFECYCLE_DIR = link;
    await assert.rejects(provider.list());
    process.env.POCKET_MESH_LIFECYCLE_DIR = dir;
    await provider.list();
    const [name] = await readdir(dir);
    const path = join(dir, name);
    await writeFile(path, "PRIVATE_INVALID");
    await assert.rejects(
      provider.stop(old.id),
      (e) => !e.message.includes("PRIVATE_INVALID"),
    );
    assert.equal(await readFile(path, "utf8"), "PRIVATE_INVALID");
    assert.equal(h.jobs.list()[0].state, "running");
  });
});

test("multi-node opt-in rejects invalid pins rather than falling back to the legacy job", async (t) => {
  const calls = observeCalls(t);
  await withHarness({}, async (h) => {
    assert.equal(
      typeof provider.workspaces,
      "function",
      "multi-node workspace API",
    );
    await assert.rejects(provider.workspaces(), /POCKET_MESH_NODES/);
    await assert.rejects(
      provider.startSession(h.node.id, h.cwd),
      /POCKET_MESH_NODES/,
    );
    for (const nodes of [
      [],
      [h.node, h.node],
      [{ ...h.node, host: "localhost" }],
      [{ ...h.node, host: "10.0.0.1" }],
      [{ ...h.node, port: 0 }],
      [{ ...h.node, controlId: undefined }],
      [{ ...h.node, credentialsPath: "relative" }],
      [{ ...h.node, credentialsPath: join(userInfo().homedir, "credentials") }],
    ]) {
      useNodes(...nodes);
      await assert.rejects(provider.list());
    }
    process.env.POCKET_MESH_NODES = "{";
    await assert.rejects(provider.list(), /POCKET_MESH_NODES/);
    useNodes(h.node);
    await assert.rejects(provider.directories("unknown"), /node/i);
    await assert.rejects(
      provider.directories(h.node.id, "relative"),
      /absolute/i,
    );
    await assert.rejects(
      provider.startSession(h.node.id, "relative"),
      /absolute/i,
    );
    await assert.rejects(
      provider.createDirectory(h.node.id, h.cwd, "../escape"),
      /name/i,
    );
    await assert.rejects(provider.abort(SESSION_ID), /conversation id/i);
    assert.deepEqual(calls, []);
    assert.deepEqual(await provider.workspaces(), {
      nodes: [{ id: AGENT_ID, name: h.node.name, online: true }],
    });
    assert.equal((await provider.list()).length, 1);
    await h.writeCredentials(Buffer.alloc(32, 2));
    assert.deepEqual(await provider.workspaces(), {
      nodes: [{ id: AGENT_ID, name: h.node.name, online: false }],
    });
    await assert.rejects(provider.list(), /no mesh node available/i);
    await writeFile(h.credentialsPath, "PRIVATE_MALFORMED_CREDENTIAL");
    await assert.rejects(provider.list(), /no mesh node available/i);
    await assert.rejects(provider.directories(AGENT_ID), {
      message: "unable to load isolated control credentials",
    });
  });
});

test("same Pi UUID on two signed nodes has stable distinct opaque ids and independent chat, stream and owner decisions", async (t) => {
  const calls = observeCalls(t);
  await withHarness({ interactive: true }, async (a) => {
    await withHarness(SECOND_NODE, async (b) => {
      useNodes(a.node, b.node);
      const rows = await provider.list();
      assert.equal(rows.length, 2, "both signed nodes must contribute jobs");
      const [first, second] = rows;
      assert.notEqual(first.id, second.id);
      assert.equal(first.cwd, a.cwd);
      assert.equal(second.cwd, b.cwd);
      assert.match(second.title, /Second node/);
      for (const raw of [SESSION_ID, b.record.id, b.node.id, b.node.controlId])
        assert.ok(!second.id.includes(raw));
      useNodes(b.node, a.node);
      assert.deepEqual(
        (await provider.list()).find((r) => r.cwd === b.cwd),
        second,
      );
      await writeSession(
        b.sessionsRoot,
        b.cwd,
        SESSION_ID,
        boundSessionEntries(b.cwd),
      );
      assert.equal((await provider.history(second.id)).at(-1).text, "msg-250");
      assert.equal((await provider.history(first.id))[0].text, "hello history");
      b.report().dialog({ id: 1, method: "confirm", title: "Only on B" });
      const [{ handle }] = (await provider.decisions(second.id)).decisions;
      await assert.rejects(
        provider.answer(first.id, handle, { kind: "cancel" }),
        /pending owner/,
      );
      await provider.answer(second.id, handle, {
        kind: "confirm",
        value: false,
      });
      assert.deepEqual(b.answers, [{ id: 1, response: { confirmed: false } }]);
      assert.deepEqual(a.answers, []);
      await provider.send(second.id, "only B");
      b.report().event(userStart("only B", ANCHOR_TS + 500_000));
      b.report().event({
        type: "message_update",
        assistantMessageEvent: { type: "text_delta", delta: "B" },
      });
      b.report().event({ type: "agent_end", willRetry: false });
      b.report().event({ type: "agent_settled", aborted: false });
      const stream = provider.stream(second.id);
      assert.deepEqual(await withDeadline(stream.next()), {
        value: { type: "delta", text: "B" },
        done: false,
      });
      assert.deepEqual(await withDeadline(stream.next()), {
        value: { type: "end" },
        done: false,
      });
      await stream.return();
      await provider.abort(second.id);
      assert.deepEqual(b.commands, [
        { type: "prompt", message: "only B", streamingBehavior: "steer" },
        { type: "abort" },
      ]);
      assert.ok(
        calls.every((c) => c.redirect === "error"),
        "including live stream requests",
      );
      await b.server.stop();
      assert.deepEqual(await provider.list(), [first]);
      assert.deepEqual((await provider.workspaces()).nodes, [
        { id: b.node.id, name: b.node.name, online: false },
        { id: a.node.id, name: a.node.name, online: true },
      ]);
      calls.length = 0;
      await assert.rejects(provider.send(second.id, "no fallback"));
      assert.deepEqual(
        calls.map((c) => c.skill),
        ["process.list"],
      );
      await provider.send(first.id, "still online");
      assert.deepEqual(
        a.commands.map((c) => c.message),
        ["still online"],
      );

      // A replacement port forward is not a new job or a new conversation.
      const { port } = await b.server.start();
      const recovered = { ...b.node, port, name: "Restored" };
      useNodes(a.node, recovered);
      assert.deepEqual((await provider.workspaces()).nodes[1], {
        id: b.node.id,
        name: "Restored",
        online: true,
      });
      assert.deepEqual(
        (await provider.list()).map((r) => r.id),
        [first.id, second.id],
      );
      await provider.send(second.id, "reconnected");
      assert.deepEqual(
        b.commands.filter((c) => c.type === "prompt").map((c) => c.message),
        ["only B", "reconnected"],
      );
      useNodes(a.node);
      await assert.rejects(provider.abort(second.id), /conversation id/i);
      assert.equal(a.commands.length, 1);
    });
  });
});

test("a stalled forward is bounded for both listings and never blocks another signed conversation", async () => {
  await withHarness({}, async (a) => {
    await withHarness(SECOND_NODE, async (b) => {
      useNodes(b.node, a.node);
      const [second, first] = await provider.list();
      const pending = Promise.withResolvers();
      const probes = [];
      const stalled = createServer(async (req) => {
        let body = "";
        for await (const chunk of req) body += chunk;
        probes.push(JSON.parse(body).params.message.parts[0].data);
        pending.resolve();
        // A dead tunnel can still accept local connections without replying.
      });
      await new Promise((resolve) => stalled.listen(0, "127.0.0.1", resolve));
      try {
        useNodes({ ...b.node, port: stalled.address().port }, a.node);
        let listed = false;
        const listings = Promise.all([
          provider.list(),
          provider.workspaces(),
        ]).then((result) => {
          listed = true;
          return result;
        });
        await withDeadline(
          pending.promise,
          2_000,
          "listing must probe the configured forward",
        );
        await provider.send(first.id, "still responsive");
        assert.equal(
          listed,
          false,
          "healthy send must not wait for stalled listings",
        );
        assert.deepEqual(
          a.commands.map((c) => c.message),
          ["still responsive"],
        );
        assert.deepEqual(
          await withDeadline(
            listings,
            2_000,
            "a stalled forward held healthy listings past the budget",
          ),
          [
            [first],
            {
              nodes: [
                { id: b.node.id, name: b.node.name, online: false },
                { id: a.node.id, name: a.node.name, online: true },
              ],
            },
          ],
        );
        assert.deepEqual(
          probes,
          Array(2).fill({ skill: "process.list", input: {} }),
        );
        // A forward aimed at a different signed agent cannot inherit B's authority.
        useNodes({ ...b.node, port: a.port }, a.node);
        await assert.rejects(provider.send(second.id, "wrong forward"));
        assert.equal(a.commands.length, 1);
        assert.deepEqual(b.commands, []);
      } finally {
        stalled.closeAllConnections();
        await new Promise((resolve) => stalled.close(resolve));
      }
    });
  });
});

test("list limits fan-out to four parallel signed probes and still reaches later nodes", async (t) => {
  await withHarness({}, async (h) => {
    useNodes(h.node);
    const [expected] = await provider.list();
    const fetch = globalThis.fetch;
    let inFlight = 0;
    let peak = 0;
    let requests = 0;
    t.mock.method(globalThis, "fetch", async (url, init) => {
      requests++;
      peak = Math.max(peak, ++inFlight);
      try {
        const response = await fetch(url, init);
        // Simulate overlapping slow forwards, without bypassing signature checks.
        await new Promise((resolve) => setTimeout(resolve, 100));
        return response;
      } finally {
        inFlight--;
      }
    });
    useNodes(
      ...Array.from({ length: 5 }, (_, i) => ({ ...h.node, id: `other-${i}` })),
      h.node,
    );
    const listing = provider.list();
    assert.deepEqual(
      await withDeadline(listing, 4_000, "probe workers did not drain"),
      [expected],
    );
    assert.equal(requests, 6);
    assert.equal(peak, 4, "bounded parallel probes per listing");
  });
});

test("an ambiguous or replaced running job never inherits an opaque conversation", async () => {
  await withHarness({}, async (h) => {
    useNodes(h.node);
    const [old] = await provider.list();
    assert.notEqual(
      old.id,
      SESSION_ID,
      "multi-node id must bind the job, not just Pi's session",
    );
    const other = await h.jobs.startReady({
      peerId: CONTROL_ID,
      originKind: "control",
      project: h.project,
      cwd: h.cwd,
      name: "other",
    });
    h.jobs.acknowledge(other.id);
    assert.deepEqual(await provider.list(), []);
    await assert.rejects(provider.send(old.id, "ambiguous"), /ambiguous/i);
    await h.jobs.stop(h.record.id);
    const [replacement] = await provider.list();
    assert.notEqual(replacement.id, old.id);
    await assert.rejects(provider.history(old.id));
    await assert.rejects(provider.queue(old.id), /pinned job is not running/);
    await assert.rejects(
      provider.enqueue(old.id, "steer", "x"),
      /pinned job is not running/,
    );
    await assert.rejects(provider.abort(old.id));
    assert.deepEqual(h.commands, []);
    await provider.abort(replacement.id);
    assert.deepEqual(h.commands, [{ type: "abort" }]);
  });
});

// The next fixture Pi reports a fresh UUID before writing a transcript.
// The real loopback agent handles all workspace and spawn requests.
function workspaceFixture(h) {
  h.state.sessionId = "99999999-9999-4999-8999-999999999999";
  return {
    root: { name: "project", path: h.cwd },
    directory: { name: "created", path: join(h.cwd, "created") },
  };
}

test("signed browse, create only, interactive start without a prompt, empty first history and explicit first turn", async (t) => {
  const calls = observeCalls(t);
  await withHarness({}, async (a) => {
    await withHarness(SECOND_NODE, async (h) => {
      const { root, directory } = workspaceFixture(h);
      useNodes(a.node, h.node);
      const node = h.node.id;
      assert.equal(
        typeof provider.directories,
        "function",
        "workspace browsing API",
      );
      assert.deepEqual(await provider.directories(node), {
        directories: [root],
      });
      assert.deepEqual(await provider.directories(node, root.path), {
        directories: [],
      });
      assert.deepEqual(
        await provider.createDirectory(node, root.path, directory.name),
        { directory },
      );
      assert.deepEqual(await provider.directories(node, root.path), {
        directories: [directory],
      });
      assert.equal(h.spawnCount(), 1, "creation must not spawn");
      const session = await provider.startSession(node, directory.path);
      assert.equal(session.cwd, directory.path);
      assert.deepEqual(
        calls.map(({ skill, input }) => [skill, input]),
        [
          ["workspace.list", {}],
          ["workspace.list", { path: root.path }],
          ["workspace.create", { parent: root.path, name: directory.name }],
          ["workspace.list", { path: root.path }],
          [
            "process.spawn",
            { project: directory.path, cwd: directory.path, interactive: true },
          ],
          ["process.list", {}],
        ],
      );
      assert.equal(h.spawnCount(), 2);
      assert.deepEqual(
        (await provider.list()).find((row) => row.id === session.id),
        session,
      );
      assert.deepEqual(await provider.history(session.id), []);
      assert.deepEqual(h.commands, [], "no prompt on start");
      h.report().dialog({ id: 7, method: "input", title: "New job" });
      assert.equal(
        (await provider.decisions(session.id)).decisions[0].title,
        "New job",
      );
      await provider.send(session.id, "first");
      assert.deepEqual(h.commands, [
        { type: "prompt", message: "first", streamingBehavior: "steer" },
      ]);
      assert.equal(
        calls.find((c) => c.skill === "session.steer").job,
        h.jobs.list().find((job) => job.sessionId === h.state.sessionId).id,
      );
      assert.deepEqual(a.commands, []);
      assert.equal(a.spawnCount(), 1);
    });
  });
});

test("signed workspace and start refusals preserve the closed gate without retry or fallback", async (t) => {
  const calls = observeCalls(t);
  await withHarness({ closed: true }, async (h) => {
    useNodes(h.node);
    const node = h.node.id;
    await assert.rejects(provider.directories(node), { code: -32102 });
    await assert.rejects(provider.createDirectory(node, h.cwd, "refused"), {
      code: -32102,
    });
    await assert.rejects(provider.startSession(node, h.cwd), { code: -32102 });
    assert.deepEqual(
      calls.map((c) => c.skill),
      ["workspace.list", "workspace.create", "process.spawn"],
    );
    assert.equal(h.spawnCount(), 1);
    assert.deepEqual(h.commands, []);
  });
});

test("a full node refuses the start before spawning and reports capacity", async () => {
  await withHarness({ maxJobs: 1 }, async (h) => {
    useNodes(h.node);
    await assert.rejects(provider.startSession(h.node.id, h.cwd), {
      code: "SESSION_LIMIT",
    });
    assert.equal(h.spawnCount(), 1);
  });
});

test("a mismatched cwd or Pi session on fresh process.list cannot confirm a spawn", async (t) => {
  const calls = observeCalls(t);
  for (const mismatch of [{ cwd: "/wrong" }, { sessionId: OTHER_SESSION_ID }]) {
    await withHarness({}, async (h) => {
      const { root, directory } = workspaceFixture(h);
      useNodes(h.node);
      await provider.createDirectory(h.node.id, root.path, directory.name);
      const list = h.jobs.list.bind(h.jobs);
      h.jobs.list = () =>
        list().map((job) =>
          job.id === h.record.id ? job : { ...job, ...mismatch },
        );
      calls.length = 0;
      await assert.rejects(
        provider.startSession(h.node.id, directory.path),
        /outcome unknown.*do not retry/,
        `unconfirmed ${Object.keys(mismatch)[0]} must not return a session`,
      );
      assert.deepEqual(
        calls.map((c) => c.skill),
        ["process.spawn", "process.list"],
      );
      assert.equal(h.spawnCount(), 2);
      assert.deepEqual(h.commands, []);
    });
  }
});

test("lost create or spawn acknowledgement is an unknown outcome and never repeats the write", async (t) => {
  for (const skill of ["workspace.create", "process.spawn"]) {
    const calls = observeCalls(t, skill);
    await withHarness({}, async (h) => {
      const { root, directory } = workspaceFixture(h);
      useNodes(h.node);
      assert.equal(
        typeof provider.createDirectory,
        "function",
        "workspace creation API",
      );
      const create = provider.createDirectory(
        h.node.id,
        root.path,
        directory.name,
      );
      if (skill === "workspace.create")
        await assert.rejects(create, /unknown.*do not retry/i);
      else {
        await create;
        await assert.rejects(
          provider.startSession(h.node.id, directory.path),
          /unknown.*do not retry/i,
        );
      }
      assert.equal(calls.filter((c) => c.skill === skill).length, 1);
      assert.equal(h.spawnCount(), skill === "workspace.create" ? 1 : 2);
      assert.deepEqual(await provider.directories(h.node.id, root.path), {
        directories: [directory],
      });
    });
    t.mock.restoreAll();
  }
});

test("pinned loopback config and isolated test HOME are enforced; credential auth is real", async () => {
  await withHarness({}, async (harness) => {
    assert.equal((await provider.list()).length, 1);

    // Non-loopback and hostnames are refused before any call.
    for (const host of ["192.168.1.5", "localhost", "example.com"]) {
      harness.setEnv({ POCKET_MESH_HOST: host });
      await assert.rejects(() => provider.list(), /literal loopback/i);
    }
    harness.setEnv({ POCKET_MESH_PORT: "0" });
    await assert.rejects(() => provider.list(), /port/i);
    harness.setEnv();

    // Production HOME is never used as a fallback.
    process.env.HOME = userInfo().homedir;
    delete process.env.POCKET_MESH_HOME;
    await assert.rejects(
      () => provider.list(),
      /isolated test HOME|production HOME/i,
    );
    harness.setEnv();

    // Wrong key in the isolated HOME file must fail real signed auth.
    await harness.writeCredentials(Buffer.alloc(32, 9));
    await assert.rejects(() => provider.list());
    await harness.writeCredentials(CONTROL_KEY);
    assert.equal((await provider.list()).length, 1);

    // Missing credentials file is refused.
    await rm(harness.credentialsPath, { force: true });
    await assert.rejects(() => provider.list(), /credentials|no paired/i);
  });
});
