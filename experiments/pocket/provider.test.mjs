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
        close: async () => report.exited({ code: 0, signal: null }),
      };
    },
    unacknowledgedTtlMs: 10_000,
    logger,
  });
  const presence = new SessionPresence();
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
    ],
    jobs,
    skillRegistry,
    presence,
    sessionsRoot,
    runsTmp: root,
    spawnPolicy: parseSpawnPolicy(CONTROL_ID, ""),
  });
  const address = await server.start();
  const record = await jobs.startReady({
    peerId: CONTROL_ID,
    originKind: "control",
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
