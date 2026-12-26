// SPDX-License-Identifier: GPL-3.0-or-later

// M1.3 slice 3 (ADR 0023 amendment, ADR 0024): visibility enforcement over
// the live presence leases. Deterministic positive and negative controls for
// remote intercom.list/intercom.send, process.list and mesh.watch job frames,
// plus the paired-origin exception and unchanged local/historical paths.

import { createServer, type Server, type Socket } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAgentServer,
  createSkillRegistry,
  encodeIntercomFrame,
  createIntercomFrameReader,
  jobVisibleToPrincipal,
  SessionPresence,
  SessionWatch,
  signedHeaders,
  type JobManager,
  type SessionWatchOptions,
} from "../src/index.js";

const KEY = Buffer.from("pi-mesh-vector-key-0123456789abc");
const CONTROL_KEY = Buffer.alloc(32, 7);
const SERVER_ID = "11111111-1111-4111-8111-111111111111";
const PEER_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_PEER = "44444444-4444-4444-8444-444444444444";
const CONTROL_ID = "33333333-3333-4333-8333-333333333333";
const NON_ORIGIN_CONTROL = "55555555-5555-4555-8555-555555555555";
const S1 = "aaaa1111-1111-4111-8111-111111111111";
const S2 = "bbbb2222-2222-4222-8222-222222222222";
const S3 = "cccc3333-3333-4333-8333-333333333333";
const LEGACY = "dddd4444-4444-4444-8444-444444444444";

const serverIdentity = { peerId: SERVER_ID, name: "visibility-server" };
const peerSigner = { key: KEY, identity: { peerId: PEER_ID, name: "peer" } };
const controlSigner = {
  key: CONTROL_KEY,
  identity: { peerId: CONTROL_ID, name: "control" },
};

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

interface FxSession {
  id: string;
  name?: string;
  endpointEpoch?: string;
  cwd: string;
  model: string;
  pid: number;
  startedAt: number;
  lastActivity: number;
}

function fxSession(id: string, name?: string): FxSession {
  return {
    id,
    ...(name === undefined ? {} : { name }),
    endpointEpoch: `epoch-${id}`,
    cwd: `/work/${id}`,
    model: "m",
    pid: 100,
    startedAt: 1_000,
    lastActivity: 2_000,
  };
}

interface FixtureBroker {
  socketPath: string;
  received: { type: string; raw: Record<string, unknown> }[];
  close(): Promise<void>;
}

