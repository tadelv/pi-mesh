// SPDX-License-Identifier: GPL-3.0-or-later
import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { codecGrant } from "../src/codec-grant.js";
import { SkillRegistry } from "../src/skills.js";
function fixture() {
  const control = randomUUID(),
    local = randomUUID(),
    nonce = randomUUID(),
    cwd = "/dedicated/test",
    job_id = randomUUID(),
    session_id = randomUUID(),
    handle = randomUUID();
  const controller = new AbortController();
  const inner = new SkillRegistry(true);
  const spawn = vi.fn(async () => ({ job_id, session_id, pid: 44 }));
  const stop = vi.fn(async () => ({ job_id, pid: 44, state: "exited" }));
  const steer = vi.fn(async () => ({ disposition: "queued" }));
  const approve = vi.fn(async () => ({ receipt: { handle } }));
  inner
    .registerExecution("process.spawn", spawn)
    .register("process.stop", stop)
    .registerExecution("session.enqueue", steer)
    .registerExecution("session.decision.respond", approve)
    .registerExecution("session.decisions", async () => ({
      decisions: [
        {
          job_id,
          handle,
          method: "confirm",
          message: nonce,
          title: "Run pinned codec suite?",
          authority: "owner",
          answerable: true,
        },
      ],
    }))
    .register("session.read", async () => ({ entries: [] }));
  const scope = codecGrant(inner, {
    control,
    local,
    nonce,
    cwd,
    signal: controller.signal,
  });
  const call = (skill: string, args: object) =>
    scope.invoke(skill, {
      _peerId: control,
      _localPeerId: local,
      _principalKind: "control",
      ...args,
    });
  const start = (extra = {}) =>
    call("process.spawn", {
      cwd,
      project: "trial",
      interactive: true,
      prompt: `Run codec suite 5425334 · ${nonce}`,
      ...extra,
    });
  const enqueue = () =>
    call("session.enqueue", {
      job_id,
      mode: "steer",
      message: `Include pass and skip counts · ${nonce}`,
    });
  const answer = (id: string = handle) =>
    call("session.decision.respond", {
      job_id,
      handle: id,
      answer: { kind: "confirm", value: true },
    });
  return {
    start,
    scope,
    call,
    spawn,
    stop,
    steer,
    approve,
    controller,
    job_id,
    session_id,
    enqueue,
    answer,
  };
}
const refused = /Outside the single codec grant/;
it("requires exact paired origin, destination and fixed assignment before any dispatch", async () => {
  const { start, spawn, scope } = fixture();
  for (const extra of [
    { _principalKind: "peer" },
    { _peerId: randomUUID() },
    { _localPeerId: randomUUID() },
    { cwd: "/" },
    { model: "other" },
    { prompt: "different" },
  ])
    await expect(start(extra)).rejects.toThrow(refused);
  expect(scope.has("session.resume")).toBe(false);
  expect(spawn).not.toHaveBeenCalled();
  const result = start();
  await expect(start()).rejects.toThrow(refused);
  await result;
  expect(spawn).toHaveBeenCalledTimes(1);
});
it("losing spawn receipt consumes the single start", async () => {
  const { start, spawn } = fixture();
  spawn.mockRejectedValueOnce(Error("lost"));
  await expect(start()).rejects.toThrow("lost");
  await expect(start()).rejects.toThrow(refused);
  expect(spawn).toHaveBeenCalledTimes(1);
});
it("only the bound job and session are visible; stop shares one receipt", async () => {
  const { start, call, stop, job_id, session_id, controller } = fixture();
  await start();
  await expect(call("session.read", { id: randomUUID() })).rejects.toThrow(
    refused,
  );
  await expect(call("session.read", { id: session_id })).resolves.toEqual({
    entries: [],
  });
  await expect(call("process.stop", { job_id: randomUUID() })).rejects.toThrow(
    refused,
  );
  const end = () => call("process.stop", { job_id });
  await expect(Promise.all([end(), end()])).resolves.toEqual(
    Array(2).fill({ job_id, pid: 44, state: "exited" }),
  );
  expect(stop).toHaveBeenCalledTimes(1);
  controller.abort();
  await expect(end()).rejects.toThrow(refused);
});
it("requires the original question and queued correction, never replays an uncertain answer", async () => {
  const { start, call, job_id, enqueue, answer, approve, steer } = fixture();
  await start();
  await expect(enqueue()).rejects.toThrow(refused);
  await call("session.decisions", { job_id });
  await expect(answer()).rejects.toThrow(refused);
  await enqueue();
  await expect(enqueue()).rejects.toThrow(refused);
  expect(steer).toHaveBeenCalledTimes(1);
  await expect(answer(randomUUID())).rejects.toThrow(refused);
  approve.mockRejectedValueOnce(Error("unknown"));
  await expect(answer()).rejects.toThrow("unknown");
  await expect(answer()).rejects.toThrow(refused);
  expect(approve).toHaveBeenCalledTimes(1);
});
