// SPDX-License-Identifier: GPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";
import {
  createAgentServer,
  JobManager,
  parseSpawnPolicy,
  sendSkill,
  SessionPresence,
  type JobReporter,
  type PiRpcCommand,
} from "../src/index.js";

function signer(peerId: string, byte: number) {
  return {
    identity: { peerId, name: peerId },
    swarmKey: Buffer.alloc(32, byte),
  };
}
const owner = signer("owner", 1);
const other = signer("other", 2);
const swarm = signer("swarm", 3);
const enqueue = { mode: "followUp", message: " next " };
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

// Pi 1.3.0 rpc-mode.js: get_state has counts, queue_update has the text,
// and prompt acknowledges its preflight disposition, not delivery.
async function fixture(policy = "*", confidential = true) {
  const commands: PiRpcCommand[] = [];
  const reports: JobReporter[] = [];
  const state = { sessionId: "pi", isStreaming: true, pendingMessageCount: 0 };
  const response = {
    type: "response",
    command: "prompt",
    success: true,
    data: { disposition: "queued", private: "do not forward" },
  };
  const jobs = new JobManager({
    spawnJob: (_, report) => {
      reports.push(report);
      const steering: string[] = [];
      const followUp: string[] = [];
      return {
        argv: [],
        pid: 123,
        stdioClosed: true,
        async command(command) {
          commands.push(command);
          if (command.type === "get_state") {
            return {
              type: "response",
              command: "get_state",
              success: true,
              data: { ...state },
            };
          }
          if (
            command.type !== "prompt" ||
            typeof command.message !== "string" ||
            (command.streamingBehavior !== "steer" &&
              command.streamingBehavior !== "followUp")
          ) {
            throw new Error("unsupported Pi command");
          }
          if (response.success && response.data.disposition === "queued") {
            const queue =
              command.streamingBehavior === "steer" ? steering : followUp;
            queue.push(command.message);
            state.pendingMessageCount++;
            report.event!({
              type: "queue_update",
              steering: [...steering],
              followUp: [...followUp],
            });
          }
          return response;
        },
        async close() {
          report.exited({ code: 0, signal: null });
        },
      };
    },
  });
  const presence = new SessionPresence();
  const server = createAgentServer({
    host: "127.0.0.1",
    port: 0,
    jobs,
    presence,
    identity: { peerId: "agent", name: "agent" },
    swarmKey: swarm.swarmKey,
    controlCredentials: [owner, other].map(({ identity, swarmKey }) => ({
      controlId: identity.peerId,
      credential: swarmKey.toString("base64"),
      pairedAt: new Date().toISOString(),
    })),
    spawnPolicy: parseSpawnPolicy(policy, ""),
    ...(confidential ? {} : { confidential: () => false }),
  });
  const { port } = await server.start();
  cleanup.push(async () => {
    await server.stop();
    await jobs.shutdown();
  });
  const peer = {
    host: "127.0.0.1",
    port,
    id: "agent",
    name: "agent",
    serviceType: "mesh" as const,
    txt: {},
    lastSeen: 0,
  };
  function start(originKind: "peer" | "control" = "control") {
    const job = jobs.start({
      peerId: "owner",
      originKind,
      name: "test",
      project: "test",
      cwd: process.cwd(),
    });
    const report = reports.at(-1)!;
    report.session("pi");
    jobs.acknowledge(job.id);
    return { job_id: job.id, report };
  }
  const { job_id, report } = start();
  const call = (
    skill: string,
    input: Record<string, unknown> = {},
    caller = owner,
  ) => sendSkill(peer, skill, { job_id, ...input }, caller);
  return {
    jobs,
    job_id,
    report,
    start,
    state,
    response,
    commands,
    presence,
    call,
  };
}

