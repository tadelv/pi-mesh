// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Mesh tool tests (M8-2). Most tests inject the client as a stub object and
 * never touch the network; the remote-verification tests drive the shipped
 * dependency against a minimal loopback peer. Every clause below names the
 * mesh behaviour it protects, and each has a positive control elsewhere in
 * this file proving the stub can succeed (a refusal-only stub would pass
 * trivially).
 */

import { createHmac, randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { sessionRead } from "@pi-mesh/agent";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  defaultMeshDeps,
  executeMeshAction,
  type MeshActionParams,
  type MeshCredentials,
  type MeshDeps,
} from "../mesh.js";

const CREDS: MeshCredentials = {
  identity: { peerId: "local-peer-id", name: "local" },
  swarmKey: new Uint8Array(32).fill(7),
};

const REMOTE_B = {
  id: "peer-b-id",
  name: "b",
  host: "192.168.1.20",
  port: 7330,
};
const REMOTE_C = {
  id: "peer-c-id",
  name: "c",
  host: "192.168.1.21",
  port: 7330,
};

interface SentCall {
  peerId: string;
  peerHost: string;
  peerPort: number;
  skill: string;
  input: unknown;
}

function refusalError(code: number, message: string): Error {
  return Object.assign(new Error(message), { code });
}

function handoffTask(handles: {
  taskId: string;
  sessionId: string;
  jobId: string;
}) {
  return {
    id: handles.taskId,
    status: {
      state: "TASK_STATE_WORKING",
      message: {
        messageId: "m-1",
        role: "ROLE_AGENT",
        parts: [
          {
            data: {
              result: {
                task_id: handles.taskId,
                session_id: handles.sessionId,
                job_id: handles.jobId,
              },
            },
          },
        ],
      },
    },
  };
}

function jobSummary(overrides: Record<string, unknown> = {}) {
  return {
    job_id: "job-1",
    session_id: "sess-1",
    pid: 4242,
    project: "/tmp/proj",
    cwd: "/tmp/proj",
    state: "running",
    started_at: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

/**
 * A stub transport: `peers` answers the fleet, every other skill delegates
 * to `onSkill` (which may throw a coded refusal like a real peer). All
 * sends are recorded so a test can assert nothing was constructed.
 */
function makeDeps(
  options: {
    credentials?: MeshCredentials | "unavailable";
    peers?: (typeof REMOTE_B)[];
    onSkill?: (call: SentCall) => unknown;
    onVerify?: (peerId: string) => void;
    outboundEnabled?: () => boolean;
  } = {},
): {
  deps: MeshDeps;
  sent: SentCall[];
  verified: string[];
  loadCredentials: ReturnType<typeof vi.fn>;
} {
  const sent: SentCall[] = [];
  const verified: string[] = [];
  const peers = options.peers ?? [REMOTE_B, REMOTE_C];
  const loadCredentials = vi.fn(async () => {
    if (options.credentials === "unavailable")
      throw new Error("no swarm key at ~/.pi-mesh/swarm.key");
    return options.credentials ?? CREDS;
  });
  const deps: MeshDeps = {
    loadCredentials,
    localPort: () => 7330,
    ...(options.outboundEnabled === undefined
      ? {}
      : { outboundEnabled: options.outboundEnabled }),
    verifyPeer: vi.fn(async (peer) => {
      verified.push(peer.id);
      options.onVerify?.(peer.id);
      return undefined;
    }),
    sendSkill: vi.fn(async (peer, skill, input) => {
      sent.push({
        peerId: peer.id,
        peerHost: peer.host,
        peerPort: peer.port,
        skill,
        input,
      });
      if (skill === "mesh.peers") return { peers };
      if (options.onSkill === undefined)
        throw new Error(`unexpected skill call: ${skill}`);
      return options.onSkill({
        peerId: peer.id,
        peerHost: peer.host,
        peerPort: peer.port,
        skill,
        input,
      });
    }),
  };
  return { deps, sent, verified, loadCredentials };
}

describe("mesh handoff validation", () => {
  it("handoff without a target peer refuses and names the reason; nothing is sent", async () => {
    const { deps, sent } = makeDeps();
    const result = await executeMeshAction(
      { action: "handoff", task: "do x", project: "/tmp/proj" },
      deps,
    );
    expect(result.details.ok).toBe(false);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/peer/);
    expect(sent).toHaveLength(0);
  });

  it("handoff without a task refuses before any request", async () => {
    const { deps, sent } = makeDeps();
    const result = await executeMeshAction(
      { action: "handoff", peer: REMOTE_B.id, project: "/tmp/proj" },
      deps,
    );
    expect(result.details.ok).toBe(false);
    expect(result.content[0]!.text).toMatch(/task/);
    expect(sent).toHaveLength(0);
  });

  it("steer without a message refuses before any request", async () => {
    const { deps, sent } = makeDeps();
    const result = await executeMeshAction(
      { action: "steer", peer: REMOTE_B.id, job: "job-1" },
      deps,
    );
    expect(result.details.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it.each([
    {
      name: "spawn without a peer",
      params: { action: "spawn", project: "/tmp/proj", task: "do x" },
      pattern: /peer/,
    },
    {
      name: "spawn without a project",
      params: { action: "spawn", peer: REMOTE_B.id, task: "do x" },
      pattern: /project/,
    },
    {
      name: "spawn without a task prompt",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
      },
      pattern: /task/,
    },
    {
      name: "spawn with provider but no model_id",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        provider: "provider-a",
      },
      pattern: /provider and model_id/,
    },
    {
      name: "spawn with model_id but no provider",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        model_id: "model-a",
      },
      pattern: /provider and model_id/,
    },
    {
      name: "spawn with a blank provider",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        provider: "   ",
        model_id: "model-a",
      },
      pattern: /provider and model_id/,
    },
    {
      name: "spawn with a provider padded by whitespace",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        provider: "provider-a ",
        model_id: "model-a",
      },
      pattern: /provider and model_id/,
    },
    {
      name: "spawn with a model_id padded by whitespace",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        provider: "provider-a",
        model_id: " model-a",
      },
      pattern: /provider and model_id/,
    },
    {
      name: "spawn with a project padded by whitespace",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj ",
        task: "do x",
      },
      pattern: /exact path/,
    },
    {
      name: "handoff with a provider",
      params: {
        action: "handoff",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        provider: "provider-a",
      },
      pattern: /does not accept provider or model_id/,
    },
    {
      name: "handoff with a model_id",
      params: {
        action: "handoff",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        model_id: "model-a",
      },
      pattern: /does not accept provider or model_id/,
    },
    {
      name: "models without a peer",
      params: { action: "models" },
      pattern: /peer/,
    },
    {
      name: "jobs without a peer",
      params: { action: "jobs" },
      pattern: /peer/,
    },
    {
      name: "status without a peer",
      params: { action: "status", job: "job-1" },
      pattern: /peer/,
    },
    {
      name: "status without a job",
      params: { action: "status", peer: REMOTE_B.id },
      pattern: /job/,
    },
    {
      name: "abort without a peer",
      params: { action: "abort", job: "job-1" },
      pattern: /peer/,
    },
    {
      name: "abort without a job",
      params: { action: "abort", peer: REMOTE_B.id },
      pattern: /job/,
    },
  ])("$name refuses before any request", async ({ params, pattern }) => {
    const { deps, sent } = makeDeps();
    const result = await executeMeshAction(params as MeshActionParams, deps);
    expect(result.details.ok).toBe(false);
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(pattern);
    expect(sent).toHaveLength(0);
  });
});