async function startBroker(
  dir: string,
  options: {
    sessions: FxSession[];
    onList?: (count: number) => void;
    onRegister?: (count: number) => void;
  },
): Promise<FixtureBroker> {
  const socketPath = join(
    dir,
    `broker-${Math.random().toString(36).slice(2)}.sock`,
  );
  const received: { type: string; raw: Record<string, unknown> }[] = [];
  let listCount = 0;
  let registerCount = 0;
  const fail = (
    socket: Socket,
    messageId: unknown,
    reason: string,
    code: string,
  ): void => {
    socket.write(
      encodeIntercomFrame({
        type: "delivery_failed",
        messageId,
        reason,
        code,
        delivery: "failed",
      }),
    );
  };
  const server: Server = createServer((socket: Socket) => {
    let registered = false;
    const push = createIntercomFrameReader(
      (message) => {
        const msg = message as Record<string, unknown>;
        const type = String(msg.type);
        received.push({ type, raw: msg });
        if (type === "register") {
          registered = true;
          registerCount += 1;
          options.onRegister?.(registerCount);
          socket.write(
            encodeIntercomFrame({ type: "registered", sessionId: "x" }),
          );
          return;
        }
        if (!registered) {
          socket.destroy();
          return;
        }
        if (type === "list") {
          listCount += 1;
          options.onList?.(listCount);
          socket.write(
            encodeIntercomFrame({
              type: "sessions",
              requestId: msg.requestId,
              sessions: options.sessions,
            }),
          );
          return;
        }
        if (type === "send") {
          const clientMessage = msg.message as Record<string, unknown>;
          // Fixture must refuse what the real broker refuses: exact target
          // requires BOTH targetId and targetEpoch; a changed epoch is
          // E_TARGET_REBOUND and never delivered.
          const hasTargetId = msg.targetId !== undefined;
          const hasTargetEpoch = msg.targetEpoch !== undefined;
          if (hasTargetId !== hasTargetEpoch) {
            fail(
              socket,
              clientMessage.id,
              "Exact target requires an id and endpoint epoch",
              "E_INVALID_TARGET",
            );
            return;
          }
          let effectiveTo: string;
          if (hasTargetId && hasTargetEpoch) {
            if (
              typeof msg.targetId !== "string" ||
              msg.targetId.length === 0 ||
              typeof msg.targetEpoch !== "string" ||
              msg.targetEpoch.length === 0
            ) {
              fail(
                socket,
                clientMessage.id,
                "Exact target requires an id and endpoint epoch",
                "E_INVALID_TARGET",
              );
              return;
            }
            const target = options.sessions.find(
              (session) => session.id === msg.targetId,
            );
            if (target === undefined) {
              fail(
                socket,
                clientMessage.id,
                "Session not found",
                "E_TARGET_NOT_FOUND",
              );
              return;
            }
            if (target.endpointEpoch !== msg.targetEpoch) {
              fail(
                socket,
                clientMessage.id,
                "Target endpoint changed before delivery",
                "E_TARGET_REBOUND",
              );
              return;
            }
            effectiveTo = msg.targetId;
          } else {
            if (typeof msg.to !== "string") {
              fail(
                socket,
                clientMessage.id,
                "Invalid message format",
                "E_INVALID_MESSAGE",
              );
              return;
            }
            effectiveTo = msg.to;
          }
          if (msg.to !== effectiveTo) {
            fail(
              socket,
              clientMessage.id,
              "Exact target mismatch",
              "E_INVALID_TARGET",
            );
            return;
          }
          socket.write(
            encodeIntercomFrame({
              type: "delivered",
              messageId: clientMessage.id,
              delivery: "socket_delivered",
            }),
          );
        }
      },
      () => socket.destroy(),
    );
    socket.on("data", push);
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  return {
    socketPath,
    received,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function fakeJobs(
  records: {
    id: string;
    peerId: string;
    originKind?: "peer" | "control";
    sessionId?: string;
    state?: string;
  }[],
): JobManager {
  return {
    list: () =>
      records.map((record) => ({
        id: record.id,
        peerId: record.peerId,
        originKind: record.originKind ?? "peer",
        pid: 1,
        startedAt: 1_000,
        argv: [],
        project: "/work",
        cwd: "/work",
        state: record.state ?? "running",
        acknowledged: false,
        stdioClosed: false,
        ...(record.sessionId === undefined
          ? {}
          : { sessionId: record.sessionId }),
      })),
  } as unknown as JobManager;
}

function clockPresence(start = 0) {
  let now = start;
  const presence = new SessionPresence({ now: () => now });
  return {
    presence,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe("M1.3 slice 3 visibility filtering (direct registry with principal markers)", () => {
  it("never falls back to primary when secondary registration or a broker lookup fails", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mesh-down-"));
    tempDirs.push(dir);
    const primary = await startBroker(dir, {
      sessions: [fxSession(S1, "worker")],
    });
    try {
      const presence = new SessionPresence();
      const intercom = { available: true, socketPath: primary.socketPath };
      const normal = createSkillRegistry({ presence, intercom });
      await expect(
        normal.invoke("session.presence", {
          _presenceLocal: true,
          action: "register",
          session_id: S1,
          instance_id: "one",
          broker: "secondary",
        }),
      ).rejects.toMatchObject({ code: -32004 });
      expect(presence.isActive(S1)).toBe(false);
      presence.register(S1, "one");
      const input = {
        _principalKind: "peer",
        _peerId: PEER_ID,
        to: "worker",
        message: "hello",
      };
      await normal.invoke("intercom.send", input);
      const partial = createSkillRegistry({
        presence,
        intercom: { ...intercom, secondarySocketPath: join(dir, "gone.sock") },
      });
      await expect(
        partial.invoke("intercom.send", input),
      ).rejects.toMatchObject({ code: -32004 });
      expect(primary.received.filter((m) => m.type === "send")).toHaveLength(1);
    } finally {
      await primary.close();
    }
  });

  it("isolates secondary leases, pins the broker and refuses ambiguous or withdrawn targets", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mesh-two-"));
    tempDirs.push(dir);
    const primary = await startBroker(dir, {
      sessions: [fxSession(S1, "same"), fxSession(S3)],
    });
    const secondary = await startBroker(dir, {
      sessions: [fxSession(S2, "same"), fxSession(LEGACY)],
    });
    try {
      const presence = new SessionPresence();
      presence.register(S1, "one");
      presence.register(S2, "two", "secondary");
      presence.register(S3, "wrong", "secondary");
      presence.register(LEGACY, "wrong");
      const registry = createSkillRegistry({
        intercom: {
          available: true,
          socketPath: primary.socketPath,
          secondarySocketPath: secondary.socketPath,
        },
        presence,
        jobs: fakeJobs([{ id: "private", peerId: OTHER_PEER, sessionId: S2 }]),
      });
      const peer = { _principalKind: "peer", _peerId: PEER_ID };
      const send = (to: string) =>
        registry.invoke("intercom.send", { ...peer, to, message: "hello" });
      const ids = async (input: Record<string, unknown>) => {
        const result = (await registry.invoke("intercom.list", input)) as {
          sessions: { id: string }[];
        };
        return result.sessions.map((s) => s.id);
      };
      expect(await ids(peer)).toEqual([S1, S2]);
      expect(await ids({})).toEqual([S1, S3]);
      expect(await registry.invoke("process.list", peer)).toEqual({ jobs: [] });
      for (const to of ["same", S3, LEGACY])
        await expect(send(to)).rejects.toMatchObject({ code: -32101 });
      await send(S2);
      expect(primary.received.filter((m) => m.type === "send")).toHaveLength(0);
      const sends = () => secondary.received.filter((m) => m.type === "send");
      expect(sends()).toMatchObject([
        { raw: { targetId: S2, targetEpoch: `epoch-${S2}` } },
      ]);
      presence.withdraw(S2, "two", "secondary");
      expect(await ids(peer)).toEqual([S1]);
      await expect(send(S2)).rejects.toMatchObject({ code: -32101 });
      expect(sends()).toHaveLength(1);
    } finally {
      await Promise.all([primary.close(), secondary.close()]);
    }
  });

  it("intercom.list hides unregistered, expired and withdrawn sessions; local non-mesh sees all", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-visibility-"));
    tempDirs.push(dir);
    const broker = await startBroker(dir, {
      sessions: [
        fxSession(S1),
        fxSession(S2),
        fxSession(S3),
        fxSession(LEGACY),
      ],
    });
    try {
      const { presence, advance } = clockPresence();
      presence.register(S1, "i1");
      presence.register(S2, "i2");
      presence.register(S3, "i3");
      presence.withdraw(S3, "i3"); // opted out
      advance(46_000); // S1 and S2 leases expire unless refreshed
      presence.register(S1, "i1");
      const registry = createSkillRegistry({
        intercom: { available: true, socketPath: broker.socketPath },
        presence,
      });
      const remote = (await registry.invoke("intercom.list", {
        _principalKind: "peer",
        _peerId: PEER_ID,
      })) as { sessions: { id: string }[] };
      expect(remote.sessions.map((session) => session.id)).toEqual([S1]);
      const local = (await registry.invoke("intercom.list", {})) as {
        sessions: { id: string }[];
      };
      expect(local.sessions.map((session) => session.id)).toEqual([
        S1,
        S2,
        S3,
        LEGACY,
      ]);
    } finally {
      await broker.close();
    }
  });

  it("intercom.send refuses hidden/ambiguous targets with no delivery, pins exact id and rechecks before handoff", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-visibility-"));
    tempDirs.push(dir);
    let expireCountdown: number | null = null;
    let now = 0;
    const presence = new SessionPresence({ now: () => now });
    const broker = await startBroker(dir, {
      sessions: [
        fxSession(S1, "one"),
        fxSession(S2, "hidden-alias"),
        fxSession(S3, "same"),
        fxSession(LEGACY, "same"),
      ],
      onList: () => {
        if (expireCountdown !== null) {
          expireCountdown -= 1;
          if (expireCountdown === 0) now = 60_000;
        }
      },
    });
    try {
      presence.register(S1, "i1");
      presence.register(S3, "i3");
      const registry = createSkillRegistry({
        intercom: { available: true, socketPath: broker.socketPath },
        presence,
      });
      const input = (to: string) => ({
        to,
        message: "hello",
        _principalKind: "control",
        _peerId: CONTROL_ID,
      });
      await expect(
        registry.invoke("intercom.send", input(S2)),
      ).rejects.toMatchObject({ code: -32101 });
      await expect(
        registry.invoke("intercom.send", input("same")),
      ).rejects.toMatchObject({ code: -32101 });
      expect(broker.received.filter((entry) => entry.type === "send")).toEqual(
        [],
      );
      // Pin exact id despite an alias request, sending only S1.
      await registry.invoke("intercom.send", input("one"));
      const sent = broker.received.filter((entry) => entry.type === "send");
      expect(sent).toHaveLength(1);
      expect(sent[0]!.raw.to).toBe(S1);
      expect(sent[0]!.raw.targetId).toBe(S1);
      expect(sent[0]!.raw.targetEpoch).toBe(`epoch-${S1}`);
      // Lease expiry between resolution and the pre-handoff recheck refuses.
      expireCountdown = 2;
      await expect(
        registry.invoke("intercom.send", input("one")),
      ).rejects.toMatchObject({ code: -32101 });
      expect(
        broker.received.filter((entry) => entry.type === "send"),
      ).toHaveLength(1);
    } finally {
      await broker.close();
    }
  });

  it("intercom.send refuses a target with a missing endpoint epoch and a target whose epoch changes before the recheck", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-visibility-"));
    tempDirs.push(dir);
    const noEpoch = fxSession(S2, "no-epoch");
    delete noEpoch.endpointEpoch;
    const changing = fxSession(S1, "changing");
    const presence = new SessionPresence();
    const broker = await startBroker(dir, {
      sessions: [noEpoch, changing],
      // The no-epoch refusal lists once; the changing target's recheck is the
      // third list overall, so rebind between its initial list and recheck.
      onList: (count) => {
        if (count === 3) changing.endpointEpoch = "epoch-rebound";
      },
    });
    try {
      presence.register(S1, "i1");
      presence.register(S2, "i2");
      const registry = createSkillRegistry({
        intercom: { available: true, socketPath: broker.socketPath },
        presence,
      });
      const input = (to: string) => ({
        to,
        message: "hi",
        _principalKind: "peer",
        _peerId: PEER_ID,
      });
      await expect(
        registry.invoke("intercom.send", input("no-epoch")),
      ).rejects.toMatchObject({ code: -32101 });
      await expect(
        registry.invoke("intercom.send", input("changing")),
      ).rejects.toMatchObject({ code: -32101 });
      expect(broker.received.filter((entry) => entry.type === "send")).toEqual(
        [],
      );
    } finally {
      await broker.close();
    }
  });

  it("intercom.send refuses when the lease expires while connecting/registering, before any send frame", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-visibility-"));
    tempDirs.push(dir);
    let now = 0;
    const presence = new SessionPresence({ now: () => now });
    const broker = await startBroker(dir, {
      sessions: [fxSession(S1, "one")],
      // The send connection is the third register (initial list, recheck
      // list, then the send connection): expire the lease after the recheck
      // and during connect/register, so only the synchronous pre-write
      // recheck sees it.
      onRegister: (count) => {
        if (count === 3) now = 60_000;
      },
    });
    try {
      presence.register(S1, "i1");
      const registry = createSkillRegistry({
        intercom: { available: true, socketPath: broker.socketPath },
        presence,
      });
      await expect(
        registry.invoke("intercom.send", {
          to: "one",
          message: "hi",
          _principalKind: "peer",
          _peerId: PEER_ID,
        }),
      ).rejects.toMatchObject({ code: -32101 });
      expect(broker.received.filter((entry) => entry.type === "send")).toEqual(
        [],
      );
    } finally {
      await broker.close();
    }
  });

  it("intercom.send pins both id and epoch; a rebind after the recheck is refused by the broker as E_TARGET_REBOUND", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-visibility-"));
    tempDirs.push(dir);
    const target = fxSession(S1, "one");
    const presence = new SessionPresence();
    const broker = await startBroker(dir, {
      sessions: [target],
      onRegister: (count) => {
        // Rebind after both lists and just before the send connection writes.
        if (count === 3) target.endpointEpoch = "epoch-after-recheck";
      },
    });
    try {
      presence.register(S1, "i1");
      const registry = createSkillRegistry({
        intercom: { available: true, socketPath: broker.socketPath },
        presence,
      });
      const result = (await registry.invoke("intercom.send", {
        to: "one",
        message: "hi",
        _principalKind: "peer",
        _peerId: PEER_ID,
      })) as { delivery: string; code?: string };
      expect(result).toMatchObject({
        delivery: "failed",
        code: "E_TARGET_REBOUND",
      });
      const sent = broker.received.filter((entry) => entry.type === "send");
      expect(sent).toHaveLength(1);
      expect(sent[0]!.raw.targetId).toBe(S1);
      expect(sent[0]!.raw.targetEpoch).toBe(`epoch-${S1}`);
    } finally {
      await broker.close();
    }
  });

  it("malformed principal markers are refused instead of skipping filtering", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-visibility-"));
    tempDirs.push(dir);
    const presence = new SessionPresence();
    presence.register(S1, "i1");
    const jobs = fakeJobs([
      { id: "J1", peerId: PEER_ID, sessionId: S1 },
      { id: "J2", peerId: OTHER_PEER, sessionId: S2 },
    ]);
    const broker = await startBroker(dir, { sessions: [fxSession(S1)] });
    try {
      const registry = createSkillRegistry({
        presence,
        jobs,
        intercom: { available: true, socketPath: broker.socketPath },
      });
      const malformed = [
        { _principalKind: "peer" },
        { _peerId: PEER_ID },
        { _principalKind: "control" },
        { _principalKind: "bogus", _peerId: PEER_ID },
        { _principalKind: "peer", _peerId: "" },
        { _principalKind: "peer", _peerId: 42 },
      ];
      for (const input of malformed) {
        await expect(
          registry.invoke("process.list", input),
          JSON.stringify(input),
        ).rejects.toMatchObject({ code: -32602 });
        await expect(
          registry.invoke("intercom.list", input),
          JSON.stringify(input),
        ).rejects.toMatchObject({ code: -32602 });
        await expect(
          registry.invoke("intercom.send", {
            ...input,
            to: S1,
            message: "hi",
          }),
          JSON.stringify(input),
        ).rejects.toMatchObject({ code: -32602 });
      }
      expect(broker.received.filter((entry) => entry.type === "send")).toEqual(
        [],
      );
    } finally {
      await broker.close();
    }
  });

  it("process.list filters peer jobs by active lease and preserves the paired origin, while direct local read is unchanged", async () => {
    const { presence } = clockPresence();
    presence.register(S1, "i1");
    const jobs = fakeJobs([
      { id: "J1", peerId: PEER_ID, sessionId: S1 },
      // Opted-out/expired job created by the paired control origin.
      {
        id: "J2",
        peerId: CONTROL_ID,
        originKind: "control",
        sessionId: S2,
      },
      { id: "J3", peerId: OTHER_PEER, sessionId: S2 },
      // Same label as a paired control, but actually swarm-origin: never
      // promoted to the paired origin exception (M1.3 slice 4).
      { id: "J4", peerId: CONTROL_ID, originKind: "peer", sessionId: S2 },
    ]);
    const registry = createSkillRegistry({ presence, jobs });
    const ids = async (input: Record<string, unknown>) =>
      (
        (await registry.invoke("process.list", input)) as {
          jobs: { job_id: string }[];
        }
      ).jobs.map((job) => job.job_id);
    expect(await ids({ _principalKind: "peer", _peerId: OTHER_PEER })).toEqual([
      "J1",
    ]);
    expect(
      await ids({ _principalKind: "control", _peerId: CONTROL_ID }),
    ).toEqual(["J1", "J2"]);
    expect(
      await ids({ _principalKind: "control", _peerId: NON_ORIGIN_CONTROL }),
    ).toEqual(["J1"]);
    expect(await ids({})).toEqual(["J1", "J2", "J3", "J4"]);
    // Positive/negative control for the shared helper itself, including the
    // same-label wrong-kind case.
    const records = jobs.list() as {
      peerId: string;
      originKind?: "peer" | "control";
      sessionId?: string;
    }[];
    expect(
      jobVisibleToPrincipal(
        { kind: "control", id: CONTROL_ID },
        records[1]!,
        presence,
      ),
    ).toBe(true);
    expect(
      jobVisibleToPrincipal(
        { kind: "peer", id: OTHER_PEER },
        records[2]!,
        presence,
      ),
    ).toBe(false);
    expect(
      jobVisibleToPrincipal(
        { kind: "control", id: CONTROL_ID },
        records.find(
          (record) =>
            record.peerId === CONTROL_ID && record.originKind === "peer",
        )!,
        presence,
      ),
      "a matching label with peer origin kind must not be promoted to the paired origin exception",
    ).toBe(false);
  });
});

