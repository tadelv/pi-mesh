// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * M1.3 slice 2 handler wiring (ADR 0024): the real extension entry point wires
 * session_start to a default registration using the actual Pi session id,
 * `/mesh off` to immediate local opt-out plus best-effort withdrawal (and no
 * further outbound collaboration from the mesh tool), `/mesh on` to a fresh
 * registration, and session_shutdown/session switch to withdrawal.
 *
 * The transport is injected through the extension's presence test seam, so
 * the test is deterministic and never touches the network or credential files.
 */

import { describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import extension from "../index.js";
import { registerCooperation } from "../cooperation.js";
import type { MeshCredentials } from "../mesh.js";
import type { PresenceDeps, PresenceTimer } from "../presence.js";

const SESSION_A_ID = "123e4567-e89b-42d3-a456-426614174011";
const SESSION_B_ID = "123e4567-e89b-42d3-a456-426614174012";
const CREDS: MeshCredentials = {
  identity: {
    peerId: "11111111-1111-4111-8111-111111111111",
    name: "local",
  },
  swarmKey: new Uint8Array(32).fill(7),
};

interface Sent {
  skill: string;
  input: Record<string, unknown>;
}

interface FakeContext {
  sessionManager: {
    getSessionId(): string;
    getSessionFile(): string | undefined;
  };
  ui: {
    notify(message: string, level: string): void;
  };
  mode: "tui";
}

function makeContext(id: string, file: string, notifications: string[]) {
  const ctx: FakeContext = {
    sessionManager: {
      getSessionId: () => id,
      getSessionFile: () => file,
    },
    ui: {
      notify: (message: string) => notifications.push(message),
    },
    mode: "tui",
  };
  return ctx;
}

function fakePi() {
  const handlers = new Map<
    string,
    (event: unknown, ctx: FakeContext) => unknown
  >();
  const commands = new Map<
    string,
    { handler: (args: string, ctx: FakeContext) => unknown }
  >();
  const tools = new Map<
    string,
    {
      execute: (
        toolCallId: string,
        params: Record<string, unknown>,
      ) => Promise<{
        content: { type: string; text: string }[];
        details: Record<string, unknown>;
        isError?: boolean;
      }>;
    }
  >();
  const bus = {
    on: () => () => undefined,
    emit: () => undefined,
  };
  const pi = {
    events: bus,
    on: (
      event: string,
      handler: (event: unknown, ctx: FakeContext) => unknown,
    ) => {
      handlers.set(event, handler);
      return () => undefined;
    },
    registerCommand: (
      name: string,
      definition: { handler: (args: string, ctx: FakeContext) => unknown },
    ) => {
      commands.set(name, definition);
    },
    registerTool: (definition: {
      name: string;
      execute: (...args: never[]) => unknown;
    }) => {
      tools.set(
        definition.name,
        definition as unknown as {
          execute: (
            toolCallId: string,
            params: Record<string, unknown>,
          ) => Promise<{
            content: { type: string; text: string }[];
            details: Record<string, unknown>;
            isError?: boolean;
          }>;
        },
      );
    },
  };
  return { pi, handlers, commands, tools };
}

describe("combined cooperation profile", () => {
  it.each(["pocket", "regular"] as const)(
    "%s coordinates both commands and registers only with the owning daemons",
    async (profile) => {
      const { pi, handlers, commands, tools } = fakePi();
      const ctx = makeContext(SESSION_A_ID, "planner.jsonl", []);
      const presence: PresenceDeps = {
        localPort: () => 7330,
        loadCredentials: async () => CREDS,
        timerFactory: () => ({ cancel: vi.fn() }),
        sendSkill: vi.fn(async (_peer, _skill, input) => ({
          active: (input as { action: string }).action !== "withdraw",
        })),
      };
      const remote = {
        id: "remote",
        name: "remote",
        host: "10.0.0.5",
        port: 7330,
      };
      const sendSkill = vi.fn(async (_peer: unknown, skill: string) => {
        if (skill === "mesh.peers")
          return { peers: [remote, { ...remote, id: "unconfigured" }] };
        if (skill === "session.read")
          return {
            entries: [
              {
                type: "message",
                entryId: "a",
                data: {
                  id: "a",
                  type: "message",
                  message: {
                    role: "assistant",
                    content: [{ type: "text", text: "worker-proof" }],
                  },
                },
              },
            ],
          };
        throw Error("unexpected skill");
      });
      const chat = vi.fn(
        async (_params: unknown, _sender: string, allowed: () => boolean) =>
          allowed(),
      );
      registerCooperation(
        pi as unknown as ExtensionAPI,
        {
          hosts: { b: { machine: remote.id } },
          port: 7332,
          local: async () => ({ creds: CREDS }),
          chat,
        },
        profile,
        presence,
        {
          localPort: presence.localPort,
          loadCredentials: presence.loadCredentials,
          verifyPeer: vi.fn(async () => ({ ok: true })),
          sendSkill,
        },
      );
      await handlers.get("session_start")!({}, ctx);
      const calls = vi.mocked(presence.sendSkill).mock.calls;
      const expected: [number, string | undefined][] =
        profile === "pocket"
          ? [[7332, "secondary"]]
          : [
              [7332, undefined],
              [7330, undefined],
            ];
      expect(
        calls.map(([peer, , data]) => [
          peer.port,
          (data as { broker?: string }).broker,
        ]),
      ).toEqual(expect.arrayContaining(expected));
      expect(calls).toHaveLength(expected.length);
      const mesh = (params: Record<string, unknown>) =>
        tools.get("mesh")!.execute("m", params);
      const list = () => tools.get("mesh_chat")!.execute("c", {});
      expect((await mesh({ action: "peers" })).details.peers).toEqual([
        { id: "remote", name: "remote" },
      ]);
      expect(
        (
          await mesh({
            action: "follow",
            peer: "remote",
            session: "s",
            preview: true,
          })
        ).content[0]?.text,
      ).toContain("worker-proof");
      await list();
      expect(chat).toHaveBeenCalledOnce();
      const guard = chat.mock.calls[0]![2];
      expect(guard()).toBe(true);
      const before = sendSkill.mock.calls.length;
      for (const peer of [CREDS.identity.peerId, "unconfigured"]) {
        expect(
          (await mesh({ action: "handoff", peer, task: "read", project: "p" }))
            .isError,
        ).toBe(true);
      }
      expect(sendSkill).toHaveBeenCalledTimes(before);
      const off = commands.get("mesh-chat")!.handler("off", ctx);
      expect(guard()).toBe(false);
      await off;
      expect(
        calls
          .slice(expected.length)
          .map(([, , data]) => (data as { action: string }).action),
      ).toEqual(expected.map(() => "withdraw"));
      expect((await mesh({ action: "peers" })).details.optedOut).toBe(true);
      await expect(list()).rejects.toThrow(/not active/);
      expect(sendSkill).toHaveBeenCalledTimes(before);
      await commands.get("mesh")!.handler("on", ctx);
      await list();
      expect(guard()).toBe(false);
      expect(chat).toHaveBeenCalledTimes(2);
      await handlers.get("session_shutdown")!({}, ctx);
      await expect(list()).rejects.toThrow(/not active/);
      expect(calls).toHaveLength(4 * expected.length);
    },
  );
});

describe("extension handler wiring for session presence", () => {
  it("registers by default, withdraws on /mesh off with no outbound collaboration, re-enables, switches and shuts down cleanly", async () => {
    const sent: Sent[] = [];
    const timers: { intervalMs: number; cancelled: boolean }[] = [];
    let instanceCounter = 0;
    const deps: PresenceDeps = {
      loadCredentials: async () => CREDS,
      localPort: () => 7330,
      sendSkill: async (_peer, skill, input) => {
        sent.push({ skill, input: input as Record<string, unknown> });
        const action = (input as Record<string, unknown>).action;
        return { active: action !== "withdraw" };
      },
      createInstanceId: () => `instance-${(instanceCounter += 1)}`,
      timerFactory: (_callback, intervalMs): PresenceTimer => {
        const entry = { intervalMs, cancelled: false };
        timers.push(entry);
        return {
          unref: vi.fn(),
          cancel: () => {
            entry.cancelled = true;
          },
        };
      },
    };

    const { pi, handlers, commands, tools } = fakePi();
    extension(pi as unknown as ExtensionAPI, { presence: deps });

    const notificationsA: string[] = [];
    const ctxA = makeContext(
      SESSION_A_ID,
      "/sessions/--proj--/a.jsonl",
      notificationsA,
    );
    const notificationsB: string[] = [];
    const ctxB = makeContext(
      SESSION_B_ID,
      "/sessions/--proj--/b.jsonl",
      notificationsB,
    );

    const sessionStart = handlers.get("session_start");
    const sessionShutdown = handlers.get("session_shutdown");
    const meshCommand = commands.get("mesh");
    const meshTool = tools.get("mesh");
    expect(sessionStart).toBeDefined();
    expect(sessionShutdown).toBeDefined();
    expect(meshCommand).toBeDefined();
    expect(meshTool).toBeDefined();

    await sessionStart!({ type: "session_start", reason: "startup" }, ctxA);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      skill: "session.presence",
      input: {
        action: "register",
        session_id: SESSION_A_ID,
        instance_id: "instance-1",
      },
    });
    expect(timers).toHaveLength(1);
    expect(timers[0]!.intervalMs).toBe(15_000);

    await meshCommand!.handler("status", ctxA);
    expect(notificationsA.at(-1)).toMatch(/enabled/);
    expect(notificationsA.at(-1)).toMatch(/session presence active/);

    // /mesh off: local opt-out immediately, best-effort withdrawal, no renew,
    // and the mesh tool refuses before constructing any request.
    await meshCommand!.handler("off", ctxA);
    expect(sent.map((call) => call.input.action)).toEqual([
      "register",
      "withdraw",
    ]);
    expect(sent[1]!.input).toMatchObject({
      session_id: SESSION_A_ID,
      instance_id: "instance-1",
    });
    expect(timers[0]!.cancelled).toBe(true);
    expect(notificationsA.at(-1)).toMatch(/disabled/);
    expect(notificationsA.at(-1)).toMatch(/session presence off/);

    const before = sent.length;
    const refused = await meshTool!.execute("tool-1", { action: "peers" });
    expect(refused.details).toMatchObject({ ok: false, optedOut: true });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/nothing was sent/);
    expect(sent).toHaveLength(before);

    // /mesh on: fresh registration for the same Pi session.
    await meshCommand!.handler("on", ctxA);
    expect(sent.map((call) => call.input.action)).toEqual([
      "register",
      "withdraw",
      "register",
    ]);
    expect(sent[2]!.input).toMatchObject({
      session_id: SESSION_A_ID,
    });
    expect(notificationsA.at(-1)).toMatch(/session presence active/);

    // Session switch: shutdown withdraws A, then session_start registers B.
    await sessionShutdown!({ type: "session_shutdown", reason: "new" }, ctxA);
    expect(sent.at(-1)!.input).toMatchObject({
      action: "withdraw",
      session_id: SESSION_A_ID,
    });
    await sessionStart!({ type: "session_start", reason: "new" }, ctxB);
    expect(sent.at(-1)!.input).toMatchObject({
      action: "register",
      session_id: SESSION_B_ID,
    });
    expect(sent.at(-1)!.input.instance_id).not.toBe(sent[0]!.input.instance_id);

    // Clean exit withdraws B.
    await sessionShutdown!({ type: "session_shutdown", reason: "quit" }, ctxB);
    expect(sent.at(-1)!.input).toMatchObject({
      action: "withdraw",
      session_id: SESSION_B_ID,
    });
  });

  it("a slow /mesh on completion cannot re-enable outbound tools after a newer /mesh off", async () => {
    const sent: Sent[] = [];
    let holdRegister = false;
    let releaseRegister: (() => void) | undefined;
    const registerGate = new Promise<void>((resolve) => {
      releaseRegister = resolve;
    });
    let holdWithdraw = false;
    let releaseWithdraw: (() => void) | undefined;
    const withdrawGate = new Promise<void>((resolve) => {
      releaseWithdraw = resolve;
    });
    const deps: PresenceDeps = {
      loadCredentials: async () => CREDS,
      localPort: () => 7330,
      sendSkill: async (_peer, _skill, input) => {
        sent.push({ skill: _skill, input: input as Record<string, unknown> });
        const action = (input as Record<string, unknown>).action;
        if (action === "register" && holdRegister) await registerGate;
        if (action === "withdraw" && holdWithdraw) await withdrawGate;
        return { active: action !== "withdraw" };
      },
      createInstanceId: () => "instance-1",
      timerFactory: (): PresenceTimer => ({ unref: vi.fn(), cancel: vi.fn() }),
    };
    const { pi, handlers, commands, tools } = fakePi();
    extension(pi as unknown as ExtensionAPI, { presence: deps });
    const notifications: string[] = [];
    const ctx = makeContext(
      SESSION_A_ID,
      "/sessions/--proj--/a.jsonl",
      notifications,
    );
    const sessionStart = handlers.get("session_start")!;
    const meshCommand = commands.get("mesh")!;
    const meshTool = tools.get("mesh")!;
    await sessionStart({ type: "session_start", reason: "startup" }, ctx);
    await meshCommand.handler("off", ctx);
    expect(notifications.at(-1)).toMatch(/disabled/);

    // /mesh on registers slowly; /mesh off arrives while it is still pending.
    holdRegister = true;
    holdWithdraw = true;
    const onPromise = meshCommand.handler("on", ctx);
    const offPromise = meshCommand.handler("off", ctx);
    // Local opt-out is already effective before either presence call settles.
    const refusedEarly = await meshTool.execute("tool-early", {
      action: "peers",
    });
    expect(refusedEarly.details).toMatchObject({ ok: false, optedOut: true });

    // Registration completes while withdrawal is still pending: the stale on
    // completion must neither re-enable tools nor report enabled.
    releaseRegister!();
    await onPromise;
    const refusedWhileWithdrawing = await meshTool.execute("tool-mid", {
      action: "peers",
    });
    expect(refusedWhileWithdrawing.details).toMatchObject({
      ok: false,
      optedOut: true,
    });
    expect(notifications.at(-1)).toMatch(/disabled/);

    releaseWithdraw!();
    await offPromise;

    // The stale `on` completion neither re-enabled tools nor reported enabled.
    const refused = await meshTool.execute("tool-1", { action: "peers" });
    expect(refused.details).toMatchObject({ ok: false, optedOut: true });
    expect(refused.isError).toBe(true);
    expect(notifications.at(-1)).toMatch(/disabled/);
    expect(sent.filter((call) => call.input.action === "withdraw").length).toBe(
      2,
    );
    expect(sent.at(-1)!.input).toMatchObject({
      action: "withdraw",
      session_id: SESSION_A_ID,
    });
  });
});