describe("cross-host-only tool profile", () => {
  it.each(["spawn", "handoff"])(
    "%s rejects a configured local ID, missing peer or loopback record before dispatch",
    async (action) => {
      const { deps, sent } = makeDeps({
        peers: [{ ...REMOTE_B, host: "127.0.0.1" }],
      });
      deps.remotePeers = new Set([
        CREDS.identity.peerId,
        REMOTE_B.id,
        REMOTE_C.id,
      ]);
      const start = (peer: string) =>
        executeMeshAction({ action, peer, task: "read", project: "p" }, deps);
      expect((await start(CREDS.identity.peerId)).content[0].text).toContain(
        "remote agent ID",
      );
      expect((await start(REMOTE_C.id)).content[0].text).toContain(
        "unknown peer",
      );
      expect((await start(REMOTE_B.id)).content[0].text).toContain("loopback");
      expect(sent.map((c) => c.skill)).toEqual(["mesh.peers", "mesh.peers"]);
    },
  );
});

describe("mesh peer refusals are results, not exceptions", () => {
  it("a peer's -32102 refusal surfaces as a stated refusal carrying that code, not a throw and not a success", async () => {
    const { deps, sent } = makeDeps({
      onSkill: () => {
        throw refusalError(-32102, "execution is disabled on this machine");
      },
    });
    let result;
    try {
      result = await executeMeshAction(
        {
          action: "handoff",
          peer: REMOTE_B.id,
          task: "do x",
          project: "/tmp/proj",
        },
        deps,
      );
    } catch {
      expect.unreachable("a peer refusal must not throw");
    }
    expect(result.details.ok).toBe(false);
    expect(result.details).toMatchObject({ refused: true, code: -32102 });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("-32102");
    expect(result.content[0]!.text).toMatch(/disabled/);
    // The handoff was attempted (peers lookup, then the refused handoff) and
    // the refusal names the peer that issued it.
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "mesh.handoff",
    ]);
    expect(result.details.peer).toBe(REMOTE_B.id);
  });

  it("a -32102 steer refusal carries the code with the job handle", async () => {
    const { deps } = makeDeps({
      onSkill: () => {
        throw refusalError(-32102, "execution is disabled on this machine");
      },
    });
    const result = await executeMeshAction(
      {
        action: "steer",
        peer: REMOTE_B.id,
        job: "job-1",
        message: "keep going",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: false,
      refused: true,
      code: -32102,
      jobId: "job-1",
    });
    expect(result.content[0]!.text).toContain("-32102");
  });
});

describe("local outbound opt-out", () => {
  const cases: { name: string; params: MeshActionParams }[] = [
    { name: "peers", params: { action: "peers" } },
    {
      name: "handoff",
      params: {
        action: "handoff",
        peer: REMOTE_B.id,
        task: "do x",
        project: "/tmp/proj",
      },
    },
    {
      name: "follow",
      params: { action: "follow", peer: REMOTE_B.id, session: "session-1" },
    },
    {
      name: "steer",
      params: {
        action: "steer",
        peer: REMOTE_B.id,
        job: "job-1",
        message: "keep going",
      },
    },
    {
      name: "stop",
      params: { action: "stop", peer: REMOTE_B.id, job: "job-1" },
    },
    {
      name: "models",
      params: { action: "models", peer: REMOTE_B.id },
    },
    {
      name: "spawn",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        provider: "provider-a",
        model_id: "model-a",
      },
    },
    {
      name: "jobs",
      params: { action: "jobs", peer: REMOTE_B.id },
    },
    {
      name: "status",
      params: { action: "status", peer: REMOTE_B.id, job: "job-1" },
    },
    {
      name: "abort",
      params: { action: "abort", peer: REMOTE_B.id, job: "job-1" },
    },
  ];

  it.each(cases)(
    "refuses before loading credentials or sending when opted out ($name)",
    async ({ params }) => {
      const { deps, sent, loadCredentials } = makeDeps({
        outboundEnabled: () => false,
      });
      const result = await executeMeshAction(params, deps);
      expect(result.details).toMatchObject({ ok: false, optedOut: true });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(/disabled for this Pi session/);
      expect(result.content[0]!.text).toMatch(/nothing was sent/);
      // Neither credentials nor a request were constructed.
      expect(loadCredentials).not.toHaveBeenCalled();
      expect(sent).toHaveLength(0);
    },
  );

  it("a session that re-enables outbound mesh tools can use them again", async () => {
    let enabled = false;
    const { deps, sent, loadCredentials } = makeDeps({
      outboundEnabled: () => enabled,
    });
    const refused = await executeMeshAction({ action: "peers" }, deps);
    expect(refused.details).toMatchObject({ ok: false, optedOut: true });
    expect(sent).toHaveLength(0);
    expect(loadCredentials).not.toHaveBeenCalled();

    enabled = true;
    const allowed = await executeMeshAction({ action: "peers" }, deps);
    expect(allowed.details).toMatchObject({ action: "peers", ok: true });
    expect(allowed.content[0]!.text).toContain(REMOTE_B.id);
    expect(sent.map((call) => call.skill)).toEqual(["mesh.peers"]);
  });
});

