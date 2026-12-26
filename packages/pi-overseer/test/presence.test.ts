// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * M1.3 slice 2 client (ADR 0024): the extension-side session.presence
 * heartbeat. These deterministic tests pin the accepted contract:
 * register by default with the actual Pi session id and a fresh instance id,
 * renew every 15 s on an unref'd timer, re-register when the daemon answers
 * inactive (restart/expiry), serialize changes so a stale completion cannot
 * resurrect an opted-out or switched session, withdraw on shutdown/opt-out,
 * report an unconfirmed withdrawal when the daemon is unreachable, re-enable
 * with a fresh registration, and never generate credentials on startup.
 */

import { chmod, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PeerRecord } from "@pi-mesh/agent";
import type { MeshCredentials } from "../mesh.js";
import {
  defaultPresenceTimer,
  loadExistingPresenceCredentials,
  PRESENCE_RENEW_INTERVAL_MS,
  SessionPresenceClient,
  type PresenceDeps,
  type PresenceTimer,
} from "../presence.js";

const SESSION_A = "123e4567-e89b-42d3-a456-426614174001";
const SESSION_B = "123e4567-e89b-42d3-a456-426614174002";
const CREDS: MeshCredentials = {
  identity: {
    peerId: "11111111-1111-4111-8111-111111111111",
    name: "local",
  },
  swarmKey: new Uint8Array(32).fill(7),
};

