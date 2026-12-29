// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { inspect, packagedStore } from "./rpc-fixture/overseer.mjs";
import { env } from "node:process";
import { randomBytes } from "node:crypto";
import { attachTrial, pairedExchange } from "./rpc-fixture/paired.mjs";
import { access, mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { PHONE, DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import {
  auditDestination,
  freshAgent,
  controller,
} from "./rpc-fixture/agent.mjs";
import { stage } from "./rpc-fixture/trial.mjs";
import { makeHost } from "./fence-fixture/host.mjs";
import { choose } from "./fence-fixture/inbox-browser.mjs";

async function paired(t) {
  const {
    makeRoamPki,
    loopback: host,
    tempLoopbackPort,
  } = await import(
    join(env.M7_ROOT, "packages/agent/test/roam-tls-fixture.ts")
  );
  const {
    agent: server,
    client,
    unmapped,
    ca,
  } = await makeRoamPki(await mkdtemp(join(env.TMPDIR, "pin-")));
  const peer = {
    host,
    port: await tempLoopbackPort(),
    fingerprint256: server.fingerprint256,
  };
  const key = randomBytes(32);
  const local = await freshAgent(t, {
    key,
    attach: attachTrial(
      t,
      peer,
      { host, fingerprint256: client.fingerprint256 },
      { ...server, ca },
    ),
  });
  const auth = { id: local.id, peerId: local.peerId, key };
  const tryList = async (link) => link.call("process.list", {});
  const channel = pairedExchange(peer, { ...client, ca });
  const remote = controller(auth, channel);
  assert.deepEqual(await tryList(remote), { jobs: [] });
  await assert.rejects(
    tryList(
      controller(
        auth,
        pairedExchange(
          { ...peer, fingerprint256: client.fingerprint256 },
          { ...client, ca },
        ),
      ),
    ),
    /exact disposable peer/,
  );
  await assert.rejects(
    tryList(controller(auth, pairedExchange(peer, { ...unmapped, ca }))),
    /ECONNRESET|socket hang up/,
  );
  await assert.rejects(
    tryList(controller({ ...auth, key: randomBytes(32) }, channel)),
    /401|403|refused -32100/,
  );
  return { ...local, ...remote };
}
for (const mode of [
  "complete",
  "notify",
  "abort",
  "stop",
  "withdraw",
  "leave",
  "decline",
  "lost",
])
  test(
    `ADR 0102 Roam → real Pi RPC: ${mode}`,
    { timeout: 60000 },
    async (t) => {
      const agent = mode === "complete" ? await paired(t) : await freshAgent(t);
      let flow;
      const origin = await makeHost(
        t,
        (target) => flow.authority(target),
        ["One response"],
        undefined,
        { packagedStore },
      );
      const call = async (skill, args) => {
        const response = await agent.call(skill, args);
        if (mode === "lost" && skill === "session.decision.respond")
          throw Error("Receipt lost after write");
        return response;
      };
      flow = await stage(
        origin,
        { ...agent, call },
        AbortSignal.timeout(48000),
        mode === "notify" ? "notification-only" : "automatic",
      );
      const steps = Array.from({ length: 3 }, () => Promise.withResolvers());
      let offered = 0;
      const finished = flow
        .run((id) => steps[offered++].resolve(id))
        .then(
          (value) => ({ value }),
          (error) => ({ error }),
        );
      assert.equal(await flow.run(), "spent");
      let submission;
      async function act(index, choice, choices) {
        const request = await Promise.race([
          steps[index].promise,
          finished.then((outcome) => {
            throw (
              outcome.error ??
              Error(`Ended before question ${index}: ${outcome.value}`)
            );
          }),
        ]);
        if (index === 2 && mode === "withdraw") agent.withdraw();
        const job = flow.job();
        if (index === 1) submission = await inspect(origin, flow);
        await choose(
          origin,
          request,
          flow.attemptId,
          choice,
          job ? [job.job_id, job.session_id, agent.nonce] : [agent.nonce],
          { viewport: job ? PHONE : DESKTOP, choices },
        );
      }
      await act(0, "Start once");
      await act(
        1,
        { abort: "Abort run", stop: "Stop job", leave: "Do not authorize" }[
          mode
        ] ?? "Steer once",
        ["Steer once", "Abort run", "Stop job", "Do not authorize"],
      );
      const { job_id, pid } = flow.job();
      assert.equal(agent.starts(), 1);
      assert.deepEqual(origin.starts, []);
      const intervened = ["abort", "stop", "leave"].includes(mode);
      if (!intervened) {
        await act(
          2,
          mode === "decline" ? "Do not authorize" : "Approve marker once",
        );
      }
      const { value, error } = await finished;
      if (mode === "withdraw")
        assert.match(error.message, /session.decisions refused -32102/);
      else if (mode === "lost")
        assert.match(error.message, /Receipt lost after write/);
      else {
        if (error) throw error;
        assert.equal(
          value,
          {
            abort: "aborted",
            stop: "stopped",
            leave: "denied",
            decline: "denied",
            notify: "notification-only",
          }[mode] ?? "accepted",
        );
      }
      assert.equal(offered, intervened ? 2 : 3);
      assert.equal(await flow.run(), "spent");
      for (const [skill, expected] of [
        ["session.enqueue", !intervened],
        ["session.abort", mode === "abort"],
        ["process.stop", mode === "stop"],
      ])
        assert.equal(
          agent.calls.filter((s) => s === skill).length,
          Number(expected),
          `only selected control: ${skill}`,
        );
      if (["complete", "notify", "lost"].includes(mode))
        await auditDestination(agent);
      if (mode === "notify") {
        assert.equal((await flow.notice()).state, "notification-only");
        assert.deepEqual(origin.starts, []);
      } else if (mode === "complete") {
        assert.equal((await flow.notice()).state, "accepted");
        assert.deepEqual(origin.starts, [origin.session]);
      } else {
        assert.deepEqual(origin.starts, []);
        assert.ok(!(await flow.notice()), "no unverified notice");
      }
      assert.equal(
        await inspect(
          origin,
          flow,
          mode === "complete"
            ? "accepted"
            : mode === "notify"
              ? "notification-only"
              : undefined,
        ),
        submission,
        "stable RPC input entry",
      );
      if (mode !== "stop")
        assert.deepEqual(await agent.call("process.stop", { job_id }), {
          job_id,
          pid,
          state: "exited",
        });
      assert.equal(agent.calls.filter((s) => s === "process.spawn").length, 1);
      assert.equal(
        agent.calls.filter((s) => s === "session.decision.respond").length,
        Number(["complete", "notify", "lost"].includes(mode)),
        "no repeated decision",
      );
      if (!["complete", "notify", "lost"].includes(mode))
        await assert.rejects(access(join(agent.project, "approved.txt")), {
          code: "ENOENT",
        });
    },
  );