describe("mesh without a credential", () => {
  const cases: { name: string; params: MeshActionParams }[] = [
    { name: "peers", params: { action: "peers" } },
    {
      name: "handoff",
      params: {
        action: "handoff",
        peer: REMOTE_B.id,
        task: "do x",
        project: "/tmp/proj",
      },
    },
    {
      name: "follow",
      params: { action: "follow", peer: REMOTE_B.id, session: "session-1" },
    },
    {
      name: "steer",
      params: {
        action: "steer",
        peer: REMOTE_B.id,
        job: "job-1",
        message: "keep going",
      },
    },
    {
      name: "stop",
      params: { action: "stop", peer: REMOTE_B.id, job: "job-1" },
    },
    {
      name: "models",
      params: { action: "models", peer: REMOTE_B.id },
    },
    {
      name: "spawn",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
    },
    {
      name: "jobs",
      params: { action: "jobs", peer: REMOTE_B.id },
    },
    {
      name: "status",
      params: { action: "status", peer: REMOTE_B.id, job: "job-1" },
    },
    {
      name: "abort",
      params: { action: "abort", peer: REMOTE_B.id, job: "job-1" },
    },
  ];

  it.each(cases)(
    "refuses every action before any request when no credential can be loaded ($name)",
    async ({ params }) => {
      const { deps, sent } = makeDeps({ credentials: "unavailable" });
      const result = await executeMeshAction(params, deps);
      expect(result.details).toMatchObject({ ok: false, unavailable: true });
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(/no pi-mesh agent credential/);
      expect(sent).toHaveLength(0);
    },
  );
});