interface SentCall {
  peer: PeerRecord;
  skill: string;
  input: Record<string, unknown>;
  timeoutMs: number;
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function untilCalls(calls: SentCall[], expected: number): Promise<void> {
  for (let i = 0; i < 100 && calls.length < expected; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  if (calls.length < expected) {
    throw new Error(`expected ${expected} call(s), saw ${calls.length}`);
  }
}

function manualTimers() {
  const timers: {
    callback: () => void;
    intervalMs: number;
    cancelled: boolean;
  }[] = [];
  const timerFactory = (
    callback: () => void,
    intervalMs: number,
  ): PresenceTimer => {
    const entry = { callback, intervalMs, cancelled: false };
    timers.push(entry);
    return {
      unref: vi.fn(),
      cancel: () => {
        entry.cancelled = true;
      },
    };
  };
  const active = () => timers.filter((timer) => !timer.cancelled);
  return { timers, timerFactory, active };
}

function makeClient(
  respond: (call: SentCall, index: number) => Promise<unknown> | unknown,
  options: {
    loadCredentials?: () => Promise<MeshCredentials>;
    createInstanceId?: () => string;
  } = {},
) {
  const calls: SentCall[] = [];
  const timers = manualTimers();
  let instanceCounter = 0;
  const loadCredentials = vi.fn(options.loadCredentials ?? (async () => CREDS));
  const deps: PresenceDeps = {
    loadCredentials,
    localPort: () => 7330,
    sendSkill: vi.fn(async (peer, skill, input, options) => {
      const call: SentCall = {
        peer,
        skill,
        input: input as Record<string, unknown>,
        timeoutMs: options.timeoutMs,
      };
      calls.push(call);
      return respond(call, calls.length - 1);
    }),
    createInstanceId:
      options.createInstanceId ?? (() => `instance-${(instanceCounter += 1)}`),
    timerFactory: timers.timerFactory,
  };
  const client = new SessionPresenceClient(deps);
  return { client, calls, timers, loadCredentials };
}

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("session presence heartbeat client", () => {
  it("keeps the secondary broker on register, renew and withdrawal", async () => {
    vi.stubEnv("PI_MESH_PRESENCE_BROKER", "secondary");
    try {
      const { client, calls, timers } = makeClient((c) => ({
        active: c.input.action !== "withdraw",
      }));
      await client.start(SESSION_A);
      timers.active()[0]!.callback();
      await client.whenIdle();
      await client.optOut();
      expect(calls.map((c) => [c.input.action, c.input.broker])).toEqual([
        ["register", "secondary"],
        ["renew", "secondary"],
        ["withdraw", "secondary"],
      ]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("registers by default with the actual Pi session id, renews every 15s on an unref'd timer and re-registers when the lease is missing", async () => {
    const replies = [
      { active: true },
      { active: true },
      { active: false },
      { active: true },
    ];
    const { client, calls, timers } = makeClient(
      () => replies.shift() ?? { active: false },
      { createInstanceId: () => "instance-a" },
    );

    await client.start(SESSION_A);
    expect(client.status().state).toBe("active");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      skill: "session.presence",
      input: {
        action: "register",
        session_id: SESSION_A,
        instance_id: "instance-a",
      },
      timeoutMs: 2_000,
    });
    expect(calls[0]!.peer).toMatchObject({
      id: CREDS.identity.peerId,
      host: "127.0.0.1",
      port: 7330,
    });
    expect(timers.active()).toHaveLength(1);
    expect(timers.active()[0]!.intervalMs).toBe(PRESENCE_RENEW_INTERVAL_MS);
    expect(PRESENCE_RENEW_INTERVAL_MS).toBe(15_000);

    // Nominal 15 s renewal.
    timers.active()[0]!.callback();
    await client.whenIdle();
    expect(calls[1]!.input).toMatchObject({
      action: "renew",
      session_id: SESSION_A,
      instance_id: "instance-a",
    });
    expect(client.status().state).toBe("active");

    // Daemon restart (or expiry): renew answers inactive -> register again.
    timers.active()[0]!.callback();
    await client.whenIdle();
    expect(calls[2]!.input).toMatchObject({
      action: "renew",
      session_id: SESSION_A,
      instance_id: "instance-a",
    });
    expect(calls[3]!.input).toMatchObject({
      action: "register",
      session_id: SESSION_A,
      instance_id: "instance-a",
    });
    expect(client.status().state).toBe("active");
  });

  it("the default renewal timer uses setInterval(15s) and calls unref so it never keeps Pi alive", () => {
    const unref = vi.fn();
    const handle = { unref } as unknown as ReturnType<typeof setInterval>;
    const intervalSpy = vi
      .spyOn(globalThis, "setInterval")
      .mockReturnValue(handle);
    const clearSpy = vi
      .spyOn(globalThis, "clearInterval")
      .mockImplementation(() => undefined);
    try {
      const timer = defaultPresenceTimer(() => undefined, 15_000);
      expect(intervalSpy).toHaveBeenCalledWith(expect.any(Function), 15_000);
      expect(unref).toHaveBeenCalledTimes(1);
      timer.cancel();
      expect(clearSpy).toHaveBeenCalledWith(handle);
    } finally {
      intervalSpy.mockRestore();
      clearSpy.mockRestore();
    }
  });

  it("generates a unique instance id per client/session when none is injected", async () => {
    const sent: Record<string, unknown>[] = [];
    const deps = (): PresenceDeps => ({
      loadCredentials: async () => CREDS,
      localPort: () => 7330,
      sendSkill: async (_peer, _skill, input) => {
        sent.push(input as Record<string, unknown>);
        return { active: true };
      },
      timerFactory: manualTimers().timerFactory,
    });
    const first = new SessionPresenceClient(deps());
    const second = new SessionPresenceClient(deps());
    await first.start(SESSION_A);
    await second.start(SESSION_B);
    const idPattern =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    expect(sent[0]!.instance_id).toMatch(idPattern);
    expect(sent[1]!.instance_id).toMatch(idPattern);
    expect(sent[0]!.instance_id).not.toBe(sent[1]!.instance_id);
    expect(sent[0]!.session_id).toBe(SESSION_A);
    expect(sent[1]!.session_id).toBe(SESSION_B);
  });

  it("serializes a pending register behind opt-out: the stale active reply cannot resurrect the session and withdraw follows", async () => {
    const register = deferred<unknown>();
    const withdraw = deferred<unknown>();
    const { client, calls } = makeClient((_call, index) =>
      index === 0 ? register.promise : withdraw.promise,
    );

    const startPromise = client.start(SESSION_A);
    await untilCalls(calls, 1);

    // Opt-out takes the local state off immediately, before any reply arrives.
    const optOutPromise = client.optOut();
    expect(client.status().state).toBe("unconfirmed");
    expect(client.status().detail).toMatch(/disabled locally/);

    register.resolve({ active: true });
    await startPromise;
    // The stale register reply was ignored, not turned into "active".
    expect(client.status().state).toBe("unconfirmed");

    await untilCalls(calls, 2);
    expect(calls[1]!.input).toMatchObject({
      action: "withdraw",
      session_id: SESSION_A,
      instance_id: calls[0]!.input.instance_id,
    });
    withdraw.resolve({ active: false });
    await optOutPromise;
    expect(client.status().state).toBe("off");
    expect(client.status().detail).toMatch(/withdrawn/);
  });

  it("a pending renew completing after a session switch cannot resurrect the old session", async () => {
    const renew = deferred<unknown>();
    const withdraw = deferred<unknown>();
    const registerB = deferred<unknown>();
    const { client, calls, timers } = makeClient((_call, index) => {
      if (index === 0) return { active: true };
      if (index === 1) return renew.promise;
      if (index === 2) return withdraw.promise;
      return registerB.promise;
    });

    await client.start(SESSION_A);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.input.session_id).toBe(SESSION_A);

    // A renewal is in flight when the Pi session switches to B.
    timers.active()[0]!.callback();
    await untilCalls(calls, 2);
    expect(calls[1]!.input.action).toBe("renew");
    const startB = client.start(SESSION_B);

    // The stale renew reply arrives first: it must not mark A active again,
    // and the switch still withdraws A before registering B.
    renew.resolve({ active: true });
    await untilCalls(calls, 3);
    expect(client.status().sessionId).toBe(SESSION_B);
    expect(client.status().state).not.toBe("active");
    expect(calls[2]!.input).toMatchObject({
      action: "withdraw",
      session_id: SESSION_A,
      instance_id: calls[0]!.input.instance_id,
    });
    withdraw.resolve({ active: false });
    await untilCalls(calls, 4);
    expect(calls[3]!.input).toMatchObject({
      action: "register",
      session_id: SESSION_B,
    });
    expect(calls[3]!.input.instance_id).not.toBe(calls[0]!.input.instance_id);
    registerB.resolve({ active: true });
    await startB;
    expect(client.status()).toMatchObject({
      state: "active",
      sessionId: SESSION_B,
      instanceId: calls[3]!.input.instance_id,
    });
  });

  it("cancelling a pending switch with opt-out still withdraws the previous lease, and rapid A→B→C switches keep every cleanup", async () => {
    const { client, calls } = makeClient((call) =>
      call.input.action === "register" ? { active: true } : { active: false },
    );
    await client.start(SESSION_A);
    const instanceA = calls[0]!.input.instance_id;

    // Switch A→B and immediately opt out before the queued switch runs.
    const startB = client.start(SESSION_B);
    const optOut = client.optOut();
    await startB;
    await optOut;
    expect(calls.map((call) => call.input.action)).toEqual([
      "register",
      "withdraw",
      "withdraw",
    ]);
    expect(calls[1]!.input).toMatchObject({
      action: "withdraw",
      session_id: SESSION_A,
      instance_id: instanceA,
    });
    // B was never registered; the opt-out withdraws the current target.
    expect(calls[2]!.input.session_id).toBe(SESSION_B);
    expect(
      calls.some(
        (call) =>
          call.input.action === "register" &&
          call.input.session_id === SESSION_B,
      ),
    ).toBe(false);
    expect(client.status().state).toBe("off");

    // Fresh client: rapid A→B→C switches withdraw both A and B and register C.
    const second = makeClient((call) =>
      call.input.action === "register" ? { active: true } : { active: false },
    );
    await second.client.start(SESSION_A);
    const aInstance = second.calls[0]!.input.instance_id;
    const startB2 = second.client.start(SESSION_B);
    const startC = second.client.start(SESSION_A);
    await startB2;
    await startC;
    expect(
      second.calls.map(
        (call) => `${call.input.action}:${call.input.session_id}`,
      ),
    ).toEqual([
      `register:${SESSION_A}`,
      `withdraw:${SESSION_A}`,
      `withdraw:${SESSION_B}`,
      `register:${SESSION_A}`,
    ]);
    expect(second.calls[1]!.input.instance_id).toBe(aInstance);
    expect(second.calls[3]!.input.instance_id).not.toBe(
      second.calls[1]!.input.instance_id,
    );
    expect(second.client.status()).toMatchObject({
      state: "active",
      sessionId: SESSION_A,
      instanceId: second.calls[3]!.input.instance_id,
    });
  });

  it("a withdrawal acknowledged as still active is unconfirmed, and repeated off/shutdown keep it unconfirmed", async () => {
    let withdrawAck = true;
    const { client, calls } = makeClient((call) => {
      if (call.input.action === "withdraw") return { active: withdrawAck };
      return { active: true };
    });
    await client.start(SESSION_A);
    await client.optOut();
    expect(calls.at(-1)!.input.action).toBe("withdraw");
    expect(client.status().state).toBe("unconfirmed");
    expect(client.status().detail).toMatch(/still active/);
    expect(client.status().detail).toMatch(/45s/);
    // Repeated off and shutdown retry but never report a clean opt-out.
    await client.optOut();
    expect(client.status().state).toBe("unconfirmed");
    await client.shutdown();
    expect(client.status().state).toBe("unconfirmed");
    await client.shutdown();
    expect(client.status().state).toBe("unconfirmed");
    expect(
      calls.filter((call) => call.input.action === "withdraw"),
    ).toHaveLength(4);

    // Only an explicit confirmation clears it.
    withdrawAck = false;
    await client.shutdown();
    expect(client.status().state).toBe("off");
  });

  it("reports withdrawal unconfirmed when the daemon is unreachable, then re-enables with a fresh registration", async () => {
    let unreachable = false;
    const { client, calls } = makeClient(() => {
      if (unreachable) {
        return Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:7330"));
      }
      return { active: true };
    });
    await client.start(SESSION_A);
    const instanceId = calls[0]!.input.instance_id;
    unreachable = true;
    await client.optOut();
    expect(client.status().state).toBe("unconfirmed");
    expect(client.status().detail).toMatch(/withdrawal unconfirmed/);
    expect(client.status().detail).toMatch(/45s/);

    // Re-enable: fresh registration over loopback, same instance id can
    // refresh any lease whose withdrawal stayed unconfirmed.
    unreachable = false;
    await client.optIn(SESSION_A);
    expect(calls.map((call) => call.input.action)).toEqual([
      "register",
      "withdraw",
      "register",
    ]);
    expect(calls[2]!.input).toMatchObject({
      action: "register",
      session_id: SESSION_A,
      instance_id: instanceId,
    });
    expect(client.status().state).toBe("active");
  });

  it("stops renewing and reports unavailable when the local daemon does not support session.presence", async () => {
    const { client, calls, timers } = makeClient(() =>
      Promise.reject(
        Object.assign(new Error("Skill is not supported: session.presence"), {
          code: -32004,
        }),
      ),
    );
    await client.start(SESSION_A);
    expect(calls).toHaveLength(1);
    expect(client.status().state).toBe("unavailable");
    expect(client.status().detail).toMatch(/does not support session.presence/);
    expect(client.status().detail).toContain("-32004");
    expect(timers.active()).toHaveLength(0);
    await client.whenIdle();
    expect(calls).toHaveLength(1);
  });

  it("withdraws cleanly on shutdown, keeps an unconfirmed withdrawal recorded and is reusable for the next session", async () => {
    let unreachable = false;
    const { client, calls } = makeClient((call) => {
      if (unreachable) return Promise.reject(new Error("daemon gone"));
      if (call.input.action === "withdraw") return { active: false };
      return { active: true };
    });
    await client.start(SESSION_A);
    await client.shutdown();
    expect(calls.map((call) => call.input.action)).toEqual([
      "register",
      "withdraw",
    ]);
    expect(client.status().state).toBe("off");

    // Shutdown again: nothing left to withdraw.
    await client.shutdown();
    expect(calls).toHaveLength(2);

    await client.start(SESSION_A);
    unreachable = true;
    await client.shutdown();
    expect(client.status().state).toBe("unconfirmed");
    expect(client.status().detail).toMatch(/withdrawal unconfirmed/);

    // A later session can still start and register.
    unreachable = false;
    await client.start(SESSION_B);
    expect(client.status()).toMatchObject({
      state: "active",
      sessionId: SESSION_B,
    });
  });

  it("does not generate credentials on startup when none are configured and sends nothing", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-mesh-presence-client-"));
    temporaryDirectories.push(root);
    const credentialsPath = join(root, ".pi-mesh", "credentials.json");
    const swarmKeyPath = join(root, ".pi-mesh", "swarm.key");
    await expect(
      loadExistingPresenceCredentials({ credentialsPath, swarmKeyPath }),
    ).rejects.toThrow();
    await expect(readdir(root)).resolves.toEqual([]);

    const { client, calls, loadCredentials } = makeClient(
      () => {
        throw new Error("should not be called");
      },
      {
        loadCredentials: () =>
          Promise.reject(
            Object.assign(new Error("ENOENT: no credentials"), {
              code: "ENOENT",
            }),
          ),
      },
    );
    await client.start(SESSION_A);
    expect(loadCredentials).toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(client.status().state).toBe("unavailable");
    expect(client.status().detail).toMatch(/no credentials were generated/);
  });

  it("loads already-configured credentials without minting a new identity", async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-mesh-presence-creds-"));
    temporaryDirectories.push(root);
    const credentialsPath = join(root, "credentials.json");
    const swarmKeyPath = join(root, "swarm.key");
    const peerId = "12345678-1234-4123-8123-123456789abc";
    await writeFile(credentialsPath, JSON.stringify({ peerId }), {
      mode: 0o600,
    });
    const key = Buffer.alloc(32, 3).toString("base64");
    await writeFile(swarmKeyPath, key, { mode: 0o600 });
    await chmod(swarmKeyPath, 0o600);
    const creds = await loadExistingPresenceCredentials({
      credentialsPath,
      swarmKeyPath,
    });
    expect(creds.identity.peerId).toBe(peerId);
    expect(creds.swarmKey.byteLength).toBe(32);
  });
});
