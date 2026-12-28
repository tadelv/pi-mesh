// SPDX-License-Identifier: GPL-3.0-or-later
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, symlink, rename } from "node:fs/promises";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import {
  holdRoamBrokers,
  createIntercomFrameReader,
  encodeIntercomFrame,
  IntercomClient,
} from "../src/intercom.js";

// Like stock, health needs no registration, list needs one, and an
// unscoped requester sees only its own scope (including itself).
async function broker(path: string, ignoreScope = false) {
  const active = new Map<Socket, { id: string; scope: unknown }>();
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("close", () => active.delete(socket));
    socket.on(
      "data",
      createIntercomFrameReader(
        (value) => {
          const msg = value as Record<string, unknown>;
          const send = (o: object) => socket.write(encodeIntercomFrame(o));
          const { requestId } = msg;
          if (msg.type === "health" && typeof requestId === "string")
            send({
              type: "health_ok",
              requestId,
              protocol: "pi-intercom",
              version: 1,
            });
          else if (
            msg.type === "register" &&
            !active.has(socket) &&
            (msg.session as { status?: string })?.status === "mesh-relay"
          ) {
            const id = randomUUID();
            active.set(socket, {
              id,
              scope: ignoreScope ? undefined : msg.scopeId,
            });
            send({
              type: "registered",
              sessionId: id,
              features: ["exact-send-v1"],
            });
          } else if (
            msg.type === "list" &&
            active.has(socket) &&
            typeof requestId === "string"
          ) {
            const scope = active.get(socket)?.scope;
            send({
              type: "sessions",
              requestId,
              sessions: [...active.values()]
                .filter((r) => r.scope === scope)
                .map(({ id }) => ({
                  id,
                  cwd: ".",
                  pid: process.pid,
                  model: "pi-mesh",
                  startedAt: 1,
                  lastActivity: 1,
                })),
            });
          } else socket.destroy();
        },
        () => socket.destroy(),
      ),
    );
  });
  server.listen(path);
  await once(server, "listening");
  return {
    active,
    stop: async () => {
      if (!server.listening) return;
      for (const s of active.keys()) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

it("pins a private relay per broker, refuses partial operation, and recovers only after both paths return", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rh."));
  const socketPath = join(dir, "a");
  const secondarySocketPath = join(dir, "b");
  const opts = { socketPath, secondarySocketPath, available: true };
  const primary = await broker(socketPath);
  let secondary = await broker(secondarySocketPath);
  let pair: Awaited<ReturnType<typeof holdRoamBrokers>> | undefined;
  try {
    const alias = join(dir, "alias");
    await symlink(socketPath, alias);
    await expect(
      holdRoamBrokers({ ...opts, secondarySocketPath: alias }, () => {}),
    ).rejects.toThrow("distinct sockets");
    const events: string[] = [];
    pair = await holdRoamBrokers(opts, (msg) => events.push(msg));
    const client = new IntercomClient(pair.options);
    expect(
      await client.listSessions(),
      "ordinary listing includes only the real requester",
    ).toHaveLength(1);
    await vi.waitFor(() =>
      expect(
        [...primary.active.values()].filter((x) => x.scope),
        "primary has private transport",
      ).toHaveLength(1),
    );
    expect(
      [...secondary.active.values()].filter((x) => x.scope),
      "secondary has private transport",
    ).toHaveLength(1);
    const moved = join(dir, "moved");
    await rename(secondarySocketPath, moved);
    await symlink(socketPath, secondarySocketPath);
    await expect(
      client.listSessions(),
      "rebound path must invalidate the still-connected holder before polling",
    ).rejects.toThrow("broker pair unavailable");
    await rm(secondarySocketPath);
    await rename(moved, secondarySocketPath);
    await secondary.stop();
    await vi.waitFor(() => expect(events[0]).toContain("unavailable"), {
      timeout: 2500,
    });
    await expect(
      client.listSessions(),
      "primary may not appear healthy alone",
    ).rejects.toThrow("broker pair unavailable");
    const existing = [...primary.active.keys()];
    expect(existing).toHaveLength(1);
    existing[0]?.destroy();
    await vi.waitFor(
      () =>
        expect(
          [...primary.active.keys()].some((s) => !existing.includes(s)),
          "maintain surviving registration even without secondary",
        ).toBe(true),
      { timeout: 3200 },
    );
    secondary = await broker(secondarySocketPath);
    await vi.waitFor(() => expect(events[1]).toContain("restored"), {
      timeout: 4500,
    });
    expect(await client.listSessions()).toHaveLength(1);
    await pair.close();
    await vi.waitFor(() =>
      expect(
        primary.active.size + secondary.active.size,
        "shutdown releases both",
      ).toBe(0),
    );
    await expect(client.listSessions()).rejects.toThrow(
      "broker pair unavailable",
    );
  } finally {
    await pair?.close();
    await primary.stop();
    await secondary.stop();
    await rm(dir, { recursive: true, force: true });
  }
}, 12000);

it("refuses brokers ignoring scope and unwinds the healthy registration", async () => {
  const dir = await mkdtemp(join(tmpdir(), "rh."));
  const socketPath = join(dir, "a");
  const secondarySocketPath = join(dir, "b");
  const primary = await broker(socketPath);
  const secondary = await broker(secondarySocketPath, true);
  try {
    await expect(
      holdRoamBrokers(
        { socketPath, secondarySocketPath, available: true },
        () => {},
      ),
    ).rejects.toThrow("scoped transport isolation");
    await vi.waitFor(() =>
      expect(
        primary.active.size + secondary.active.size,
        "partial startup unwinds both",
      ).toBe(0),
    );
  } finally {
    await primary.stop();
    await secondary.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