describe("mesh positive controls", () => {
  it("peers lists the fleet the local agent reports", async () => {
    const { deps, sent } = makeDeps();
    const result = await executeMeshAction({ action: "peers" }, deps);
    expect(result.details).toMatchObject({ action: "peers", ok: true });
    expect(result.content[0]!.text).toContain(REMOTE_B.id);
    expect(result.content[0]!.text).toContain(REMOTE_C.id);
    expect(sent.map((call) => call.skill)).toEqual(["mesh.peers"]);
    expect(sent[0]!.peerId).toBe(CREDS.identity.peerId);
  });

  it("handoff returns the task, session and job ids", async () => {
    const { deps, sent } = makeDeps({
      onSkill: () =>
        handoffTask({ taskId: "task-9", sessionId: "sess-9", jobId: "job-9" }),
    });
    const result = await executeMeshAction(
      {
        action: "handoff",
        peer: REMOTE_B.id,
        task: "do x",
        project: "/tmp/proj",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: true,
      peer: REMOTE_B.id,
      taskId: "task-9",
      sessionId: "sess-9",
      jobId: "job-9",
    });
    expect(result.content[0]!.text).toContain("task-9");
    const handoff = sent.find((call) => call.skill === "mesh.handoff")!;
    expect(handoff.peerId).toBe(REMOTE_B.id);
    expect(handoff.input).toMatchObject({ task: "do x", project: "/tmp/proj" });
  });

  it("a handoff addressed at loopback says the work started on this machine, not remotely", async () => {
    const loopback = {
      id: "peer-loop",
      name: "loop",
      host: "127.0.0.1",
      port: 7330,
    };
    const { deps } = makeDeps({
      peers: [loopback],
      onSkill: () =>
        handoffTask({ taskId: "task-1", sessionId: "sess-1", jobId: "job-1" }),
    });
    const result = await executeMeshAction(
      {
        action: "handoff",
        peer: loopback.id,
        task: "do x",
        project: "/tmp/proj",
      },
      deps,
    );
    expect(result.details).toMatchObject({ ok: true, loopback: true });
    expect(result.content[0]!.text).toMatch(/this machine, not.*remote/);
    expect(result.content[0]!.text).not.toMatch(/remote peer$/);
  });

  it("preview returns only the latest assistant text, with separate source and resume IDs", async () => {
    const root = await mkdtemp(join(tmpdir(), "mesh-follow-"));
    const id = "123e4567-e89b-42d3-a456-426614174021";
    const timestamp = new Date().toISOString();
    const message = (id: string, role: string, ...content: unknown[]) => ({
      type: "message",
      id,
      parentId: null,
      timestamp,
      message: { role, content },
    });
    const text = (value: string) => ({ type: "text", text: value });
    const lines = [
      { type: "session", version: 3, id, timestamp, cwd: root },
      message("a", "assistant", text("old")),
      message("b", "user", text("private-user")),
      message(
        "c",
        "assistant",
        { type: "thinking", thinking: "private-thought" },
        text("worker-only"),
        text("answer"),
      ),
      message("d", "assistant", {
        type: "toolCall",
        text: "private-call",
        arguments: { secret: true },
      }),
      message("e", "toolResult", text("private-result")),
    ];
    try {
      await mkdir(join(root, "--test--"));
      await writeFile(
        join(root, "--test--", `${id}.jsonl`),
        lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
      );
      const { deps } = makeDeps({
        onSkill: ({ skill, input }) => {
          expect(skill).toBe("session.read");
          expect([{ id }, { id, since: "e" }]).toContainEqual(input);
          return sessionRead(input as { id: string; since?: string }, {
            sessionsRoot: root,
          }).then((entries) => ({ entries }));
        },
      });
      const params = { action: "follow", peer: REMOTE_B.id, session: id };
      expect(
        JSON.stringify(await executeMeshAction(params, deps)),
      ).not.toContain("worker-only");
      const result = await executeMeshAction(
        { ...params, preview: true },
        deps,
      );
      expect(result.content[0].text).toContain("worker-only");
      expect(result.content[0].text).toMatch(/untrusted/i);
      expect(result.details).toMatchObject({
        entries: 5,
        cursor: "e",
        preview: {
          entryId: "c",
          text: "worker-only\nanswer",
          truncated: false,
        },
      });
      expect(JSON.stringify(result)).not.toMatch(/private-|secret|old/);
      const next = await executeMeshAction(
        { ...params, preview: true, since: "e" },
        deps,
      );
      expect(next.details).toMatchObject({ ok: true, entries: 0 });
      expect(next.details.preview).toBeUndefined();
      expect(next.content[0].text).toContain("No assistant text");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("preview bounds Unicode text without splitting a character or exposing a tool-only turn", async () => {
    const text = "🍐".repeat(4096);
    const entries = [
      {
        entryId: "answer",
        type: "message",
        data: {
          type: "message",
          id: "answer",
          message: {
            role: "assistant",
            content: [{ type: "text", text: text + "hidden" }],
          },
        },
      },
    ];
    const { deps } = makeDeps({ onSkill: () => ({ entries }) });
    const params = {
      action: "follow",
      peer: REMOTE_B.id,
      session: "sess-9",
      preview: true,
    };
    const result = await executeMeshAction(params, deps);
    expect(result.details.preview?.truncated).toBe(true);
    expect(result.details.preview?.text).toEqual(text);
    expect(result.content[0].text).toContain("truncated");
    expect(JSON.stringify(result)).not.toContain("hidden");
    entries[0]!.data.message.content[0]!.type = "toolCall";
    expect(
      (await executeMeshAction(params, deps)).details.preview,
    ).toBeUndefined();
  });

  it("follow reports how many entries the peer returned", async () => {
    const { deps } = makeDeps({
      onSkill: (call) => {
        expect(call.skill).toBe("session.read");
        return {
          entries: [{ entryId: "e1" }, { entryId: "e2" }, { entryId: "e3" }],
        };
      },
    });
    const result = await executeMeshAction(
      { action: "follow", peer: REMOTE_B.id, session: "sess-9" },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: true,
      sessionId: "sess-9",
      entries: 3,
    });
    expect(result.content[0]!.text).toMatch(/3 entries/);
  });

  it("stop reports the state the peer returned", async () => {
    const { deps } = makeDeps({
      onSkill: (call) => {
        expect(call.skill).toBe("process.stop");
        return { job_id: "job-9", state: "stopping", pid: 123 };
      },
    });
    const result = await executeMeshAction(
      { action: "stop", peer: REMOTE_B.id, job: "job-9" },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: true,
      jobId: "job-9",
      state: "stopping",
    });
  });
});

describe("mesh managed-job controls", () => {
  it("models lists the catalog the chosen peer advertises", async () => {
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        expect(call.skill).toBe("session.models");
        expect(call.input).toEqual({});
        return {
          models: [{ id: "model-a", provider: "provider-a", name: "Model A" }],
        };
      },
    });
    const result = await executeMeshAction(
      { action: "models", peer: REMOTE_B.id },
      deps,
    );
    expect(result.details).toMatchObject({
      action: "models",
      ok: true,
      peer: REMOTE_B.id,
      models: [{ provider: "provider-a", id: "model-a", name: "Model A" }],
    });
    expect(result.content[0]!.text).toContain("provider-a/model-a");
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "session.models",
    ]);
    expect(sent[0]!.peerId).toBe(CREDS.identity.peerId);
    expect(sent[1]!.peerId).toBe(REMOTE_B.id);
  });

  it("spawn sends the explicit project and task prompt, with no model when none was requested", async () => {
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        expect(call.skill).toBe("process.spawn");
        expect(call.input).toEqual({
          project: "/tmp/proj",
          cwd: "/tmp/proj",
          prompt: "do x",
        });
        return { job_id: "job-9", pid: 4321, session_id: "sess-9" };
      },
    });
    const result = await executeMeshAction(
      {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      action: "spawn",
      ok: true,
      peer: REMOTE_B.id,
      jobId: "job-9",
      sessionId: "sess-9",
      pid: 4321,
      project: "/tmp/proj",
    });
    expect(result.content[0]!.text).toContain("job-9");
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "process.spawn",
    ]);
  });

  it("spawn carries the requested exact provider and model_id unchanged", async () => {
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        if (call.skill !== "process.spawn")
          throw new Error(`unexpected skill call: ${call.skill}`);
        return { job_id: "job-9", pid: 4321, session_id: "sess-9" };
      },
    });
    const result = await executeMeshAction(
      {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        provider: "provider-a",
        model_id: "model-a",
      },
      deps,
    );
    const spawn = sent.find((call) => call.skill === "process.spawn")!;
    expect(spawn.input).toMatchObject({
      project: "/tmp/proj",
      cwd: "/tmp/proj",
      prompt: "do x",
      model: { provider: "provider-a", model_id: "model-a" },
    });
    expect(result.details).toMatchObject({
      ok: true,
      requestedModel: { provider: "provider-a", model_id: "model-a" },
    });
    expect(result.content[0]!.text).toContain("provider-a/model-a");
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "process.spawn",
    ]);
  });

  it("jobs reports each managed job's state and working directory", async () => {
    const listed = jobSummary({ job_id: "job-9", cwd: "/tmp/proj/sub" });
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        expect(call.skill).toBe("process.list");
        expect(call.input).toEqual({});
        return { jobs: [listed] };
      },
    });
    const result = await executeMeshAction(
      { action: "jobs", peer: REMOTE_B.id },
      deps,
    );
    expect(result.details).toMatchObject({
      action: "jobs",
      ok: true,
      peer: REMOTE_B.id,
      jobs: [listed],
    });
    expect(result.content[0]!.text).toContain("/tmp/proj/sub");
    expect(result.content[0]!.text).toContain("job-9");
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "process.list",
    ]);
  });

  it("status reports the destination's model and usage snapshot", async () => {
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        expect(call.skill).toBe("session.status");
        expect(call.input).toEqual({ job_id: "job-9" });
        return {
          model: { id: "model-a", provider: "provider-a", name: "Model A" },
          thinkingLevel: "high",
          tokens: { input: 100, output: 20, total: 120 },
          cost: 0.5,
          contextUsage: {
            tokens: 60000,
            contextWindow: 200000,
            percent: 30,
          },
        };
      },
    });
    const result = await executeMeshAction(
      { action: "status", peer: REMOTE_B.id, job: "job-9" },
      deps,
    );
    expect(result.details).toMatchObject({
      action: "status",
      ok: true,
      peer: REMOTE_B.id,
      jobId: "job-9",
    });
    const text = result.content[0]!.text;
    expect(text).toContain("Model A (provider-a/model-a)");
    expect(text).toContain("thinking: high");
    expect(text).toContain("tokens: 120");
    expect(text).toContain("context: 60000/200000 (30%)");
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "session.status",
    ]);
  });

  it("abort is acknowledged and the same job remains steerable", async () => {
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        if (call.skill === "session.abort") {
          expect(call.input).toEqual({ job_id: "job-9" });
          return { success: true };
        }
        if (call.skill === "session.steer") {
          expect(call.input).toEqual({
            job_id: "job-9",
            message: "continue after abort",
          });
          return { success: true };
        }
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const aborted = await executeMeshAction(
      { action: "abort", peer: REMOTE_B.id, job: "job-9" },
      deps,
    );
    expect(aborted.details).toMatchObject({
      action: "abort",
      ok: true,
      peer: REMOTE_B.id,
      jobId: "job-9",
    });
    const steered = await executeMeshAction(
      {
        action: "steer",
        peer: REMOTE_B.id,
        job: "job-9",
        message: "continue after abort",
      },
      deps,
    );
    expect(steered.details).toMatchObject({ action: "steer", ok: true });
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "session.abort",
      "mesh.peers",
      "session.steer",
    ]);
  });

  it("an abort Pi did not accept is not reported as accepted", async () => {
    const { deps } = makeDeps({
      onSkill: () => ({ success: false, error: "nothing to abort" }),
    });
    const result = await executeMeshAction(
      { action: "abort", peer: REMOTE_B.id, job: "job-9" },
      deps,
    );
    expect(result.details).toMatchObject({ ok: false, jobId: "job-9" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("nothing to abort");
  });

  it.each([
    {
      name: "spawn",
      skill: "process.spawn",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        provider: "provider-a",
        model_id: "model-a",
      },
    },
    {
      name: "models",
      skill: "session.models",
      params: { action: "models", peer: REMOTE_B.id },
    },
    {
      name: "jobs",
      skill: "process.list",
      params: { action: "jobs", peer: REMOTE_B.id },
    },
    {
      name: "status",
      skill: "session.status",
      params: { action: "status", peer: REMOTE_B.id, job: "job-9" },
    },
    {
      name: "abort",
      skill: "session.abort",
      params: { action: "abort", peer: REMOTE_B.id, job: "job-9" },
    },
  ])(
    "a coded refusal on $name stays distinct and triggers no reconciliation read",
    async ({ skill, params }) => {
      const { deps, sent } = makeDeps({
        onSkill: () => {
          throw refusalError(-32102, "execution is disabled on this machine");
        },
      });
      const result = await executeMeshAction(params as MeshActionParams, deps);
      expect(result.details).toMatchObject({
        ok: false,
        refused: true,
        code: -32102,
      });
      expect(result.details.outcomeUnknown).toBeUndefined();
      expect(result.content[0]!.text).toContain("-32102");
      expect(sent.map((call) => call.skill)).toEqual(["mesh.peers", skill]);
    },
  );
});