function watchStreamCall() {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "message/stream",
    params: {
      message: {
        messageId: "watch",
        role: "ROLE_USER",
        parts: [{ data: { skill: "mesh.watch", input: {} } }],
      },
    },
  };
}

async function readWatchSnapshot(
  port: number,
  signer: { key: Uint8Array; identity: { peerId: string; name: string } },
): Promise<Record<string, unknown>> {
  const text = JSON.stringify(watchStreamCall());
  const headers = signedHeaders(signer.key, signer.identity, {
    method: "POST",
    path: "/",
    recipientPeerId: SERVER_ID,
    body: text,
  });
  const response = await new Promise<import("node:http").IncomingMessage>(
    (resolve, reject) => {
      const client = request({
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
      });
      client.once("response", resolve);
      client.once("error", reject);
      client.end(text);
    },
  );
  response.setEncoding("utf8");
  let buffer = "";
  try {
    for await (const chunk of response) {
      buffer += chunk;
      for (;;) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary === -1) break;
        const record = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const data = record
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("\n");
        if (data.length === 0) continue;
        const parsed = JSON.parse(data) as {
          message?: { parts?: { data?: { result?: unknown } }[] };
        };
        const value = parsed.message?.parts?.[0]?.data?.result;
        if (
          typeof value === "object" &&
          value !== null &&
          (value as { type?: string }).type === "snapshot"
        ) {
          return value as Record<string, unknown>;
        }
      }
    }
    throw new Error("watch stream ended without a snapshot");
  } finally {
    response.destroy();
  }
}

