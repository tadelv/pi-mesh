// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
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
  "decline",
  "lost",
])
  test(
    `ADR 0102 Roam → real Pi RPC: ${mode}`,
    { timeout: 60000 },
    async (t) => {
      const agent = mode === "complete" ? await paired(t) : await freshAgent(t);
      let flow;
      const origin = await makeHost(t, (target) => flow.authority(target), [
        "One response",
      ]);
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
      const act = async (action, choice) => {
        const offer = await flow[action]();
        assert.throws(() => flow[action](), /spent/);
        const job = flow.job();
        const done = offer.done.then(
          (value) => ({ value }),
          (error) => ({ error }),
        );
        await choose(
          origin,
          offer.request,
          flow.attemptId,
          choice,
          job ? [job.job_id, job.session_id] : [agent.nonce],
          { viewport: job ? PHONE : DESKTOP },
        );
        const outcome = await done;
        if (outcome.error) throw outcome.error;
        return outcome.value;
      };
      assert.equal(await act("start", "Start once"), "held");
      const { job_id, pid } = flow.job();
      assert.equal(agent.starts(), 1);
      assert.deepEqual(origin.starts, []);
      if (mode === "abort" || mode === "stop") {
        assert.equal(
          await act(mode, mode === "stop" ? "Stop job" : "Abort run"),
          mode === "stop" ? "stopped" : "aborted",
        );
      } else {
        assert.equal(await act("steer", "Steer once"), "queued");
        if (mode === "withdraw") {
          agent.withdraw();
          await assert.rejects(
            act("confirm", "Approve marker once"),
            /session.decisions refused -32102/,
          );
        } else if (mode === "decline")
          assert.equal(await act("confirm", "Do not authorize"), "denied");
        else if (mode === "lost")
          await assert.rejects(
            act("confirm", "Approve marker once"),
            /Receipt lost after write/,
          );
        else
          assert.equal(
            await act("confirm", "Approve marker once"),
            mode === "notify" ? "notification-only" : "accepted",
            "verified answer automatically continued origin",
          );
      }
      assert.equal(await flow.follow(), "closed");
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