describe("mesh unknown start outcome", () => {
  it("the destination is verified before the spawn and again before the reconciliation read", async () => {
    const { deps, verified } = makeDeps({
      onSkill: (call) => {
        if (call.skill === "process.spawn") throw new Error("socket closed");
        if (call.skill === "process.list") return { jobs: [] };
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const result = await executeMeshAction(
      {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: false,
      outcomeUnknown: true,
      reconciliation: "empty",
    });
    // Local discovery is not a remote send; the spawn and the one
    // reconciliation read are both remote sends and both verify first.
    expect(verified).toEqual([REMOTE_B.id, REMOTE_B.id]);
  });

  it("a dropped spawn reply after one accepted job reports unknown and lists only unattributed candidates", async () => {
    const accepted = jobSummary({ job_id: "job-accepted" });
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        if (call.skill === "process.spawn") {
          throw new Error("connection reset before reply");
        }
        if (call.skill === "process.list") return { jobs: [accepted] };
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const result = await executeMeshAction(
      {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
        provider: "provider-a",
        model_id: "model-a",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      action: "spawn",
      ok: false,
      outcomeUnknown: true,
      peer: REMOTE_B.id,
      project: "/tmp/proj",
      requestedModel: { provider: "provider-a", model_id: "model-a" },
      reconciliation: "candidates",
      candidates: [accepted],
    });
    expect(result.details.refused).toBeUndefined();
    expect(result.isError).toBe(true);
    const text = result.content[0]!.text;
    expect(text).toMatch(/outcome unknown/);
    expect(text).toMatch(/nothing was retried/);
    expect(text).toMatch(/not attributed/);
    expect(text).toContain("job-accepted");
    expect(sent.map((call) => [call.skill, call.peerId])).toEqual([
      ["mesh.peers", CREDS.identity.peerId],
      ["process.spawn", REMOTE_B.id],
      ["process.list", REMOTE_B.id],
    ]);
    const spawn = sent.find((call) => call.skill === "process.spawn")!;
    expect(spawn.input).toMatchObject({
      project: "/tmp/proj",
      cwd: "/tmp/proj",
      prompt: "do x",
      model: { provider: "provider-a", model_id: "model-a" },
    });
  });

  it("a dropped handoff reply after one accepted job reports unknown and does not retry", async () => {
    const accepted = jobSummary({ job_id: "job-handoff" });
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        if (call.skill === "mesh.handoff") {
          throw new Error("timed out waiting for reply");
        }
        if (call.skill === "process.list") return { jobs: [accepted] };
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const result = await executeMeshAction(
      {
        action: "handoff",
        peer: REMOTE_B.id,
        task: "do x",
        project: "/tmp/proj",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      action: "handoff",
      ok: false,
      outcomeUnknown: true,
      peer: REMOTE_B.id,
      reconciliation: "candidates",
      candidates: [accepted],
    });
    expect(result.content[0]!.text).toMatch(/outcome unknown/);
    expect(result.content[0]!.text).toContain("job-handoff");
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "mesh.handoff",
      "process.list",
    ]);
  });

  it("an invalid spawn reply is treated as unknown, with one process.list read on the same peer", async () => {
    const accepted = jobSummary({ job_id: "job-invalid-reply" });
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        if (call.skill === "process.spawn") return { job_id: "job-1" };
        if (call.skill === "process.list") return { jobs: [accepted] };
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const result = await executeMeshAction(
      {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: false,
      outcomeUnknown: true,
      reconciliation: "candidates",
      candidates: [accepted],
    });
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "process.spawn",
      "process.list",
    ]);
  });

  it("a handoff task rejected by the destination is reported as declined without reconciliation", async () => {
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        if (call.skill === "mesh.handoff")
          return { id: "task-7", status: { state: "TASK_STATE_REJECTED" } };
        if (call.skill === "process.list") {
          throw new Error("a decline must not trigger reconciliation");
        }
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const result = await executeMeshAction(
      {
        action: "handoff",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      action: "handoff",
      ok: false,
      declined: true,
      peer: REMOTE_B.id,
    });
    expect(result.details.outcomeUnknown).toBeUndefined();
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "mesh.handoff",
    ]);
  });

  const malformedHandoffCases: {
    name: string;
    reply: () => unknown;
  }[] = [
    {
      name: "a failed task state",
      reply: () => ({
        id: "task-1",
        status: { state: "TASK_STATE_FAILED" },
      }),
    },
    {
      name: "a missing task state",
      reply: () => ({ id: "task-1", status: {} }),
    },
    {
      name: "a rejected task without an id",
      reply: () => ({ status: { state: "TASK_STATE_REJECTED" } }),
    },
    {
      name: "whitespace-only handles",
      reply: () => ({
        id: "task-1",
        status: {
          state: "TASK_STATE_WORKING",
          message: {
            parts: [
              {
                data: {
                  result: {
                    task_id: "task-1",
                    session_id: "   ",
                    job_id: "job-1",
                  },
                },
              },
            ],
          },
        },
      }),
    },
    {
      name: "handles whose task id does not match the task",
      reply: () => ({
        ...handoffTask({
          taskId: "task-other",
          sessionId: "sess-1",
          jobId: "job-1",
        }),
        id: "task-1",
      }),
    },
  ];

  it.each(malformedHandoffCases)(
    "a handoff reply with $name is treated as unknown, with one process.list read on the same peer",
    async ({ reply }) => {
      const accepted = jobSummary({ job_id: "job-malformed-handoff" });
      const { deps, sent } = makeDeps({
        onSkill: (call) => {
          if (call.skill === "mesh.handoff") return reply();
          if (call.skill === "process.list") return { jobs: [accepted] };
          throw new Error(`unexpected skill call: ${call.skill}`);
        },
      });
      const result = await executeMeshAction(
        {
          action: "handoff",
          peer: REMOTE_B.id,
          project: "/tmp/proj",
          task: "do x",
        },
        deps,
      );
      expect(result.details).toMatchObject({
        ok: false,
        outcomeUnknown: true,
        reconciliation: "candidates",
        candidates: [accepted],
      });
      expect(result.details.declined).toBeUndefined();
      expect(sent.map((call) => call.skill)).toEqual([
        "mesh.peers",
        "mesh.handoff",
        "process.list",
      ]);
    },
  );

  it("reconciliation presents only candidate jobs for the requested project, unattributed", async () => {
    const matching = jobSummary({
      job_id: "job-candidate",
      project: "/tmp/proj",
      cwd: "/tmp/proj",
    });
    const unrelated = jobSummary({
      job_id: "job-unrelated",
      project: "/tmp/other",
      cwd: "/tmp/other",
    });
    const { deps } = makeDeps({
      onSkill: (call) => {
        if (call.skill === "process.spawn") throw new Error("socket closed");
        if (call.skill === "process.list")
          return { jobs: [matching, unrelated] };
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const result = await executeMeshAction(
      {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: false,
      outcomeUnknown: true,
      reconciliation: "candidates",
      candidates: [matching],
    });
    expect(result.content[0]!.text).toContain("job-candidate");
    expect(result.content[0]!.text).not.toContain("job-unrelated");
    expect(result.content[0]!.text).toMatch(/not attributed/);
  });

  it("an empty process.list reply is reported as not proof, with no extra calls", async () => {
    const { deps, sent } = makeDeps({
      onSkill: (call) => {
        if (call.skill === "process.spawn") throw new Error("socket closed");
        if (call.skill === "process.list") return { jobs: [] };
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const result = await executeMeshAction(
      {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: false,
      outcomeUnknown: true,
      reconciliation: "empty",
    });
    expect(result.details.candidates).toBeUndefined();
    expect(result.content[0]!.text).toMatch(/not proof nothing started/);
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "process.spawn",
      "process.list",
    ]);
  });

  it.each([
    {
      name: "fails",
      listing: () => {
        throw new Error("reconciliation timeout");
      },
      expected: "failed",
    },
    {
      name: "returns an invalid shape",
      listing: () => ({ notJobs: true }),
      expected: "failed",
    },
  ])(
    "a process.list read that $name is reported as not proof, with no extra calls",
    async ({ listing, expected }) => {
      const { deps, sent } = makeDeps({
        onSkill: (call) => {
          if (call.skill === "process.spawn") throw new Error("socket closed");
          if (call.skill === "process.list") return listing();
          throw new Error(`unexpected skill call: ${call.skill}`);
        },
      });
      const result = await executeMeshAction(
        {
          action: "spawn",
          peer: REMOTE_B.id,
          project: "/tmp/proj",
          task: "do x",
        },
        deps,
      );
      expect(result.details).toMatchObject({
        ok: false,
        outcomeUnknown: true,
        reconciliation: expected,
      });
      expect(result.content[0]!.text).toMatch(/not proof/);
      expect(sent.map((call) => call.skill)).toEqual([
        "mesh.peers",
        "process.spawn",
        "process.list",
      ]);
    },
  );

  it.each([
    {
      name: "spawn",
      params: {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
      skill: "process.spawn",
    },
    {
      name: "handoff",
      params: {
        action: "handoff",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
      skill: "mesh.handoff",
    },
  ])(
    "outbound opt-out during a lost $name reply skips the follow-up process.list read",
    async ({ params, skill }) => {
      let enabled = true;
      const { deps, sent } = makeDeps({
        outboundEnabled: () => enabled,
        onSkill: (call) => {
          if (call.skill === skill) {
            enabled = false;
            throw new Error("socket closed");
          }
          throw new Error(`unexpected skill call: ${call.skill}`);
        },
      });
      const result = await executeMeshAction(params as MeshActionParams, deps);
      expect(result.details).toMatchObject({
        ok: false,
        outcomeUnknown: true,
        reconciliation: "skipped",
      });
      expect(result.content[0]!.text).toMatch(/outcome unknown/);
      expect(result.content[0]!.text).toMatch(
        /disabled for this Pi session.*not sent/,
      );
      expect(sent.map((call) => call.skill)).toEqual(["mesh.peers", skill]);
    },
  );

  it("same-named peers stay addressed by the chosen peer id, including the follow-up read", async () => {
    const sameNameTwin = {
      id: "peer-b-twin",
      name: REMOTE_B.name,
      host: "192.168.1.99",
      port: 7330,
    };
    const accepted = jobSummary({ job_id: "job-twin" });
    const { deps, sent } = makeDeps({
      peers: [REMOTE_B, sameNameTwin],
      onSkill: (call) => {
        if (call.skill === "process.spawn") {
          expect(call.peerId).toBe(sameNameTwin.id);
          throw new Error("socket closed");
        }
        if (call.skill === "process.list") {
          expect(call.peerId).toBe(sameNameTwin.id);
          return { jobs: [accepted] };
        }
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const result = await executeMeshAction(
      {
        action: "spawn",
        peer: sameNameTwin.id,
        project: "/tmp/proj",
        task: "do x",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: false,
      outcomeUnknown: true,
      peer: sameNameTwin.id,
      reconciliation: "candidates",
    });
    const remoteCalls = sent.filter((call) => call.skill !== "mesh.peers");
    expect(
      remoteCalls.map((call) => [
        call.skill,
        call.peerId,
        call.peerHost,
        call.peerPort,
      ]),
    ).toEqual([
      ["process.spawn", sameNameTwin.id, sameNameTwin.host, sameNameTwin.port],
      ["process.list", sameNameTwin.id, sameNameTwin.host, sameNameTwin.port],
    ]);
    expect(sent.some((call) => call.peerId === REMOTE_B.id)).toBe(false);
  });
});

interface FakePeer {
  port: number;
  requests: string[];
  close(): Promise<void>;
}

interface FakePeerOptions {
  identity: { peerId: string; name: string };
  key: Uint8Array;
  /** When set, the handshake challenge HMAC uses this key instead of `key`. */
  challengeKey?: Uint8Array;
  /** Result returned for a JSON-RPC skill request; defaults to a model catalog. */
  rpcResult?: unknown;
}

function listenFakeServer(server: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("fake peer did not expose a port"));
      } else {
        resolve(address.port);
      }
    });
  });
}

function closeFakeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) =>
    server.close((error) => (error === undefined ? resolve() : reject(error))),
  );
}