describe("M1.3 slice 3 mesh.watch job metadata filtering", () => {
  it("agent peer sees only active-lease jobs; paired origin sees its own job; session inventory unchanged", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-watch-vis-"));
    tempDirs.push(dir);
    const presence = new SessionPresence();
    presence.register(S1, "i1");
    const jobs = fakeJobs([
      { id: "J1", peerId: PEER_ID, sessionId: S1 },
      {
        id: "J2",
        peerId: CONTROL_ID,
        originKind: "control",
        sessionId: S2,
      },
      { id: "J3", peerId: OTHER_PEER, sessionId: S2 },
    ]);
    const fakeWatch = (options: SessionWatchOptions) => {
      let sent = false;
      const records = jobs.list();
      return {
        async next() {
          if (sent) return { done: true, value: undefined };
          sent = true;
          const visible = (
            record: ReturnType<JobManager["list"]>[number],
          ): boolean => options.jobVisible?.(record) ?? true;
          return {
            done: false,
            value: {
              type: "snapshot",
              sessions: [{ id: "session-file-1", project: "/work" }],
              jobs: records.filter(visible).map((job) => ({
                job_id: job.id,
                session_id: job.sessionId ?? null,
                state: job.state,
              })),
            },
          };
        },
        async stop() {},
      };
    };
    const server = createAgentServer({
      host: "127.0.0.1",
      port: 0,
      swarmKey: KEY,
      identity: serverIdentity,
      sessionsRoot: dir,
      runsTmp: dir,
      presence,
      jobs,
      watch: fakeWatch as never,
      controlCredentials: [
        {
          controlId: CONTROL_ID,
          credential: CONTROL_KEY.toString("base64"),
          pairedAt: new Date().toISOString(),
        },
      ],
    });
    const address = await server.start();
    try {
      const peerSnapshot = await readWatchSnapshot(address.port, peerSigner);
      expect(
        (peerSnapshot.jobs as { job_id: string }[]).map((job) => job.job_id),
      ).toEqual(["J1"]);
      // Historical session file inventory is not filtered by live presence.
      expect(peerSnapshot.sessions).toHaveLength(1);
      // A paired control's own job remains visible even with no lease; a job
      // that is neither its origin nor leased stays hidden.
      const controlSnapshot = await readWatchSnapshot(
        address.port,
        controlSigner,
      );
      expect(
        (controlSnapshot.jobs as { job_id: string }[]).map((job) => job.job_id),
      ).toEqual(["J1", "J2"]);
    } finally {
      await server.stop();
    }
  });

  it("bootstrap snapshot samples visible jobs after the index rebuild, so a lease withdrawn during rebuild is not emitted", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-watch-bootstrap-vis-"));
    tempDirs.push(dir);
    // One real session file so the injectable stat runs during bootstrap's
    // rebuildIndex, between the bootstrap listing and the snapshot frame.
    const directory = join(dir, "--bootstrap--");
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "session.jsonl"),
      `${JSON.stringify({
        type: "session",
        version: 3,
        id: S3,
        timestamp: "2024-01-01T00:00:00.000Z",
        cwd: "/bootstrap",
      })}\n`,
    );
    const { presence } = clockPresence();
    presence.register(S1, "i1");
    presence.register(S2, "i2");
    const jobs = fakeJobs([
      { id: "J1", peerId: PEER_ID, sessionId: S1, state: "running" },
      { id: "J2", peerId: OTHER_PEER, sessionId: S2, state: "running" },
    ]);
    let statCalls = 0;
    const watch = new SessionWatch({
      sessionsRoot: dir,
      jobs,
      pollIntervalMs: 60_000,
      reconcileIntervalMs: 60_000,
      jobVisible: (job) =>
        jobVisibleToPrincipal({ kind: "peer", id: PEER_ID }, job, presence),
      stat: async () => {
        statCalls += 1;
        // Withdraw J1's lease during bootstrap: it was visible when the watch
        // opened, but not when the snapshot is emitted.
        if (statCalls === 1) presence.withdraw(S1, "i1");
        return { mtimeMs: 1, size: 1 };
      },
    });
    try {
      const snapshot = await watch.next();
      // Positive control: the hook ran during the bootstrap rebuild.
      expect(statCalls).toBeGreaterThan(0);
      expect(presence.isActive(S1)).toBe(false);
      expect(snapshot.done).toBe(false);
      expect(
        (snapshot.value as { jobs: { job_id: string }[] }).jobs.map(
          (job) => job.job_id,
        ),
      ).toEqual(["J2"]);
    } finally {
      await watch.stop();
    }
  });

  it("continuous watch emits job-removed on opt-out and job on re-entry, with no hidden payload and no unrelated job frames", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-watch-lifecycle-"));
    tempDirs.push(dir);
    const { presence, advance } = clockPresence();
    presence.register(S1, "i1");
    const records = [
      { id: "J1", peerId: PEER_ID, sessionId: S1, state: "running" },
      { id: "J2", peerId: OTHER_PEER, sessionId: S2, state: "running" },
    ];
    const jobs = fakeJobs(records);
    const watch = new SessionWatch({
      sessionsRoot: dir,
      jobs,
      pollIntervalMs: 60_000,
      reconcileIntervalMs: 60_000,
      jobVisible: (job) =>
        jobVisibleToPrincipal({ kind: "peer", id: PEER_ID }, job, presence),
    });
    try {
      const snapshot = await watch.next();
      expect(snapshot.done).toBe(false);
      expect(
        (snapshot.value as { jobs: { job_id: string }[] }).jobs.map(
          (job) => job.job_id,
        ),
      ).toEqual(["J1"]);
      // An unrelated hidden job changing state emits nothing, and lease expiry
      // emits exactly the visible job's removal (no hidden job payload).
      records[1]!.state = "exited";
      advance(46_000);
      await watch.poll();
      const removed = await watch.next();
      expect(removed.value).toEqual({ type: "job-removed", job_id: "J1" });
      // Re-entry emits the job again. No other frames were queued in between.
      presence.register(S1, "i1");
      await watch.poll();
      const reentered = await watch.next();
      expect(reentered.value).toEqual({
        type: "job",
        job: { job_id: "J1", session_id: S1, state: "running" },
      });
      await watch.stop();
      expect((await watch.next()).done).toBe(true);
    } finally {
      await watch.stop();
    }
  });
});
