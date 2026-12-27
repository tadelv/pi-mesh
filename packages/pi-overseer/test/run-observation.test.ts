// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { buildFleet } from "../discovery.js";
import { DEFAULT_RULES } from "../rules.js";
import { SUBAGENT_RPC_REPLY_PREFIX, SUBAGENT_RPC_REQUEST } from "../control.js";

const NOW = 1_800_000_000_000;
let extension: typeof import("../index.js").default;

beforeAll(async () => {
  const keys = [
    "PI_SUBAGENT_CHILD",
    "PI_SUBAGENT_RUN_ID",
    "PI_SUBAGENT_ORCHESTRATOR_TARGET",
  ] as const;
  const saved = keys.map((key) => [key, process.env[key]] as const);
  for (const key of keys) delete process.env[key];
  try {
    vi.resetModules();
    extension = (await import("../index.js")).default;
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

function writeRun(
  tmp: string,
  runId: string,
  status: Record<string, unknown>,
): string {
  const dir = join(tmp, "pi-subagents-a", "async-subagent-runs", runId);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "status.json");
  writeFileSync(file, JSON.stringify(status));
  return file;
}

function staleStatus(runId: string): Record<string, unknown> {
  return {
    runId,
    state: "running",
    startedAt: NOW - 600_000,
    lastUpdate: NOW - 600_000,
  };
}

function harness(tmp: string, sessionRoot: string) {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const commands = new Map<string, unknown>();
  const tools = new Map<string, unknown>();
  const notifications: string[] = [];
  const rpcRequests: unknown[] = [];
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const bus = {
    on(channel: string, handler: (data: unknown) => void) {
      let set = listeners.get(channel);
      if (set === undefined) {
        set = new Set();
        listeners.set(channel, set);
      }
      set.add(handler);
      return () => set.delete(handler);
    },
    emit(channel: string, data: unknown) {
      if (channel === SUBAGENT_RPC_REQUEST) {
        rpcRequests.push(data);
        const requestId = (data as { requestId: string }).requestId;
        queueMicrotask(() => {
          for (const handler of listeners.get(
            SUBAGENT_RPC_REPLY_PREFIX + requestId,
          ) ?? []) {
            handler({ success: true, data: { ok: true } });
          }
        });
        return;
      }
      for (const handler of listeners.get(channel) ?? []) handler(data);
    },
  };
  const pi = {
    events: bus,
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(event, handler);
      return () => undefined;
    },
    registerCommand(name: string, definition: unknown) {
      commands.set(name, definition);
    },
    registerTool(definition: { name: string }) {
      tools.set(definition.name, definition);
    },
  };
  const config = {
    maxAgeHours: 24,
    autoSteerMessage: "report status",
    rules: { ...DEFAULT_RULES, staleMs: 60_000, action: "steer" as const },
  };
  extension(pi as unknown as ExtensionAPI, {
    config,
    discovery: { tmp, sessionRoot, now: NOW },
  });
  const ctx = {
    sessionManager: {
      getSessionId: () => "123e4567-e89b-42d3-a456-426614174000",
      getSessionFile: () => "/sessions/--proj--/a.jsonl",
    },
    ui: {
      notify: (message: string) => notifications.push(message),
      setStatus: () => undefined,
    },
    mode: "tui",
  };
  return { handlers, ctx, notifications, rpcRequests };
}

describe("pi-overseer run observation completeness", () => {
  it("buildFleet propagates run discovery completeness", () => {
    const tmp = mkdtempSync(join(tmpdir(), "overseer-complete-"));
    const sessionRoot = mkdtempSync(join(tmpdir(), "overseer-sessions-"));
    try {
      writeRun(tmp, "run-1", staleStatus("run-1"));
      const healthy = buildFleet({
        tmp,
        sessionRoot,
        now: NOW,
        maxAgeMs: 24 * 3_600_000,
      });
      expect(
        healthy.complete,
        "healthy discovery is a complete fleet observation",
      ).toBe(true);
      expect(healthy.runs.map((run) => run.runId)).toEqual(["run-1"]);
      mkdirSync(join(tmp, "pi-subagents-a", "async-subagent-runs", "run-bad"), {
        recursive: true,
      });
      const partial = buildFleet({
        tmp,
        sessionRoot,
        now: NOW,
        maxAgeMs: 24 * 3_600_000,
      });
      expect(
        partial.complete,
        "an unreadable artifact makes the fleet observation partial",
      ).toBe(false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      rmSync(sessionRoot, { recursive: true, force: true });
    }
  });

  it("partial observation preserves notified suppression and does not repeat auto-actions", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "overseer-suppression-"));
    const sessionRoot = mkdtempSync(join(tmpdir(), "overseer-sessions-"));
    try {
      const statusPath = writeRun(tmp, "run-stale", staleStatus("run-stale"));
      const { handlers, ctx, notifications, rpcRequests } = harness(
        tmp,
        sessionRoot,
      );
      const agentEnd = handlers.get("agent_end");
      expect(agentEnd).toBeDefined();
      const findingNotices = () =>
        notifications.filter((message) =>
          message.startsWith("overseer: run-stale"),
        ).length;
      const run = async (): Promise<void> => {
        await agentEnd!({ type: "agent_end" }, ctx);
        await new Promise((resolve) => setImmediate(resolve));
      };

      await run();
      expect(
        findingNotices(),
        "the initial complete observation notifies once",
      ).toBe(1);
      expect(
        rpcRequests.length,
        "the initial complete observation auto-acts once",
      ).toBe(1);

      // Partial observation: the run artifact disappears from a failed read.
      rmSync(statusPath);
      await run();
      expect(
        findingNotices(),
        "a partial observation does not notify again",
      ).toBe(1);
      expect(rpcRequests.length).toBe(1);

      // Recovery: the same stale run returns; its suppression survived the
      // partial observation, so neither notification nor auto-action repeats.
      writeRun(tmp, "run-stale", staleStatus("run-stale"));
      await run();
      expect(
        findingNotices(),
        "suppression survives partial observation and recovery",
      ).toBe(1);
      expect(
        rpcRequests.length,
        "an auto-action is not repeated after recovery",
      ).toBe(1);

      // Genuine clearing on a complete observation re-arms notification and
      // the auto-action.
      writeRun(tmp, "run-stale", {
        ...staleStatus("run-stale"),
        lastUpdate: NOW,
      });
      await run();
      expect(findingNotices()).toBe(1);
      writeRun(tmp, "run-stale", staleStatus("run-stale"));
      await run();
      expect(
        findingNotices(),
        "a complete clearing observation re-arms the finding",
      ).toBe(2);
      expect(
        rpcRequests.length,
        "a re-armed finding repeats the auto-action once",
      ).toBe(2);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
      rmSync(sessionRoot, { recursive: true, force: true });
    }
  });
});