/** Minimal peer speaking the handshake wire and one fixed JSON-RPC result. */
async function startFakePeer(options: FakePeerOptions): Promise<FakePeer> {
  const requests: string[] = [];
  const rpcResult = options.rpcResult ?? {
    models: [{ provider: "provider-a", id: "model-a", name: "Model A" }],
  };
  const server = createServer(async (request, response) => {
    let body = "";
    request.setEncoding("utf8");
    for await (const chunk of request) body += chunk;
    const path = request.url ?? "";
    requests.push(path);
    response.setHeader("content-type", "application/json");
    if (path === "/handshake") {
      const hello = JSON.parse(body) as { peer_id: string; nonce: string };
      const serverNonce = randomBytes(16).toString("base64");
      const transcript = [
        hello.nonce,
        serverNonce,
        hello.peer_id,
        options.identity.peerId,
      ].join("\u0000");
      const hmac = createHmac("sha256", options.challengeKey ?? options.key)
        .update(transcript)
        .digest("base64");
      response.end(
        JSON.stringify({
          peer_id: options.identity.peerId,
          nonce: serverNonce,
          hmac,
        }),
      );
      return;
    }
    if (path === "/handshake/verify") {
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    if (path === "/") {
      const requestBody = JSON.parse(body) as { id?: unknown };
      response.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: requestBody.id ?? null,
          result: {
            message: {
              messageId: "m-1",
              role: "ROLE_AGENT",
              parts: [{ data: { result: rpcResult } }],
            },
          },
        }),
      );
      return;
    }
    response.statusCode = 404;
    response.end(JSON.stringify({ error: "not_found" }));
  });
  const port = await listenFakeServer(server);
  return { port, requests, close: () => closeFakeServer(server) };
}

