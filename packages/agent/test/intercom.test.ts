// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * ADR 0023: the agent is a pi-intercom broker client; the broker is never a
 * command ingress.
 *
 * Each clause below fails by name when its protection is removed: the failure
 * line names the clause, never a transport error from somewhere else. The
 * fixture broker speaks the real framing (4-byte big-endian length + JSON,
 * 1 MiB cap) and the response shapes from the study (`health_ok`,
 * `registered`, `sessions`, `delivered`, `delivery_failed`,
 * `message_receipt`), and - like the real broker - destroys a connection
 * that sends `list`/`send` before `register`, so a client that skips the
 * send-only registration fails here instead of passing against a fixture
 * that answers any shape.
 */

import { mkdtemp, rm } from "node:fs/promises";
import { request, type IncomingMessage } from "node:http";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createAgentServer,
  createSkillRegistry,
  servedSkills,
  signedHeaders,
  JobManager,
  createIntercomFrameReader,
  encodeIntercomFrame,
  INTERCOM_MAX_FRAME_BYTES,
  probeIntercomBroker,
  probeIntercomBrokers,
  resolveIntercomSocketPath,
  SKILL_CLASSIFICATION,
  SessionPresence,
  ROAM_ENDPOINT_PREFIX,
  ROAM_NOTICE_PREFIX,
  type IntercomSendResult,
  type Principal,
} from "../src/index.js";
import {
  handshake,
  loadRoamTlsConfig,
  resolveRoamTlsPeer,
  sendSkill,
} from "../src/roam-client.js";
import {
  loopback,
  makeRoamPki,
  refusal,
  tempLoopbackPort,
  tlsJson,
  writeRoamConfig,
} from "./roam-tls-fixture.js";

const testIdentity = {
  peerId: "22222222-2222-4222-8222-222222222222",
  name: "intercom-test",
};
const callerIdentity = {
  peerId: "33333333-3333-4333-8333-333333333333",
  name: "caller",
};
const testKey = Buffer.from("pi-mesh-vector-key-0123456789abc");
const wrongKey = Buffer.from("pi-mesh-vector-key-9876543210abcd");

const logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

interface FixtureSession {
  id: string;
  name?: string;
  endpointEpoch?: string;
  cwd: string;
  model: string;
  pid: number;
  startedAt: number;
  lastActivity: number;
}

interface SendScript {
  reply: Record<string, unknown>;
  receipts?: Record<string, unknown>[];
}

interface FixtureBehavior {
  sessions: FixtureSession[];
  healthProtocol?: string;
  healthVersion?: number;
  exactFeature?: boolean;
  /** Disconnect this id after the lists, immediately before broker delivery. */
  disconnectOnSend?: string;
  dropReplyFor?: string;
  /** Reply per send target. Unknown targets get E_TARGET_NOT_FOUND, as the real broker does. */
  send?: (to: string, messageId: string) => SendScript;
  /** An unsolicited frame pushed right after register: must be ignored, never answered. */
  pushAfterRegister?: Record<string, unknown>;
}

interface FixtureBroker {
  socketPath: string;
  received: { type: string; raw: unknown }[];
  close: () => Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function startFixtureBroker(
  dir: string,
  behavior: FixtureBehavior,
): Promise<FixtureBroker> {
  const socketPath = join(dir, `broker-${randomUUID()}.sock`);
  const received: { type: string; raw: unknown }[] = [];
  const server: Server = createServer((socket: Socket) => {
    let registered = false;
    const reader = createIntercomFrameReader(
      (message) => {
        if (!isRecord(message) || typeof message.type !== "string") {
          socket.destroy();
          return;
        }
        received.push({ type: message.type, raw: message });
        if (message.type === "health") {
          if (typeof message.requestId !== "string") {
            socket.destroy();
            return;
          }
          socket.write(
            encodeIntercomFrame({
              type: "health_ok",
              requestId: message.requestId,
              protocol: behavior.healthProtocol ?? "pi-intercom",
              version: behavior.healthVersion ?? 1,
            }),
          );
          return;
        }
        if (message.type === "register") {
          // Mirror reality (broker/protocol.ts isSessionRegistration): a
          // shape the fixture does not cover is refused, not papered over.
          const session = message.session;
          if (
            !isRecord(session) ||
            typeof session.cwd !== "string" ||
            typeof session.model !== "string" ||
            typeof session.pid !== "number" ||
            typeof session.startedAt !== "number" ||
            typeof session.lastActivity !== "number"
          ) {
            socket.write(
              encodeIntercomFrame({
                type: "error",
                error: "Invalid register message",
              }),
            );
            socket.destroy();
            return;
          }
          registered = true;
          socket.write(
            encodeIntercomFrame({
              type: "registered",
              sessionId: randomUUID(),
              ...(behavior.exactFeature ? { features: ["exact-send-v1"] } : {}),
            }),
          );
          if (behavior.pushAfterRegister !== undefined) {
            socket.write(encodeIntercomFrame(behavior.pushAfterRegister));
          }
          return;
        }
        // The real broker throws on list/send before register; the fixture
        // must refuse what reality refuses, or a client that skips the
        // send-only registration would pass here and fail against a broker.
        if (!registered) {
          socket.write(
            encodeIntercomFrame({
              type: "error",
              error: `Received ${message.type} before register`,
            }),
          );
          socket.destroy();
          return;
        }
        if (message.type === "list") {
          if (typeof message.requestId !== "string") {
            socket.destroy();
            return;
          }
          socket.write(
            encodeIntercomFrame({
              type: "sessions",
              requestId: message.requestId,
              sessions: behavior.sessions,
            }),
          );
          return;
        }
        if (message.type === "send") {
          const clientMessage = message.message;
          const messageId =
            isRecord(clientMessage) && typeof clientMessage.id === "string"
              ? clientMessage.id
              : "unknown";
          if (typeof message.to !== "string" || !isRecord(clientMessage)) {
            socket.write(
              encodeIntercomFrame({
                type: "delivery_failed",
                messageId,
                reason: "Invalid message format",
                code: "E_INVALID_MESSAGE",
                delivery: "failed",
                retryable: false,
                outcomeKnown: true,
              }),
            );
            return;
          }
          // Stock 0.19 gives its disconnected mailbox priority over a pin.
          if (message.to === behavior.disconnectOnSend) {
            socket.write(
              encodeIntercomFrame({
                type: "delivered",
                messageId,
                delivery: "queued",
              }),
            );
            return;
          }
          // Exact target otherwise requires a live id and matching epoch.
          const hasTargetId = message.targetId !== undefined;
          const hasTargetEpoch = message.targetEpoch !== undefined;
          let effectiveTo = message.to as string;
          if (hasTargetId || hasTargetEpoch) {
            if (
              !hasTargetId ||
              !hasTargetEpoch ||
              typeof message.targetId !== "string" ||
              message.targetId.length === 0 ||
              typeof message.targetEpoch !== "string" ||
              message.targetEpoch.length === 0
            ) {
              socket.write(
                encodeIntercomFrame({
                  type: "delivery_failed",
                  messageId,
                  reason: "Exact target requires an id and endpoint epoch",
                  code: "E_INVALID_TARGET",
                  delivery: "failed",
                  retryable: false,
                  outcomeKnown: true,
                }),
              );
              return;
            }
            effectiveTo = message.targetId;
          }
          const targetSession = behavior.sessions.find(
            (session) =>
              session.id === effectiveTo &&
              session.id !== behavior.disconnectOnSend,
          );
          if (targetSession === undefined) {
            socket.write(
              encodeIntercomFrame({
                type: "delivery_failed",
                messageId,
                reason: "Session not found",
                code: "E_TARGET_NOT_FOUND",
                delivery: "failed",
                retryable: false,
                outcomeKnown: true,
              }),
            );
            return;
          }
          if (
            hasTargetId &&
            hasTargetEpoch &&
            targetSession.endpointEpoch !== message.targetEpoch
          ) {
            socket.write(
              encodeIntercomFrame({
                type: "delivery_failed",
                messageId,
                reason: "Target endpoint changed before delivery",
                code: "E_TARGET_REBOUND",
                delivery: "failed",
                retryable: true,
                outcomeKnown: true,
              }),
            );
            return;
          }
          if (effectiveTo === behavior.dropReplyFor) {
            socket.destroy();
            return;
          }
          const script = behavior.send?.(effectiveTo, messageId) ?? {
            reply: {
              type: "delivered",
              messageId,
              delivery: "socket_delivered",
              retryable: false,
              outcomeKnown: true,
            },
          };
          socket.write(encodeIntercomFrame(script.reply));
          for (const receipt of script.receipts ?? []) {
            socket.write(encodeIntercomFrame(receipt));
          }
          return;
        }
        socket.destroy();
      },
      () => socket.destroy(),
    );
    socket.on("data", reader);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  return {
    socketPath,
    received,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) =>
          error === undefined ? resolve() : reject(error),
        );
      }),
  };
}

