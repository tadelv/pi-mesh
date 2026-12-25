// SPDX-License-Identifier: GPL-3.0-or-later
// Node built-in test runner; no dependencies installed.
// Run: node --test experiments/pocket/provider.test.mjs

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  createAgentServer,
  createSkillRegistry,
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
  const root = await mkdtemp(join(tmpdir(), "mesh-pocket-"));
  const homeDir = join(root, "home");
  const credentialsPath = join(homeDir, ".pi-mesh", "control-credentials.json");
  const project = options.project ?? "/fixture/project";
  const cwd = join(root, "project");
  const sessionsRoot = join(root, "sessions");
  await mkdir(cwd, { recursive: true });
  await mkdir(join(homeDir, ".pi-mesh"), { recursive: true, mode: 0o700 });
  await mkdir(sessionsRoot, { recursive: true });
  const writeCredentials = async (key = CONTROL_KEY) => {
    await writeFile(
      credentialsPath,
      JSON.stringify({
        credentials: [
          {
            controlId: CONTROL_ID,
            credential: key.toString("base64"),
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
  const state = { failNextCommand: false };
  const jobs = new JobManager({
    spawnJob: (spec, report) => {
      spawnCount += 1;
      reports.push(report);
      let markReady = () => undefined;
      const ready = new Promise((resolve) => {
        markReady = resolve;
      });
      queueMicrotask(() => {
        report.session(SESSION_ID);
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
          return { success: true, accepted: true };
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
  });
  const presence = new SessionPresence();
  if (options.otherOwner) presence.register(SESSION_ID, "fixture");
  const skillRegistry = createSkillRegistry({
    jobs,
    presence,
    workspaceRoot: root,
    runsTmp: root,
    sessionsRoot,
  });
  const server = createAgentServer({
    host: "127.0.0.1",
    port: 0,
    swarmKey: SWARM_KEY,
    identity: { peerId: AGENT_ID, name: "adapter-agent" },
    controlCredentials: [
      {
        controlId: CONTROL_ID,
        credential: CONTROL_KEY.toString("base64"),
        pairedAt: new Date().toISOString(),
      },
      {
        controlId: "other-owner",
        credential: Buffer.alloc(32, 8).toString("base64"),
        pairedAt: new Date().toISOString(),
      },
    ],
    jobs,
    skillRegistry,
    presence,
    sessionsRoot,
    runsTmp: root,
    spawnPolicy: parseSpawnPolicy(options.closed ? "" : CONTROL_ID, ""),
  });
  const address = await server.start();
  const record = await jobs.startReady({
    peerId: options.otherOwner ? "other-owner" : CONTROL_ID,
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
      POCKET_MESH_PEER_ID: AGENT_ID,
      POCKET_MESH_JOB_ID: record.id,
      POCKET_MESH_SESSION_ID: SESSION_ID,
      POCKET_MESH_HOME: homeDir,
    };
    for (const key of [
      "POCKET_MESH_HOST",
      "POCKET_MESH_PORT",
      "POCKET_MESH_PEER_ID",
      "POCKET_MESH_JOB_ID",
      "POCKET_MESH_SESSION_ID",
      "POCKET_MESH_HOME",
      "POCKET_MESH_CONTROL_ID",
      "POCKET_MESH_CONTROL_CREDENTIALS",
    ]) {
      delete process.env[key];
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
    port: address.port,
    record,
    commands,
    answers,
    reports,
    report,
    state,
    spawnCount: () => spawnCount,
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
    calls.push({ skill, job: input.job_id, redirect: init.redirect });
    const response = await fetch(url, init);
    if (loseAck && skill === "session.decision.respond") {
      await response.arrayBuffer();
      throw new Error("lost ACK: PRIVATE_TEXT");
    }
    return response;
  });
  return calls;
}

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

async function withDeadline(promise, ms = 2_000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("provider.stream hung waiting for an event")),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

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
        () => provider.send(OTHER_SESSION_ID, "x"),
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