/** Shipped deps with only local discovery stubbed; remote calls use the real client. */
function shippedDeps(remote: {
  id: string;
  name: string;
  port: number;
}): MeshDeps {
  const shipped = defaultMeshDeps();
  return {
    ...shipped,
    loadCredentials: async () => CREDS,
    localPort: () => 1,
    sendSkill(peer, skill, input, options) {
      if (peer.id === CREDS.identity.peerId && skill === "mesh.peers") {
        return Promise.resolve({
          peers: [
            {
              id: remote.id,
              name: remote.name,
              host: "127.0.0.1",
              port: remote.port,
            },
          ],
        });
      }
      return shipped.sendSkill(peer, skill, input, options);
    },
  };
}

describe("mesh remote peer verification (real client boundary)", () => {
  it("refuses to send a remote skill when the destination fails handshake verification, even at a discovered loopback address", async () => {
    const remote = await startFakePeer({
      identity: { peerId: "peer-evil-id", name: "evil" },
      key: CREDS.swarmKey,
      // A responding endpoint without the expected swarm key must fail the
      // challenge; the pre-fix tool still posted the skill to it.
      challengeKey: new Uint8Array(32).fill(9),
    });
    try {
      const result = await executeMeshAction(
        {
          action: "handoff",
          peer: "peer-evil-id",
          task: "do x",
          project: "/tmp/proj",
        },
        shippedDeps({ id: "peer-evil-id", name: "evil", port: remote.port }),
      );
      // The named clause: no skill request may be sent to an unverified
      // destination, and a discovered loopback host is not a bypass. A
      // verification failure also must not look like a lost spawn reply, so
      // no reconciliation read follows either.
      expect(remote.requests.filter((path) => path === "/")).toEqual([]);
      expect(remote.requests).toEqual(["/handshake"]);
      expect(result.details.ok).toBe(false);
      expect(result.details.outcomeUnknown).toBeUndefined();
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toMatch(/peer verification failed/);
      expect(result.content[0]!.text).toMatch(/nothing was sent/);
    } finally {
      await remote.close();
    }
  });

  it("verifies the destination with the handshake and then sends the remote skill (successful control)", async () => {
    const remote = await startFakePeer({
      identity: { peerId: "peer-b-id", name: "b" },
      key: CREDS.swarmKey,
    });
    try {
      const result = await executeMeshAction(
        { action: "models", peer: "peer-b-id" },
        shippedDeps({ id: "peer-b-id", name: "b", port: remote.port }),
      );
      expect(result.details).toMatchObject({
        action: "models",
        ok: true,
        peer: "peer-b-id",
        models: [{ provider: "provider-a", id: "model-a", name: "Model A" }],
      });
      expect(remote.requests).toEqual(["/handshake", "/handshake/verify", "/"]);
    } finally {
      await remote.close();
    }
  });

  it("preserves local discovery without a destination handshake", async () => {
    const local = await startFakePeer({
      identity: { peerId: CREDS.identity.peerId, name: CREDS.identity.name },
      key: CREDS.swarmKey,
      rpcResult: { peers: [] },
    });
    try {
      const result = await executeMeshAction(
        { action: "peers" },
        {
          ...defaultMeshDeps(),
          loadCredentials: async () => CREDS,
          localPort: () => local.port,
        },
      );
      expect(result.details).toMatchObject({ action: "peers", ok: true });
      expect(local.requests).toEqual(["/"]);
    } finally {
      await local.close();
    }
  });
});