async function observeRoamNotice(broker: FixtureBroker, index: number) {
  return vi.waitFor(() => {
    const frame = broker.received.filter(({ type }) => type === "send")[index]
      ?.raw as { message: { content: { text: string } } } | undefined;
    expect(frame, "one exact submission reaches the broker").toBeDefined();
    const notice = frame!.message.content.text;
    expect(notice, "opaque correlation notice only").toMatch(
      /^pi-mesh-roam-notice:[\da-f-]{36}$/,
    );
    return { noticeId: notice.slice(ROAM_NOTICE_PREFIX.length), frame };
  });
}

function liveSession(id: string): FixtureSession {
  return {
    id,
    name: `session-${id.slice(0, 8)}`,
    endpointEpoch: `epoch-${id}`,
    cwd: `/tmp/work-${id.slice(0, 8)}`,
    model: "test-model",
    pid: 4242,
    startedAt: 1700000000000,
    lastActivity: 1700000001000,
  };
}

/** A JobManager that starts nothing: every send to an unknown job refuses. */
function stubJobs(): JobManager {
  return new JobManager({
    spawnJob: () => ({
      pid: 4242,
      argv: [],
      stdioClosed: true,
      ready: Promise.resolve(),
      command: async () => ({ success: true }),
      close: async () => undefined,
    }),
    logger,
    unacknowledgedTtlMs: 5_000,
  });
}

function sendMessage(skill: string, input: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "message/send",
    params: {
      message: {
        messageId: "message-1",
        role: "ROLE_USER",
        parts: [{ data: { skill, input } }],
      },
    },
  };
}

async function postRpc(
  port: number,
  body: unknown,
  key: Buffer = testKey,
  signer = callerIdentity,
): Promise<{
  status: number;
  parsed: { error?: { code?: number; message?: string }; result?: unknown };
}> {
  const text = JSON.stringify(body);
  const useHeaders = signedHeaders(key, signer, {
    method: "POST",
    path: "/",
    body: text,
    recipientPeerId: testIdentity.peerId,
  });
  const response = await new Promise<{ status: number; body: string }>(
    (resolve, reject) => {
      const client = request(
        {
          host: "127.0.0.1",
          port,
          method: "POST",
          path: "/",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(text),
            "A2A-Version": "1.0",
            ...useHeaders,
          },
        },
        (incoming) => {
          let received = "";
          incoming.setEncoding("utf8");
          incoming.on("data", (chunk: string) => (received += chunk));
          incoming.on("end", () =>
            resolve({ status: incoming.statusCode ?? 0, body: received }),
          );
        },
      );
      client.on("error", reject);
      client.end(text);
    },
  );
  return {
    status: response.status,
    parsed: JSON.parse(response.body) as {
      error?: { code?: number; message?: string };
      result?: unknown;
    },
  };
}

