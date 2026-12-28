// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import {
  createIntercomFrameReader,
  encodeIntercomFrame,
  probeIntercomBroker,
} from "../../packages/agent/dist/index.js";

const brokerEntry = process.env.M6_BROKER_ENTRY;
const tsxLoader = process.env.M6_TSX_LOADER;

async function until(clause, probe) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await probe();
    if (result) return result;
    await delay(25);
  }
  assert.fail(clause);
}

async function client(t, path, cwd, name, id = randomUUID()) {
  const socket = connect(path);
  const frames = [];
  t.after(() => socket.destroy());
  socket.on(
    "data",
    createIntercomFrameReader(
      (frame) => frames.push(frame),
      (err) => socket.destroy(err),
    ),
  );
  await once(socket, "connect");
  const write = (value) => socket.write(encodeIntercomFrame(value));
  const received = (clause, match) => until(clause, () => frames.find(match));
  const now = Date.now();
  write({
    type: "register",
    sessionId: id,
    session: {
      cwd,
      name,
      model: "fixture",
      pid: process.pid,
      startedAt: now,
      lastActivity: now,
    },
  });
  const registration = await received(
    "stock broker registers the exact fixture ID",
    (frame) => frame.type === "registered" && frame.sessionId === id,
  );
  assert.ok(
    registration.features.includes("exact-send-v1"),
    "stock broker advertises exact-send-v1",
  );
  return { id, frames, write, received };
}

test(
  "Intercom 0.19 exact pin bypasses mailboxes only when to cannot identify a disconnected endpoint",
  {
    skip:
      !brokerEntry || !tsxLoader
        ? "set M6_BROKER_ENTRY and M6_TSX_LOADER"
        : false,
    timeout: 15_000,
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "m6b."));
    const path = join(dir, "intercom/broker.sock");
    const broker = spawn(
      process.execPath,
      ["--import", tsxLoader, brokerEntry],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          TMPDIR: dir,
          PI_CODING_AGENT_DIR: dir,
        },
        stdio: "ignore",
      },
    );
    const exited = once(broker, "exit");
    t.after(async () => {
      broker.kill();
      await exited;
      await rm(dir, { recursive: true, force: true });
    });
    await until("real disposable broker probes healthy", () =>
      probeIntercomBroker(path, 100),
    );

    const first = await client(t, path, dir, "Same title");
    const decoy = await client(t, path, dir, "Same title");
    const sender = await client(t, path, dir, "Test sender");
    const another = await client(t, path, dir, "Test sender");
    const requestId = randomUUID();
    sender.write({ type: "list", requestId });
    const list = await sender.received(
      "stock broker lists both real endpoints",
      (frame) => frame.type === "sessions" && frame.requestId === requestId,
    );
    const targetEpoch = list.sessions.find(
      ({ id }) => id === first.id,
    )?.endpointEpoch;
    assert.ok(
      targetEpoch,
      "stock list contains the target's broker-assigned epoch",
    );
    assert.ok(
      list.sessions.some(({ id }) => id === decoy.id),
      "stock list contains the separate same-title endpoint",
    );

    const send = (to, from = sender) => {
      const id = randomUUID();
      from.write({
        type: "send",
        to,
        targetId: first.id,
        targetEpoch,
        message: {
          id,
          timestamp: Date.now(),
          content: { text: "Disposable exact-address probe" },
        },
      });
      return id;
    };
    const warm = send(" ");
    const firstFrame = await first.received(
      "positive control: exact mode reaches the pinned live socket",
      (frame) => frame.message?.id === warm,
    );
    const secondId = send(" ", another);
    const secondFrame = await first.received(
      "second local broker client can send the same display label",
      (frame) => frame.message?.id === secondId,
    );
    assert.notEqual(
      firstFrame.from.id,
      secondFrame.from.id,
      "the samples came from separate local connections",
    );
    assert.equal(
      firstFrame.from.name,
      secondFrame.from.name,
      "broker display labels do not authenticate a mesh sender",
    );
    const replacement = await client(t, path, dir, "Same title", first.id);
    const stale = send(" ");
    const rebound = await sender.received(
      "exact mode refuses a stale broker epoch",
      (frame) => frame.messageId === stale,
    );
    assert.equal(
      rebound.code,
      "E_TARGET_REBOUND",
      "a reconnected id does not inherit a send to the old endpoint",
    );
    assert.ok(
      !replacement.frames.some((frame) => frame.message?.id === stale),
      "the replacement did not receive the stale send",
    );
    replacement.write({ type: "unregister" });
    await sender.received(
      "target leaves before the next stock broker send",
      (frame) => frame.type === "session_left" && frame.sessionId === first.id,
    );
    const refused = send(" ");
    const failure = await sender.received(
      "exact mode refuses the departed target",
      (frame) => frame.messageId === refused,
    );
    assert.equal(
      failure.code,
      "E_TARGET_NOT_FOUND",
      "exact mode does not enqueue or substitute a decoy",
    );

    const legacy = send(first.id);
    await decoy.received(
      "positive control: sending with legacy to would deliver to the same-title mailbox",
      (frame) => frame.message?.id === legacy,
    );
    assert.ok(
      !decoy.frames.some((frame) => frame.message?.id === refused),
      "the previously refused exact send never reaches the decoy",
    );
  },
);