describe("mesh outbound consent during verification", () => {
  it("an opt-out while a discovered target is being verified stops the skill", async () => {
    let enabled = true;
    const { deps, sent } = makeDeps({
      outboundEnabled: () => enabled,
      onVerify: () => {
        enabled = false;
      },
      onSkill: () => {
        throw new Error("no skill may be sent after opt-out");
      },
    });
    const result = await executeMeshAction(
      {
        action: "handoff",
        peer: REMOTE_B.id,
        task: "do x",
        project: "/tmp/proj",
      },
      deps,
    );
    expect(result.details).toMatchObject({ ok: false, optedOut: true });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/disabled for this Pi session/);
    expect(sent.map((call) => call.skill)).toEqual(["mesh.peers"]);
  });

  it("an opt-out during reconciliation verification skips the follow-up read", async () => {
    let enabled = true;
    let verifies = 0;
    const { deps, sent } = makeDeps({
      outboundEnabled: () => enabled,
      onVerify: () => {
        verifies += 1;
        if (verifies === 2) enabled = false;
      },
      onSkill: (call) => {
        if (call.skill === "process.spawn") throw new Error("socket closed");
        throw new Error(`unexpected skill call: ${call.skill}`);
      },
    });
    const result = await executeMeshAction(
      {
        action: "spawn",
        peer: REMOTE_B.id,
        project: "/tmp/proj",
        task: "do x",
      },
      deps,
    );
    expect(result.details).toMatchObject({
      ok: false,
      outcomeUnknown: true,
      reconciliation: "skipped",
    });
    expect(result.content[0]!.text).toMatch(
      /disabled for this Pi session.*not sent/,
    );
    expect(sent.map((call) => call.skill)).toEqual([
      "mesh.peers",
      "process.spawn",
    ]);
    expect(verifies).toBe(2);
  });
});

describe("mesh adds no surface", () => {
  it("serves no route and opens no listener", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const packageDir = dirname(here);
    const sources = readdirSync(packageDir)
      .filter((name) => name.endsWith(".ts"))
      .map((name) => ({
        name,
        text: readFileSync(join(packageDir, name), "utf8"),
      }));
    expect(sources.map((source) => source.name)).toContain("mesh.ts");
    // Any HTTP server factory or bound port here would be a new route or
    // listener, which ADR 0021 forbids the tool. Add one and this fails by name.
    const forbidden = [
      "createServer",
      "createAgentServer",
      "node:http",
      "node:net",
      ".listen(",
    ];
    for (const source of sources) {
      for (const marker of forbidden) {
        expect(
          source.text,
          `${source.name} must not contain ${marker}`,
        ).not.toContain(marker);
      }
    }
  });
});