describe("ADR 0023 intercom as a local channel", () => {
  it("accepts secondary presence only over the local signed path and never as a primary job lease", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mesh-second-"));
    const target = liveSession(randomUUID());
    const broker = await startFixtureBroker(dir, { sessions: [target] });
    const presence = new SessionPresence();
    vi.stubEnv("PI_CODING_AGENT_DIR", dir);
    vi.stubEnv("PI_MESH_INTERCOM_SECONDARY_SOCKET", broker.socketPath);
    const intercom = await probeIntercomBrokers();
    const server = createAgentServer({
      host: "127.0.0.1",
      port: 0,
      swarmKey: testKey,
      identity: testIdentity,
      sessionsRoot: dir,
      presence,
      intercom,
    });
    try {
      expect(intercom).toEqual({
        available: false,
        secondarySocketPath: broker.socketPath,
      });
      const { port } = await server.start();
      expect(server.agentCard().skills.map((s) => s.id)).toContain(
        "intercom.list",
      );
      const register = (broker: string, signer = testIdentity) =>
        postRpc(
          port,
          sendMessage("session.presence", {
            action: "register",
            session_id: target.id,
            instance_id: "instance",
            broker,
          }),
          testKey,
          signer,
        );
      expect(
        (await register("secondary", callerIdentity)).parsed.error?.code,
      ).toBe(-32100);
      expect((await register(broker.socketPath)).parsed.error?.code).toBe(
        -32602,
      );
      expect((await register("secondary")).parsed.error).toBeUndefined();
      expect(presence.isActive(target.id)).toBe(false);
      expect(presence.register(target.id, "instance").active).toBe(false);
      expect(presence.renew(target.id, "instance").active).toBe(false);
      presence.withdraw(target.id, "instance");
      const list = await postRpc(port, sendMessage("intercom.list"));
      expect(list.parsed.result).toMatchObject({
        message: {
          parts: [{ data: { result: { sessions: [{ id: target.id }] } } }],
        },
      });
      const denied = await postRpc(
        port,
        sendMessage("intercom.send", { to: target.id, message: "test" }),
      );
      expect(denied.parsed.error?.code).toBe(-32102);
    } finally {
      vi.unstubAllEnvs();
      await server.stop();
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("framing: 4-byte big-endian length + JSON, 1 MiB cap", () => {
    const frame = encodeIntercomFrame({ type: "health", requestId: "r1" });
    const payload = Buffer.from(
      JSON.stringify({ type: "health", requestId: "r1" }),
      "utf8",
    );
    expect(frame.subarray(0, 4).readUInt32BE(0)).toBe(payload.length);
    expect(frame.subarray(4).equals(payload)).toBe(true);
    expect(() =>
      encodeIntercomFrame({
        type: "send",
        blob: "x".repeat(INTERCOM_MAX_FRAME_BYTES),
      }),
    ).toThrow(/exceeds the \d+-byte cap/);
    // Partial reads reassemble: fed one byte at a time, the reader still
    // delivers exactly one message.
    const delivered: unknown[] = [];
    const reader = createIntercomFrameReader(
      (message) => {
        delivered.push(message);
      },
      (error) => {
        throw error;
      },
    );
    for (let offset = 0; offset < frame.length; offset += 1) {
      reader(frame.subarray(offset, offset + 1));
    }
    expect(delivered).toEqual([{ type: "health", requestId: "r1" }]);
    // An over-cap length destroys the frame instead of allocating it.
    const evil = Buffer.alloc(4);
    evil.writeUInt32BE(INTERCOM_MAX_FRAME_BYTES + 1, 0);
    let failed: Error | undefined;
    const guard = createIntercomFrameReader(
      () => {
        throw new Error("over-cap frame must not be delivered");
      },
      (error) => {
        failed = error;
      },
    );
    guard(evil);
    expect(failed?.message).toMatch(/exceeds maximum/);
  });

  it("health probe answers true on a live broker of the pi-intercom v1 family", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const broker = await startFixtureBroker(dir, { sessions: [] });
    try {
      await expect(probeIntercomBroker(broker.socketPath)).resolves.toBe(true);
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("health probe is false for another protocol family, a wrong version, and no socket", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const renamed = await startFixtureBroker(dir, {
      sessions: [],
      healthProtocol: "pi-intercom-next",
    });
    const downgraded = await startFixtureBroker(dir, {
      sessions: [],
      healthVersion: 2,
    });
    try {
      // Compatibility is not called "v1 safe": a health answer from another
      // family proves nothing and must read as absence, never as support.
      await expect(probeIntercomBroker(renamed.socketPath)).resolves.toBe(
        false,
      );
      await expect(probeIntercomBroker(downgraded.socketPath)).resolves.toBe(
        false,
      );
      await expect(
        probeIntercomBroker(join(dir, "no-such-broker.sock")),
      ).resolves.toBe(false);
    } finally {
      await renamed.close();
      await downgraded.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("win32 named pipes are out of scope and refused with a stated reason", async () => {
    expect(() => resolveIntercomSocketPath({}, {}, "/home/u", "win32")).toThrow(
      /Windows.*named-pipe.*out of scope/,
    );
    await expect(
      probeIntercomBroker("/whatever.sock", 50, "win32"),
    ).resolves.toBe(false);
  });

  it("socket path defaults to the agent dir's intercom socket", () => {
    expect(
      resolveIntercomSocketPath(
        {},
        { PI_CODING_AGENT_DIR: "/agent/dir" },
        "/home/u",
        "linux",
      ),
    ).toBe(join("/agent/dir", "intercom", "broker.sock"));
    expect(resolveIntercomSocketPath({}, {}, "/home/u", "linux")).toBe(
      join("/home/u", ".pi", "agent", "intercom", "broker.sock"),
    );
  });

  it("list returns the sessions the broker reports; cwd/name/pid are display data", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const sessions = [
      liveSession("aaaaaaaa-0000-4000-8000-000000000001"),
      liveSession("bbbbbbbb-0000-4000-8000-000000000002"),
    ];
    const broker = await startFixtureBroker(dir, { sessions });
    try {
      const registry = createSkillRegistry({
        intercom: { available: true, socketPath: broker.socketPath },
      });
      const result = (await registry.invoke("intercom.list", {})) as {
        sessions: Record<string, unknown>[];
      };
      expect(result.sessions).toHaveLength(2);
      expect(result.sessions[0]).toMatchObject({
        id: sessions[0]!.id,
        name: sessions[0]!.name,
        cwd: sessions[0]!.cwd,
        model: sessions[0]!.model,
        pid: sessions[0]!.pid,
        started_at: new Date(sessions[0]!.startedAt).toISOString(),
        last_activity: new Date(sessions[0]!.lastActivity).toISOString(),
      });
      // The send-only registration goes first: the fixture destroys a
      // connection that lists before registering, so this passing proves
      // the client registered before it listed.
      expect(broker.received.map((entry) => entry.type)).toEqual([
        "register",
        "list",
      ]);
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("send to an unknown target surfaces E_TARGET_NOT_FOUND, not a generic failure", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const broker = await startFixtureBroker(dir, { sessions: [] });
    try {
      const registry = createSkillRegistry({
        intercom: {
          available: true,
          socketPath: broker.socketPath,
          receiptWaitMs: 50,
        },
      });
      const result = (await registry.invoke("intercom.send", {
        to: "no-such-session",
        message: "hello",
      })) as IntercomSendResult;
      expect(result.delivery).toBe("failed");
      expect(result.code).toBe("E_TARGET_NOT_FOUND");
      expect(result.reason).toBe("Session not found");
      expect(result.injected).toBe(false);
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("delivery reports delivered vs queued in the broker's own words", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const direct = liveSession("aaaaaaaa-0000-4000-8000-000000000001");
    const queued = liveSession("bbbbbbbb-0000-4000-8000-000000000002");
    const broker = await startFixtureBroker(dir, {
      sessions: [direct, queued],
      send: (to, messageId) => ({
        reply:
          to === queued.id
            ? {
                type: "delivered",
                messageId,
                delivery: "queued",
                retryable: false,
                outcomeKnown: true,
              }
            : {
                type: "delivered",
                messageId,
                delivery: "socket_delivered",
                retryable: false,
                outcomeKnown: true,
              },
      }),
    });
    try {
      const registry = createSkillRegistry({
        intercom: {
          available: true,
          socketPath: broker.socketPath,
          receiptWaitMs: 50,
        },
      });
      const socketDelivered = (await registry.invoke("intercom.send", {
        to: direct.id,
        message: "hello",
      })) as IntercomSendResult;
      expect(socketDelivered).toMatchObject({
        delivery: "delivered",
        injected: false,
      });
      expect(socketDelivered).not.toHaveProperty("code");
      const queuedResult = (await registry.invoke("intercom.send", {
        to: queued.id,
        message: "hello",
      })) as IntercomSendResult;
      expect(queuedResult).toMatchObject({
        delivery: "queued",
        injected: false,
      });
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("unknown reads as may-have-arrived, never as failure and never retried blindly", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const target = liveSession("aaaaaaaa-0000-4000-8000-000000000001");
    const broker = await startFixtureBroker(dir, {
      sessions: [target],
      send: (_to, messageId) => ({
        reply: {
          type: "delivery_failed",
          messageId,
          reason: "Receiver did not confirm receipt",
          code: "E_RECEIPT_TIMEOUT",
          delivery: "unknown",
          retryable: true,
          outcomeKnown: false,
        },
      }),
    });
    try {
      const registry = createSkillRegistry({
        intercom: {
          available: true,
          socketPath: broker.socketPath,
          receiptWaitMs: 50,
        },
      });
      const result = (await registry.invoke("intercom.send", {
        to: target.id,
        message: "hello",
      })) as IntercomSendResult;
      expect(result.delivery).toBe("unknown");
      expect(result.code).toBe("E_RECEIPT_TIMEOUT");
      expect(result.injected).toBe(false);
      expect(result.note).toMatch(/may have arrived; do not retry blindly/);
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("injected is set only when a message_receipt with status injected arrives in time", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const target = liveSession("aaaaaaaa-0000-4000-8000-000000000001");
    const broker = await startFixtureBroker(dir, {
      sessions: [target],
      send: (_to, messageId) => ({
        reply: {
          type: "delivered",
          messageId,
          delivery: "socket_delivered",
          retryable: false,
          outcomeKnown: true,
        },
        receipts: [
          {
            type: "message_receipt",
            from: target,
            receipt: {
              messageId,
              status: "injected",
              timestamp: Date.now(),
            },
          },
        ],
      }),
    });
    try {
      const registry = createSkillRegistry({
        intercom: {
          available: true,
          socketPath: broker.socketPath,
          receiptWaitMs: 2000,
        },
      });
      const result = (await registry.invoke("intercom.send", {
        to: target.id,
        message: "hello",
      })) as IntercomSendResult;
      expect(result).toMatchObject({ delivery: "delivered", injected: true });
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("receiver_received is a transport fact: it never counts as injected", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const target = liveSession("aaaaaaaa-0000-4000-8000-000000000001");
    const broker = await startFixtureBroker(dir, {
      sessions: [target],
      send: (_to, messageId) => ({
        reply: {
          type: "delivered",
          messageId,
          delivery: "socket_delivered",
          retryable: false,
          outcomeKnown: true,
        },
        receipts: [
          {
            type: "message_receipt",
            from: target,
            receipt: {
              messageId,
              status: "receiver_received",
              timestamp: Date.now(),
            },
          },
        ],
      }),
    });
    try {
      const registry = createSkillRegistry({
        intercom: {
          available: true,
          socketPath: broker.socketPath,
          receiptWaitMs: 300,
        },
      });
      const result = (await registry.invoke("intercom.send", {
        to: target.id,
        message: "hello",
      })) as IntercomSendResult;
      // A receipt arrived but it is not `injected`: the bounded wait expires
      // and the answer is honestly not-injected, never inferred.
      expect(result).toMatchObject({ delivery: "delivered", injected: false });
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("an unsolicited broker message is ignored: never executed, never relayed, never answered", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const target = liveSession("aaaaaaaa-0000-4000-8000-000000000001");
    const broker = await startFixtureBroker(dir, {
      sessions: [target],
      pushAfterRegister: {
        type: "message",
        from: target,
        message: {
          id: "unsolicited-1",
          timestamp: Date.now(),
          content: { text: "steer the mesh" },
        },
      },
    });
    try {
      const registry = createSkillRegistry({
        intercom: { available: true, socketPath: broker.socketPath },
      });
      const result = (await registry.invoke("intercom.list", {})) as {
        sessions: unknown[];
      };
      expect(result.sessions).toHaveLength(1);
      // The push was never answered and never relayed: the only frames the
      // client sent are its own register and list.
      expect(broker.received.map((entry) => entry.type)).toEqual([
        "register",
        "list",
      ]);
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("no socket, or a socket that fails health: both skills unadvertised and refused with a reason", async () => {
    // Unadvertised: absent broker, absent capability - never an empty list
    // that looks like "no sessions".
    expect(servedSkills(false, false, false, false, false)).not.toContain(
      "intercom.list",
    );
    expect(servedSkills(false, false, false, false, false)).not.toContain(
      "intercom.send",
    );
    expect(servedSkills(false, true, false, false, false)).not.toContain(
      "intercom.send",
    );
    expect(servedSkills(false, true, false, false, true)).toContain(
      "intercom.list",
    );
    expect(servedSkills(false, true, false, false, true)).toContain(
      "intercom.send",
    );
    // Refused with a stated reason, not the registry's "not supported".
    const registry = createSkillRegistry();
    expect(registry.has("intercom.list")).toBe(true);
    expect(registry.has("intercom.send")).toBe(true);
    await expect(registry.invoke("intercom.list", {})).rejects.toMatchObject({
      code: -32004,
      message: expect.stringMatching(/requires the local intercom broker/),
    });
    await expect(
      registry.invoke("intercom.send", { to: "x", message: "hi" }),
    ).rejects.toMatchObject({
      code: -32004,
      message: expect.stringMatching(/requires the local intercom broker/),
    });
    // A socket that speaks another family fails the probe, so the CLI's
    // startup flag stays false and both skills stay unadvertised and refused.
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const impostor = await startFixtureBroker(dir, {
      sessions: [liveSession("aaaaaaaa-0000-4000-8000-000000000001")],
      healthProtocol: "pi-intercom-next",
    });
    try {
      await expect(probeIntercomBroker(impostor.socketPath)).resolves.toBe(
        false,
      );
      const refused = createSkillRegistry({
        intercom: { available: false, socketPath: impostor.socketPath },
      });
      await expect(refused.invoke("intercom.list", {})).rejects.toMatchObject({
        code: -32004,
        message: expect.stringMatching(/requires the local intercom broker/),
      });
    } finally {
      await impostor.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("the classification table owns both skills: exposure and requirement", () => {
    expect(SKILL_CLASSIFICATION["intercom.list"]).toEqual({
      exposure: "peer",
      requires: "intercom",
    });
    expect(SKILL_CLASSIFICATION["intercom.send"]).toEqual({
      exposure: "gated",
      requires: "intercom",
    });
  });

  it("an unpaired caller is refused both skills", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const broker = await startFixtureBroker(dir, { sessions: [] });
    const server = createAgentServer({
      host: "127.0.0.1",
      port: 0,
      swarmKey: testKey,
      identity: testIdentity,
      sessionsRoot: await mkdtemp(join(tmpdir(), "pi-mesh-intercom-sess-")),
      skillRegistry: createSkillRegistry({
        intercom: { available: true, socketPath: broker.socketPath },
      }),
    });
    try {
      const { port } = await server.start();
      for (const skill of ["intercom.list", "intercom.send"] as const) {
        const input =
          skill === "intercom.list" ? {} : { to: "x", message: "hi" };
        const { parsed } = await postRpc(
          port,
          sendMessage(skill, input),
          wrongKey,
        );
        expect(parsed.error?.code).toBe(-32100);
      }
    } finally {
      await server.stop();
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("intercom.send is refused without the execution grant and accepted with it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const target = liveSession("aaaaaaaa-0000-4000-8000-000000000001");
    const broker = await startFixtureBroker(dir, { sessions: [target] });
    const sessionsRoot = await mkdtemp(
      join(tmpdir(), "pi-mesh-intercom-sess-"),
    );
    const intercom = {
      available: true,
      socketPath: broker.socketPath,
      receiptWaitMs: 50,
    };
    // M1.3 slice 3: a remote intercom.send target must hold an active Pi
    // session presence lease whose exact id matches the broker session id.
    const presence = new SessionPresence();
    presence.register(target.id, "intercom-test-instance");
    const openRegistry = (): ReturnType<typeof createSkillRegistry> =>
      createSkillRegistry({ intercom, presence });
    try {
      // Gate closed: the same -32102 as steer, from the one shared gate -
      // and no call reaches the handler.
      const denied = createAgentServer({
        host: "127.0.0.1",
        port: 0,
        swarmKey: testKey,
        identity: testIdentity,
        sessionsRoot,
        skillRegistry: openRegistry(),
        intercom,
      });
      const deniedAddress = await denied.start();
      try {
        const send = await postRpc(
          deniedAddress.port,
          sendMessage("intercom.send", { to: target.id, message: "hi" }),
        );
        expect(send.parsed.error?.code).toBe(-32102);
        const steer = await postRpc(
          deniedAddress.port,
          sendMessage("session.steer", { job_id: "j", message: "hi" }),
        );
        expect(steer.parsed.error?.code).toBe(-32102);
        // advertised nowhere while the gate is closed
        const card = (await (
          await fetch(
            `http://127.0.0.1:${deniedAddress.port}/.well-known/agent-card.json`,
          )
        ).json()) as { skills: Array<{ id: string }> };
        expect(card.skills.map((skill) => skill.id)).not.toContain(
          "intercom.send",
        );
      } finally {
        await denied.stop();
      }
      // Gate open: accepted, and the result is the broker's own vocabulary.
      const allowed = createAgentServer({
        host: "127.0.0.1",
        port: 0,
        swarmKey: testKey,
        identity: testIdentity,
        sessionsRoot,
        skillRegistry: openRegistry(),
        intercom,
        presence,
        spawnPolicy: {
          allows: () => true,
          enabled: true,
          source: "cli" as const,
        },
      });
      const allowedAddress = await allowed.start();
      try {
        const { parsed } = await postRpc(
          allowedAddress.port,
          sendMessage("intercom.send", { to: target.id, message: "hi" }),
        );
        expect(parsed.error).toBeUndefined();
        const result = (
          parsed.result as {
            message: { parts: Array<{ data: { result: IntercomSendResult } }> };
          }
        ).message.parts[0]!.data.result;
        expect(result).toMatchObject({
          delivery: "delivered",
          injected: false,
        });
        const card = (await (
          await fetch(
            `http://127.0.0.1:${allowedAddress.port}/.well-known/agent-card.json`,
          )
        ).json()) as { skills: Array<{ id: string }> };
        expect(card.skills.map((skill) => skill.id)).toContain("intercom.send");
        expect(card.skills.map((skill) => skill.id)).toContain("intercom.list");
      } finally {
        await allowed.stop();
      }
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("negative control: a session the mesh did not spawn refuses steer but accepts intercom.send", async () => {
    // The mesh never started this session - it is live only on the broker,
    // like a Pi TUI the operator opened by hand. session.steer must refuse
    // (it steers only mesh jobs); intercom.send reaches it (it messages a
    // live session). That asymmetry is the ADR's negative control.
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-intercom-"));
    const foreign = liveSession("ffffffff-0000-4000-8000-000000000003");
    const broker = await startFixtureBroker(dir, { sessions: [foreign] });
    try {
      const registry = createSkillRegistry({
        jobs: stubJobs(),
        intercom: {
          available: true,
          socketPath: broker.socketPath,
          receiptWaitMs: 50,
        },
      });
      await expect(
        registry.invoke("session.steer", {
          job_id: "mesh-never-started-this",
          message: "hi",
        }),
      ).rejects.toMatchObject({ code: -32103 });
      const result = (await registry.invoke("intercom.send", {
        to: foreign.id,
        message: "hello from the mesh",
      })) as IntercomSendResult;
      expect(result).toMatchObject({ delivery: "delivered", injected: false });
    } finally {
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([true, false])(
    "handles M6 exact live-only chat (broker support: %s)",
    async (exactFeature) => {
      const dir = await mkdtemp(join(tmpdir(), "m6-exact-"));
      const target = liveSession(randomUUID());
      const vanished = liveSession(randomUUID());
      const missing = randomUUID();
      const decoy = { ...liveSession(randomUUID()), name: missing };
      const lost = liveSession(randomUUID());
      const broker = await startFixtureBroker(dir, {
        sessions: [target, vanished, decoy, lost],
        exactFeature,
        disconnectOnSend: vanished.id,
        dropReplyFor: lost.id,
      });
      try {
        const presence = new SessionPresence();
        const lease = randomUUID();
        for (const session of [target, vanished, decoy, lost])
          presence.register(session.id, lease);
        let allowed = true;
        const server = createAgentServer({
          host: "127.0.0.1",
          port: 0,
          identity: testIdentity,
          swarmKey: testKey,
          intercom: {
            available: true,
            socketPath: broker.socketPath,
            receiptWaitMs: 20,
          },
          presence,
          spawnPolicy: { allows: () => allowed, enabled: true, source: "cli" },
        });
        const { port } = await server.start();
        try {
          const send = async (id: string) =>
            (
              await postRpc(
                port,
                sendMessage("intercom.send", {
                  target_id: id,
                  message: "M6 test chat",
                }),
              )
            ).parsed;
          if (!exactFeature) {
            await expect(send(target.id)).resolves.toMatchObject({
              error: {
                code: -32004,
                message: expect.stringContaining("exact-send-v1"),
              },
            });
            expect(
              broker.received.filter(({ type }) => type === "send"),
              "unknown broker must not receive an exact send",
            ).toHaveLength(0);
            return;
          }
          const speak = (response: Awaited<ReturnType<typeof send>>) =>
            (
              response.result as
                | {
                    message?: {
                      parts: Array<{ data: { result: IntercomSendResult } }>;
                    };
                  }
                | undefined
            )?.message?.parts[0]?.data.result;
          expect(
            speak(await send(target.id)),
            "positive control: exact id receives chat",
          ).toMatchObject({ delivery: "delivered" });
          expect(
            await send(missing),
            "same-name decoy never matches a missing exact id",
          ).toMatchObject({ error: { code: -32101 } });
          allowed = false;
          expect(
            await send(target.id),
            "exact chat still requires the execution grant",
          ).toMatchObject({ error: { code: -32102 } });
          allowed = true;
          presence.withdraw(target.id, lease);
          expect(
            await send(target.id),
            "withdrawn exact endpoint is refused",
          ).toMatchObject({ error: { code: -32101 } });
          expect(
            speak(await send(vanished.id)),
            "disconnect after selection must fail without queuing a mailbox message",
          ).toMatchObject({ delivery: "failed", code: "E_TARGET_NOT_FOUND" });
          expect(
            speak(await send(lost.id)),
            "a lost broker reply is unknown, not a refusal",
          ).toMatchObject({ delivery: "unknown", injected: false });
          expect(
            broker.received.filter(({ type }) => type === "send"),
            "only the live, raced and unanswered exact sends reach the broker, once each",
          ).toHaveLength(3);
        } finally {
          await server.stop();
        }
      } finally {
        await broker.close();
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  it("returns only the local authoritative receipt over restricted mTLS, even if the broker reply is lost", async () => {
    const dir = await mkdtemp(join(tmpdir(), "m6-tls-intercom-"));
    const target = {
      ...liveSession(`${ROAM_ENDPOINT_PREFIX}${randomUUID()}`),
      endpointEpoch: randomUUID(),
    };
    const terminal = {
      ...liveSession(randomUUID()),
      endpointEpoch: randomUUID(),
    };
    const broker = await startFixtureBroker(dir, {
      sessions: [target, terminal],
      exactFeature: true,
      dropReplyFor: target.id,
    });
    const captures = () =>
      broker.received.filter(({ type }) => type === "send");
    let server: ReturnType<typeof createAgentServer> | undefined;
    try {
      const port = await tempLoopbackPort();
      const { agent, client, ca } = await makeRoamPki(dir);
      const listen = { host: loopback, port };
      const roamTls = await loadRoamTlsConfig(
        await writeRoamConfig(dir, "client", {
          peers: [
            {
              id: testIdentity.peerId,
              ...listen,
              fingerprint256: agent.fingerprint256,
            },
          ],
        }),
      );
      const peer = resolveRoamTlsPeer(
        [
          {
            id: testIdentity.peerId,
            serviceType: "mesh",
            expiresAt: Date.now() + 30_000,
          },
        ],
        testIdentity.peerId,
        roamTls,
      )!;
      const opts = { identity: callerIdentity, swarmKey: testKey, roamTls };
      const observerPort = await tempLoopbackPort();
      const observerTls = await loadRoamTlsConfig(
        await writeRoamConfig(
          dir,
          "client",
          {
            peers: [
              {
                id: testIdentity.peerId,
                host: loopback,
                port: observerPort,
                fingerprint256: agent.fingerprint256,
              },
            ],
          },
          "observer-client.json",
        ),
      );
      const observer = resolveRoamTlsPeer(
        [
          {
            id: testIdentity.peerId,
            serviceType: "mesh",
            expiresAt: Date.now() + 30000,
          },
        ],
        testIdentity.peerId,
        observerTls,
      )!;
      const watchOpts = { ...opts, roamTls: observerTls };
      let allowed = false;
      server = createAgentServer({
        host: loopback,
        port: 0,
        swarmKey: testKey,
        identity: testIdentity,
        controlCredentials: [],
        intercom: { secondarySocketPath: broker.socketPath, receiptWaitMs: 1 },
        spawnPolicy: { enabled: true, source: "cli", allows: () => allowed },
        roamObserverTls: await loadRoamTlsConfig(
          await writeRoamConfig(
            dir,
            "agent",
            {
              listen: { host: loopback, port: observerPort },
              peers: [
                {
                  id: callerIdentity.peerId,
                  host: loopback,
                  port: observerPort,
                  fingerprint256: client.fingerprint256,
                },
              ],
            },
            "observer-agent.json",
          ),
        ),
        roamTls: await loadRoamTlsConfig(
          await writeRoamConfig(dir, "agent", {
            listen,
            peers: [
              {
                id: callerIdentity.peerId,
                ...listen,
                fingerprint256: client.fingerprint256,
              },
            ],
          }),
        ),
      });
      const httpPort = (await server.start()).port;
      await expect(handshake(peer, opts)).resolves.toBe(testIdentity.peerId);
      const local = (skill: string, input: Record<string, unknown>) =>
        postRpc(httpPort, sendMessage(skill, input), testKey, testIdentity);
      const remote = (skill: string, input: unknown) =>
        sendSkill(peer, skill, input, opts);
      const remoteWithLocalIdentity = (
        skill: string,
        input: Record<string, unknown>,
      ) => {
        const request = sendMessage(skill, input);
        return tlsJson(
          port,
          { ca, cert: client.cert, key: client.key },
          "/",
          request,
          {
            ...signedHeaders(testKey, testIdentity, {
              method: "POST",
              path: "/",
              body: JSON.stringify(request),
              recipientPeerId: testIdentity.peerId,
            }),
            "A2A-Version": "1.0",
            "X-Forwarded-For": loopback,
            "X-Forwarded-Proto": "https",
          },
        );
      };
      const instanceId = randomUUID();
      const sessionId = randomUUID();
      const registration = {
        action: "register",
        session_id: target.id,
        instance_id: instanceId,
        broker: "secondary",
        roam: { session_id: sessionId, endpoint_epoch: target.endpointEpoch },
      };
      await expect(
        remoteWithLocalIdentity("session.presence", registration),
        "the local swarm ID cannot register from a different certificate even on loopback",
      ).resolves.toMatchObject({ body: { id: null, error: { code: -32100 } } });
      await expect(
        remote("session.presence", registration),
        "an approved remote identity cannot register",
      ).rejects.toThrow(/not allowed on the remote Roam TLS binding/);
      expect(await remote("intercom.list", {})).toEqual({ sessions: [] });
      expect(
        (await local("session.presence", registration)).parsed,
        "the ordinary signed local path registers the same export",
      ).toMatchObject({
        result: {
          message: { parts: [{ data: { result: { active: true } } }] },
        },
      });
      await expect(
        remote("intercom.list", {}),
        "confidential list sees the registered Roam session",
      ).resolves.toMatchObject({
        sessions: [{ id: target.id, roam_session_id: sessionId }],
      });
      await handshake(observer, watchOpts);
      const observe = () => sendSkill(observer, "roam.observe", {}, watchOpts);
      expect(await observe(), "ordinary chat export is not a report").toEqual({
        observations: [],
      });
      const publication = {
        endpoint_id: target.id,
        instance_id: instanceId,
        report: {
          main: "1",
          worker: "running",
          runs: [{ id: "1", state: "idle", activity: 123, started: 0 }],
        },
      };
      await expect(
        remote("roam.observe", { _observer: true }),
        "M6 is never an observer",
      ).rejects.toMatchObject({ code: -32100 });
      expect(
        (await local("roam.observe", { _observer: true })).parsed.error,
        "loopback never confers observer identity",
      ).toMatchObject({ code: -32100 });
      for (const [skill, data] of [
        ["roam.report", publication],
        ["intercom.list", {}],
        ["intercom.send", { target_id: target.id, message: "forbidden" }],
        ["process.stop", { job_id: randomUUID() }],
      ] as const)
        await expect(
          sendSkill(observer, skill, data, watchOpts),
          `observer cannot invoke ${skill}`,
        ).rejects.toThrow(/not allowed on the remote Roam TLS binding/);
      expect(
        (
          await local("roam.report", {
            ...publication,
            instance_id: randomUUID(),
          })
        ).parsed.error,
        "wrong export instance cannot publish",
      ).toMatchObject({ code: -32101 });
      expect(
        (await local("roam.report", publication)).parsed.error,
        "local owner proof publishes",
      ).toBeUndefined();
      expect(
        await observe(),
        "pinned observer sees only shared report",
      ).toMatchObject({
        observations: [
          {
            endpoint: target.id,
            session: sessionId,
            report: publication.report,
          },
        ],
      });
      const timed = () =>
        sendSkill(observer, "roam.observe", { version: 2 }, watchOpts);
      expect(
        await timed(),
        "legacy publication has no source timestamp",
      ).toEqual({
        version: 2,
        observations: [
          {
            endpoint: target.id,
            session: sessionId,
            ageMs: expect.any(Number),
            report: publication.report,
          },
        ],
      });
      expect(
        (await local("roam.report", { ...publication, observedAt: 1000 }))
          .parsed.error,
      ).toBeUndefined();
      expect(
        await timed(),
        "explicit v2 receives the source timestamp",
      ).toMatchObject({
        version: 2,
        observations: [{ observedAt: 1000, report: publication.report }],
      });
      expect(
        await observe(),
        "v1 has no extra fields after v2 publication",
      ).toEqual({
        observations: [
          {
            endpoint: target.id,
            session: sessionId,
            ageMs: expect.any(Number),
            report: publication.report,
          },
        ],
      });
      expect(
        server.agentCard().skills.filter((x) => x.id.startsWith("roam.")),
        "no observer capabilities on LAN",
      ).toEqual([]);
      const destination = ROAM_ENDPOINT_PREFIX + randomUUID();
      const address = {
        endpoint_id: target.id,
        instance_id: instanceId,
        peer_id: callerIdentity.peerId,
        destination,
      };
      await expect(
        remote("intercom.return", address),
        "return addresses cannot be minted on the remote binding",
      ).rejects.toThrow(/not allowed on the remote Roam TLS binding/);
      const issued = (await local("intercom.return", address)).parsed;
      expect(
        issued,
        "authenticated current export can mint an address",
      ).toMatchObject({
        result: {
          message: {
            parts: [
              { data: { result: { return_ticket: expect.any(String) } } },
            ],
          },
        },
      });
      const ticket = (
        issued.result as {
          message: { parts: [{ data: { result: { return_ticket: string } } }] };
        }
      ).message.parts[0].data.result.return_ticket;
      const query = { return_ticket: ticket, responding_endpoint: destination };
      expect(
        (await local("intercom.list", { ...query, _roamRemoteTls: true }))
          .parsed.error,
        "loopback cannot claim a pinned reverse connection",
      ).toMatchObject({ code: -32100 });
      await expect(
        remote("intercom.list", query),
        "verified reverse list returns exactly one live source",
      ).resolves.toMatchObject({
        return_verified: true,
        sessions: [{ id: target.id, roam_session_id: sessionId }],
      });
      await expect(
        remote("intercom.send", {
          target_id: target.id,
          message: "no grant",
          in_reply_to: ticket,
          responding_endpoint: destination,
        }),
        "a return address is not a reverse execution grant",
      ).rejects.toMatchObject({ code: -32102 });
      const input = {
        target_id: target.id,
        message: "only in the local claim",
      };
      await expect(
        remote("intercom.send", input),
        "TLS does not open the execution gate",
      ).rejects.toMatchObject({ code: -32102 });
      expect(
        (
          await local("session.presence", {
            action: "register",
            session_id: terminal.id,
            instance_id: randomUUID(),
            broker: "secondary",
          })
        ).parsed.error,
        "terminal destination is registered independently of Roam",
      ).toBeUndefined();
      const terminalInput = {
        target_id: terminal.id,
        message: "terminal text",
      };
      expect(
        await refusal(remote("intercom.send", terminalInput)),
        "the shared execution gate denies an exact terminal send without a Roam admission check",
      ).toMatchObject({ code: -32102 });
      allowed = true;
      expect(
        await refusal(
          remote("intercom.send", {
            to: terminal.id,
            message: terminalInput.message,
          }),
        ),
        "the remote binding denies a working terminal-style selector before dispatch",
      ).toMatchObject({
        message: expect.stringMatching(
          /not allowed on the remote Roam TLS binding/,
        ),
      });
      await expect(
        remote("intercom.send", { ...input, to: target.id }),
        "the remote binding rejects mixed selectors",
      ).rejects.toThrow(/not allowed on the remote Roam TLS binding/);
      expect(captures(), "denied attempts submit nothing").toHaveLength(0);
      const exactSend = remote("intercom.send", input);
      void exactSend.catch(() => undefined); // Teardown may close the socket after an earlier failed assertion.
      const { noticeId } = await observeRoamNotice(broker, 0);
      const claim = {
        notice_id: noticeId,
        endpoint_id: target.id,
        instance_id: instanceId,
      };
      await expect(
        remoteWithLocalIdentity("intercom.claim", claim),
        "the same signed local claim cannot cross the remote loopback binding",
      ).resolves.toMatchObject({ body: { id: null, error: { code: -32100 } } });
      await expect(
        remote("intercom.claim", claim),
        "an approved remote identity cannot claim",
      ).rejects.toThrow(/not allowed on the remote Roam TLS binding/);
      const claimed = (
        await local("intercom.claim", { ...claim, want_ack: true })
      ).parsed;
      expect(
        claimed,
        "the ordinary signed local claim consumes that still-live admission",
      ).toMatchObject({
        result: {
          message: {
            parts: [
              {
                data: {
                  result: {
                    session_id: sessionId,
                    text: input.message,
                    sender: { kind: "peer", id: callerIdentity.peerId },
                    ack_token: expect.stringMatching(/^[\da-f-]{36}$/),
                  },
                },
              },
            ],
          },
        },
      });
      const ack = {
        ...claim,
        ack_token: (
          claimed.result as {
            message: { parts: [{ data: { result: { ack_token: string } } }] };
          }
        ).message.parts[0].data.result.ack_token,
      };
      await expect(
        remoteWithLocalIdentity("intercom.ack", ack),
        "a signed local ID cannot ack via the remote loopback binding",
      ).resolves.toMatchObject({ body: { id: null, error: { code: -32100 } } });
      await expect(
        remote("intercom.ack", ack),
        "the remote allowlist denies even a valid token from an approved peer",
      ).rejects.toThrow(/not allowed on the remote Roam TLS binding/);
      expect(
        (await local("intercom.ack", ack)).parsed,
        "authenticated local ack succeeds with the very same capability",
      ).toMatchObject({
        result: {
          message: { parts: [{ data: { result: { accepted: true } } }] },
        },
      });
      await expect(
        exactSend,
        "remote sender gets only its own acceptance, no token or model receipt",
      ).resolves.toEqual({
        delivery: "accepted",
        injected: false,
      });
      await remote("intercom.send", terminalInput);
      expect(
        captures(),
        "the same exact terminal send succeeds when its grant opens",
      ).toHaveLength(2);
    } finally {
      await server?.stop();
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("admits a Roam notice only through the live original grant and consumes it atomically", async () => {
    const dir = await mkdtemp(join(tmpdir(), "m6-claims-"));
    const target = {
      ...liveSession(`${ROAM_ENDPOINT_PREFIX}${randomUUID()}`),
      endpointEpoch: randomUUID(),
      name: "Roam session",
    };
    const broker = await startFixtureBroker(dir, {
      sessions: [target],
      exactFeature: true,
      send: (_target, messageId) => ({
        reply: { type: "delivered", delivery: "socket_delivered", messageId },
        receipts: [
          {
            type: "message_receipt",
            receipt: { status: "injected", messageId },
          },
        ],
      }),
    });
    const sessionId = randomUUID();
    const instanceId = randomUUID();
    const text = "Only the admitted destination may receive this text.";
    const paired = { peerId: randomUUID(), name: "Pair" };
    let originalAllowed = true;
    const server = createAgentServer({
      host: "127.0.0.1",
      port: 0,
      identity: testIdentity,
      swarmKey: testKey,
      intercom: { secondarySocketPath: broker.socketPath, receiptWaitMs: 1 },
      spawnPolicy: {
        allows: (peerId) => peerId !== callerIdentity.peerId || originalAllowed,
        enabled: true,
        source: "cli",
      },
      controlCredentials: [
        {
          controlId: paired.peerId,
          credential: wrongKey.toString("base64"),
          pairedAt: new Date().toISOString(),
        },
      ],
    });
    try {
      const { port } = await server.start();
      const rpc = (
        skill: string,
        input: Record<string, unknown>,
        who = testIdentity,
        key = testKey,
      ) => postRpc(port, sendMessage(skill, input), key, who);
      const result = (reply: Awaited<ReturnType<typeof rpc>>) =>
        (
          reply.parsed.result as
            | { message?: { parts: Array<{ data: { result: unknown } }> } }
            | undefined
        )?.message?.parts[0]?.data.result;
      const set = (action: string, epoch = target.endpointEpoch) =>
        rpc("session.presence", {
          action,
          session_id: target.id,
          instance_id: instanceId,
          broker: "secondary",
          roam: { session_id: sessionId, endpoint_epoch: epoch },
        });
      let attempt = 0;
      const send = async () => {
        const answer = rpc(
          "intercom.send",
          {
            target_id: target.id,
            message: text,
            sender: "caller metadata is not authority",
          },
          callerIdentity,
        );
        void answer.catch(() => undefined); // The original promise is still asserted below.
        const { noticeId, frame } = await observeRoamNotice(broker, attempt++);
        expect(
          JSON.stringify(frame),
          "broker frame exposes neither real text, export proof nor author",
        ).not.toMatch(
          new RegExp(`${text}|${instanceId}|${callerIdentity.peerId}`),
        );
        return { noticeId, answer };
      };
      const expectUnknown = async (answer: ReturnType<typeof rpc>) =>
        expect(
          result(await answer),
          "legacy claims do not create an authoritative receipt",
        ).toMatchObject({
          delivery: "unknown",
          injected: false,
        });
      const claim = (
        id: string,
        proof = instanceId,
        who = testIdentity,
        key = testKey,
      ) =>
        rpc(
          "intercom.claim",
          { notice_id: id, endpoint_id: target.id, instance_id: proof },
          who,
          key,
        );
      expect(result(await set("register"))).toEqual({ active: true });
      expect(server.agentCard().skills.map(({ id }) => id)).not.toContain(
        "intercom.claim",
      );
      expect(
        server.agentCard().skills.map(({ id }) => id),
        "ack is not advertised in the agent card",
      ).not.toContain("intercom.ack");
      expect(
        servedSkills(false, true, false, false, true),
        "ack is not a LAN capability",
      ).not.toContain("intercom.ack");
      expect(
        result(await rpc("intercom.list", {}, callerIdentity)),
      ).toMatchObject({
        sessions: [{ id: target.id, roam_session_id: sessionId }],
      });
      expect(
        (
          await rpc(
            "intercom.send",
            { to: target.name, message: text },
            callerIdentity,
          )
        ).parsed.error?.code,
      ).toBe(-32101);
      expect(
        broker.received.filter(({ type }) => type === "send"),
        "legacy alias submits no plaintext to Roam",
      ).toHaveLength(0);
      const { noticeId: once, answer: legacyAnswer } = await send();
      const unsigned = await fetch(`http://127.0.0.1:${port}/`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "A2A-Version": "1.0" },
        body: JSON.stringify(
          sendMessage("intercom.claim", {
            notice_id: once,
            endpoint_id: target.id,
            instance_id: instanceId,
          }),
        ),
      });
      expect(
        await unsigned.json(),
        "an unsigned loopback claim cannot release the stored input",
      ).toMatchObject({ error: { code: -32100 } });
      const claimInput = {
        notice_id: once,
        endpoint_id: target.id,
        instance_id: instanceId,
      };
      expect(
        (await rpc("intercom.claim", { ...claimInput, _presenceLocal: true }))
          .parsed.error?.code,
      ).toBe(-32602);
      // Exercise dispatch after authentication without opening a LAN listener.
      const dispatch = server as unknown as {
        call(
          request: unknown,
          principal: Principal,
          input: IncomingMessage,
        ): Promise<unknown>;
      };
      const plaintext = {
        socket: { remoteAddress: "192.0.2.2" },
        headers: { "x-forwarded-for": "127.0.0.1" },
      } as unknown as IncomingMessage;
      await expect(
        dispatch.call(
          sendMessage("intercom.claim", claimInput),
          { kind: "peer", id: testIdentity.peerId },
          plaintext,
        ),
        "a forwarded loopback header cannot override the simulated remote TCP socket",
      ).rejects.toMatchObject({ code: -32100 });
      const peer: Principal = { kind: "peer", id: callerIdentity.peerId };
      const brokerSubmissions = () =>
        broker.received.filter(({ type }) => type === "send");
      const before = brokerSubmissions().length;
      await expect(
        dispatch.call(sendMessage("intercom.list"), peer, plaintext),
        "authenticated plaintext LAN caller cannot discover Roam exports",
      ).resolves.toMatchObject({
        message: { parts: [{ data: { result: { sessions: [] } } }] },
      });
      const plaintextSend = await dispatch
        .call(
          sendMessage("intercom.send", { target_id: target.id, message: text }),
          peer,
          plaintext,
        )
        .then(
          () => undefined,
          (error: { code?: number }) => error.code,
        );
      expect(
        plaintextSend,
        "authenticated plaintext LAN caller cannot send to a live Roam export",
      ).toBe(-32101);
      expect(
        brokerSubmissions(),
        "plaintext denial submits nothing to the broker",
      ).toHaveLength(before);
      expect(
        (await claim(once, randomUUID())).parsed.error?.code,
        "the notice alone is not the registration proof",
      ).toBe(-32101);
      expect(
        (await claim(once, instanceId, callerIdentity)).parsed.error?.code,
      ).toBe(-32100);
      expect(
        (await claim(once, instanceId, paired, wrongKey)).parsed.error?.code,
      ).toBe(-32100);
      const winning = (await Promise.all([claim(once), claim(once)]))
        .map(result)
        .filter((value) => value !== undefined);
      expect(
        winning,
        "concurrent claims consume exactly one admission and return only the agent's text and author",
      ).toEqual([
        {
          session_id: sessionId,
          text,
          sender: { kind: "peer", id: callerIdentity.peerId },
        },
      ]);
      await expectUnknown(legacyAnswer);
      const { noticeId: revoked, answer: revokedAnswer } = await send();
      originalAllowed = false;
      expect(
        (await claim(revoked)).parsed.error?.code,
        "revoked original grant refuses claim even though local claimant has a grant",
      ).toBe(-32102);
      await expectUnknown(revokedAnswer);
      originalAllowed = true;
      expect(
        (await claim(revoked)).parsed.error?.code,
        "restoring the grant does not restore the denied admission",
      ).toBe(-32101);
      const { noticeId: withdrawn, answer: withdrawnAnswer } = await send();
      await set("withdraw");
      await expectUnknown(withdrawnAnswer);
      expect(
        (await claim(withdrawn)).parsed.error?.code,
        "withdrawal invalidates the outstanding notice",
      ).toBe(-32101);
      expect(result(await rpc("intercom.list", {}, callerIdentity))).toEqual({
        sessions: [],
      });
      const { noticeId: rebound, answer: reboundAnswer } = await (async () => {
        await set("register");
        return send();
      })();
      const previousEpoch = target.endpointEpoch;
      target.endpointEpoch = randomUUID();
      expect(
        (await claim(rebound)).parsed.error?.code,
        "a reconnected broker endpoint cannot claim the old admission",
      ).toBe(-32101);
      await expectUnknown(reboundAnswer);
      await set("withdraw", previousEpoch);
      expect(
        result(await set("register")),
        "new epoch gets a current positive-control export",
      ).toEqual({ active: true });
      const beginProof = async () => {
        const { noticeId, answer } = await send();
        const input = { ...claimInput, notice_id: noticeId };
        expect(
          (await rpc("intercom.claim", { ...input, want_ack: "true" })).parsed
            .error?.code,
        ).toBe(-32602);
        const claimed = result(
          await rpc("intercom.claim", { ...input, want_ack: true }),
        ) as { ack_token?: string };
        expect(
          claimed.ack_token,
          "the local claimant receives one token",
        ).toMatch(/^[\da-f-]{36}$/);
        expect(
          JSON.stringify(brokerSubmissions()),
          "the broker never sees an ack capability",
        ).not.toContain(claimed.ack_token);
        return { input: { ...input, ack_token: claimed.ack_token }, answer };
      };
      const proof = await beginProof();
      const unsignedAck = await fetch(`http://127.0.0.1:${port}/`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "A2A-Version": "1.0" },
        body: JSON.stringify(sendMessage("intercom.ack", proof.input)),
      });
      expect(
        await unsignedAck.json(),
        "unsigned ack cannot record even a valid capability",
      ).toMatchObject({ error: { code: -32100 } });
      expect(
        await refusal(
          dispatch.call(
            sendMessage("intercom.ack", proof.input),
            { kind: "peer", id: testIdentity.peerId },
            plaintext,
          ),
        ),
        "forwarding headers cannot make an ack local",
      ).toMatchObject({ code: -32100 });
      expect(
        (await rpc("intercom.ack", proof.input, callerIdentity)).parsed.error
          ?.code,
        "another swarm member on loopback cannot ack",
      ).toBe(-32100);
      expect(
        (await rpc("intercom.ack", proof.input, paired, wrongKey)).parsed.error
          ?.code,
        "paired callers cannot ack",
      ).toBe(-32100);
      expect(
        (await rpc("intercom.ack", { ...proof.input, _presenceLocal: true }))
          .parsed.error?.code,
        "reserved metadata is rejected",
      ).toBe(-32602);
      expect(
        result(await proof.answer),
        "even a broker injected receipt does not count without a local ack",
      ).toMatchObject({ delivery: "unknown", injected: false });
      expect(
        (await rpc("intercom.ack", proof.input)).parsed.error?.code,
        "a previously valid capability cannot ack after sender timeout",
      ).toBe(-32101);
      const fresh = await beginProof();
      expect(
        result(await rpc("intercom.ack", fresh.input)),
        "fresh authenticated loopback proof is the positive control",
      ).toEqual({ accepted: true });
      expect(result(await fresh.answer)).toEqual({
        delivery: "accepted",
        injected: false,
      });
      expect(
        brokerSubmissions(),
        "one notice per attempt: no ack or timeout submits another send",
      ).toHaveLength(attempt);
    } finally {
      await server.stop();
      await broker.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reserves a withdrawn Roam address across brokers, even under a legacy primary lease", async () => {
    const dir = await mkdtemp(join(tmpdir(), "m6-namespace-"));
    const target = {
      ...liveSession(`${ROAM_ENDPOINT_PREFIX}${randomUUID()}`),
      endpointEpoch: randomUUID(),
    };
    const secondaryLive = [target];
    const primaryLive: FixtureSession[] = [];
    const primary = await startFixtureBroker(dir, {
      sessions: primaryLive,
      exactFeature: true,
    });
    const secondary = await startFixtureBroker(dir, {
      sessions: secondaryLive,
      exactFeature: true,
    });
    const presence = new SessionPresence();
    const server = createAgentServer({
      host: "127.0.0.1",
      port: 0,
      identity: testIdentity,
      swarmKey: testKey,
      presence,
      intercom: {
        available: true,
        socketPath: primary.socketPath,
        secondarySocketPath: secondary.socketPath,
      },
      spawnPolicy: { allows: () => true, enabled: true, source: "cli" },
    });
    try {
      const { port } = await server.start();
      const rpc = (
        skill: string,
        input: Record<string, unknown> = {},
        who = callerIdentity,
      ) => postRpc(port, sendMessage(skill, input), testKey, who);
      const exportLease = {
        session_id: target.id,
        instance_id: randomUUID(),
        broker: "secondary",
        roam: {
          session_id: randomUUID(),
          endpoint_epoch: target.endpointEpoch,
        },
      };
      expect(
        (
          await rpc(
            "session.presence",
            { action: "register", ...exportLease },
            testIdentity,
          )
        ).parsed.error,
      ).toBeUndefined();
      expect((await rpc("intercom.list")).parsed.result).toMatchObject({
        message: {
          parts: [
            {
              data: {
                result: {
                  sessions: [
                    {
                      id: target.id,
                      roam_session_id: exportLease.roam.session_id,
                    },
                  ],
                },
              },
            },
          ],
        },
      });
      expect(
        (
          await rpc(
            "session.presence",
            { action: "withdraw", ...exportLease },
            testIdentity,
          )
        ).parsed.error,
      ).toBeUndefined();
      secondaryLive.pop();
      primaryLive.push(target);
      for (const action of ["register", "renew", "withdraw"]) {
        expect(
          (
            await rpc(
              "session.presence",
              { action, session_id: target.id, instance_id: "old-primary" },
              testIdentity,
            )
          ).parsed.error?.code,
          `primary presence ${action} refuses a reserved Roam address`,
        ).toBe(-32602);
      }
      // Seed past the wire check: listing/routing must still fail closed if a
      // legacy primary lease exists and the broker reuses the departed address.
      expect(presence.register(target.id, "old-primary").active).toBe(true);
      expect(
        (await rpc("intercom.list")).parsed.result,
        "primary cannot list a reserved Roam address under a legacy lease",
      ).toMatchObject({
        message: { parts: [{ data: { result: { sessions: [] } } }] },
      });
      const message = "private mesh text";
      expect(
        (await rpc("intercom.send", { target_id: target.id, message })).parsed
          .error?.code,
        "exact stale Roam address cannot submit plaintext to primary",
      ).toBe(-32101);
      expect(
        (await rpc("intercom.send", { to: target.name, message })).parsed.error
          ?.code,
        "legacy alias cannot submit plaintext to a reserved primary endpoint",
      ).toBe(-32101);
      primaryLive.pop();
      const decoy = { ...liveSession(randomUUID()), name: target.id };
      primaryLive.push(decoy);
      expect(presence.register(decoy.id, "decoy").active).toBe(true);
      expect(
        (await rpc("intercom.send", { to: target.id, message })).parsed.error
          ?.code,
        "reserved address cannot fall back to an ordinary endpoint with that name",
      ).toBe(-32101);
      expect(
        primary.received.filter(({ type }) => type === "send"),
        "all stale target refusals precede broker submission",
      ).toHaveLength(0);
      expect(
        (
          await rpc("intercom.send", {
            target_id: decoy.id,
            message: "ordinary positive control",
          })
        ).parsed.error,
      ).toBeUndefined();
      expect(
        primary.received.filter(({ type }) => type === "send"),
        "ordinary primary exact delivery still submits",
      ).toHaveLength(1);
    } finally {
      await server.stop();
      await primary.close();
      await secondary.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("skill input is validated before any broker contact", async () => {
    const registry = createSkillRegistry({
      intercom: {
        available: true,
        socketPath: join(tmpdir(), "no-broker.sock"),
      },
    });
    await expect(
      registry.invoke("intercom.send", { to: "", message: "hi" }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      registry.invoke("intercom.send", { to: "x", message: "  " }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      registry.invoke("intercom.send", { to: "x" }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      registry.invoke("intercom.send", {
        to: "alias",
        target_id: "exact",
        message: "hi",
      }),
    ).rejects.toMatchObject({ code: -32602 });
    await expect(
      registry.invoke("intercom.send", { target_id: "exact", message: "hi" }),
    ).rejects.toMatchObject({ code: -32100 });
  });
});