describe("owner queue (ADR 0028)", () => {
  for (const [skill, input] of [
    ["session.queue", {}],
    ["session.enqueue", enqueue],
  ] as const) {
    it(`${skill} requires execution, confidentiality and the exact paired origin even with a lease`, async () => {
      const denied = await fixture("");
      await expect(denied.call(skill, input)).rejects.toMatchObject({
        code: -32102,
      });
      const insecure = await fixture("*", false);
      await expect(insecure.call(skill, input)).rejects.toMatchObject({
        code: -32110,
      });
      const f = await fixture();
      f.presence.register("pi", "instance");
      for (const caller of [swarm, other]) {
        await expect(f.call(skill, input, caller)).rejects.toMatchObject({
          code: -32100,
        });
      }
      await expect(
        f.call(skill, { ...input, job_id: f.start("peer").job_id }),
      ).rejects.toMatchObject({ code: -32100 });
      await expect(
        f.call(skill, { ...input, _peerId: "owner" }, other),
      ).rejects.toMatchObject({ code: -32602 });
      await expect(
        f.call(skill, { ...input, job_id: "missing" }),
      ).rejects.toMatchObject({ code: -32103 });
      expect([...denied.commands, ...insecure.commands, ...f.commands]).toEqual(
        [],
      );
      await f.call(skill, input);
      expect(f.commands[0]).toEqual({ type: "get_state" });
      await f.jobs.stop(f.job_id);
      await expect(f.call(skill, input)).rejects.toMatchObject({
        code: -32107,
      });
    });
  }

  it("counts only settled turns on the selected job, even when both reads see idle", async () => {
    const f = await fixture();
    const otherJob = f.start();
    f.state.isStreaming = false;
    const idle = { busy: false, steering: [], followUp: [] };
    await expect(f.call("session.queue")).resolves.toEqual({
      ...idle,
      revision: 0,
    });
    f.report.event!({ type: "turn_end" });
    f.report.event!({ type: "agent_end", willRetry: true });
    otherJob.report.event!({ type: "agent_settled" });
    await expect(f.call("session.queue")).resolves.toEqual({
      ...idle,
      revision: 0,
    });
    f.report.event!({ type: "agent_settled" });
    f.report.event!({ type: "agent_settled" });
    await expect(f.call("session.queue")).resolves.toEqual({
      ...idle,
      revision: 2,
    });
    await expect(
      f.call("session.queue", { job_id: otherJob.job_id }),
    ).resolves.toEqual({ ...idle, revision: 1 });
    expect(JSON.stringify(f.jobs.list())).not.toContain('"revision"');
  });

  it("joins fresh state to the latest full snapshot by job, never live tail, replay or inventory", async () => {
    const f = await fixture();
    await expect(f.call("session.queue")).resolves.toEqual({
      revision: 0,
      busy: true,
      steering: [],
      followUp: [],
    });
    const live = f.jobs.liveStream("pi")!;
    f.report.event!({ type: "queue_update", steering: ["old"], followUp: [] });
    const latest = { steering: ["private", "private"], followUp: ["next"] };
    f.report.event!({ type: "queue_update", ...latest, extra: "secret" });
    f.state.pendingMessageCount = 3;
    f.state.isStreaming = false;
    await expect(f.call("session.queue")).resolves.toEqual({
      revision: 0,
      busy: false,
      ...latest,
    });
    await expect(
      f.call("session.queue", { job_id: f.start().job_id }),
    ).rejects.toMatchObject({ code: -32603 });
    expect(JSON.stringify(f.jobs.list())).not.toContain("private");
    f.report.event!({ type: "turn_end" });
    for (const stream of [live, f.jobs.liveStream("pi")!]) {
      await expect(stream.next()).resolves.toMatchObject({
        value: { data: { type: "turn_end" } },
      });
      await stream.return!();
    }
    f.report.event!({ type: "queue_update", steering: [], followUp: [] });
    f.state.pendingMessageCount = 0;
    await expect(f.call("session.queue")).resolves.toEqual({
      revision: 0,
      busy: false,
      steering: [],
      followUp: [],
    });
  });

  it("fails closed on inconsistent state, malformed or oversized replacement, and recovers on fresh evidence", async () => {
    const f = await fixture();
    const update = (steering: unknown[]) =>
      f.report.event!({ type: "queue_update", steering, followUp: [] });
    f.state.pendingMessageCount = 1;
    for (const bad of [[1], ["é".repeat(32769)], Array(65).fill("a")]) {
      update(["stale"]);
      update(bad);
      await expect(f.call("session.queue")).rejects.toMatchObject({
        code: -32603,
      });
      f.state.pendingMessageCount = bad.length;
      await expect(f.call("session.queue")).rejects.toMatchObject({
        code: -32603,
      });
    }
    for (const state of [
      { pendingMessageCount: 0 },
      { pendingMessageCount: 2 },
      { pendingMessageCount: "1" },
      { sessionId: "different" },
      { isStreaming: "true" },
    ]) {
      Object.assign(
        f.state,
        { sessionId: "pi", isStreaming: true, pendingMessageCount: 1 },
        state,
      );
      update(["valid"]);
      await expect(f.call("session.queue")).rejects.toMatchObject({
        code: -32603,
      });
      await expect(f.call("session.enqueue", enqueue)).rejects.toMatchObject({
        code: -32603,
      });
    }
    f.state.isStreaming = true;
    update(["fresh"]);
    await expect(f.call("session.queue")).resolves.toEqual({
      revision: 0,
      busy: true,
      steering: ["fresh"],
      followUp: [],
    });
    expect(f.commands.every(({ type }) => type === "get_state")).toBe(true);
  });

  it("does not resurrect a mismatched snapshot when its old count recurs", async () => {
    const f = await fixture();
    f.report.event!({
      type: "queue_update",
      steering: ["stale"],
      followUp: [],
    });
    await expect(f.call("session.queue")).rejects.toMatchObject({
      code: -32603,
    });
    f.state.pendingMessageCount = 1;
    await expect(f.call("session.queue")).rejects.toMatchObject({
      code: -32603,
    });
  });

  it("observes Pi's two independent queues after actual prompt acknowledgements", async () => {
    const f = await fixture();
    await f.call("session.enqueue", enqueue);
    await f.call("session.enqueue", { mode: "steer", message: "now" });
    await expect(f.call("session.queue")).resolves.toEqual({
      revision: 0,
      busy: true,
      steering: ["now"],
      followUp: [enqueue.message],
    });
  });

  it("prechecks once, forwards exact mode and text once and reports Pi's actual race or interception", async () => {
    const f = await fixture();
    for (const [mode, disposition] of [
      ["steer", "queued"],
      ["followUp", "queued"],
      ["followUp", "started"],
      ["steer", "handled"],
    ] as const) {
      const message = "é".repeat(2047) + "  ";
      f.response.data.disposition = disposition;
      await expect(
        f.call("session.enqueue", { mode, message }),
      ).resolves.toEqual({ disposition });
      expect(f.commands.splice(0)).toEqual([
        { type: "get_state" },
        { type: "prompt", message, streamingBehavior: mode },
      ]);
    }
    f.state.isStreaming = false;
    await expect(f.call("session.enqueue", enqueue)).rejects.toMatchObject({
      code: -32113,
    });
    expect(f.commands.splice(0)).toEqual([{ type: "get_state" }]);
    // Legacy steer still starts on idle and returns the raw Pi reply.
    f.response.data.disposition = "started";
    await expect(
      f.call("session.steer", { message: "first" }),
    ).resolves.toEqual(f.response);
    expect(f.commands).toEqual([
      { type: "prompt", message: "first", streamingBehavior: "steer" },
    ]);
  });

  it("never retries or claims queued when Pi's prompt reply is unconfirmed", async () => {
    const f = await fixture();
    for (const invalid of [
      { data: {} },
      { data: { disposition: "delivered" } },
      { success: false },
      { command: "steer" },
    ]) {
      Object.assign(
        f.response,
        { success: true, data: { disposition: "queued" } },
        invalid,
      );
      await expect(f.call("session.enqueue", enqueue)).rejects.toMatchObject({
        code: -32603,
      });
      expect(f.commands.splice(0)).toEqual([
        { type: "get_state" },
        {
          type: "prompt",
          message: enqueue.message,
          streamingBehavior: "followUp",
        },
      ]);
    }
  });

  it("refuses extras, blank ids, unsupported modes and invalid text before contacting Pi", async () => {
    const f = await fixture();
    await expect(
      f.call("session.queue", { clear: true }),
    ).rejects.toMatchObject({ code: -32602 });
    for (const bad of [
      { job_id: " " },
      { job_id: "x".repeat(257) },
      { mode: "follow_up" },
      { mode: undefined },
      { message: " \n" },
      { message: 4 },
      { message: "é".repeat(2048) + "!" },
      { cancel: true },
    ]) {
      await expect(
        f.call("session.enqueue", { ...enqueue, ...bad }),
      ).rejects.toMatchObject({ code: -32602 });
    }
    expect(f.commands).toEqual([]);
  });
});
