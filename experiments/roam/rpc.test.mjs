// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { access } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { PHONE, DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import { freshAgent } from "./rpc-fixture/agent.mjs";
import { stage } from "./rpc-fixture/trial.mjs";
import { makeHost } from "./fence-fixture/host.mjs";
import { choose } from "./fence-fixture/inbox-browser.mjs";

for (const mode of ["complete", "abort", "stop", "withdraw", "decline", "lost"])
  test(
    `ADR 0102 Roam → real Pi RPC: ${mode}`,
    { timeout: 60000 },
    async (t) => {
      const agent = await freshAgent(t);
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
            "accepted",
            "verified answer automatically continued origin",
          );
      }
      assert.equal(await flow.follow(), "closed");
      if (mode === "complete") {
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
        Number(["complete", "lost"].includes(mode)),
        "no repeated decision",
      );
      if (!["complete", "lost"].includes(mode))
        await assert.rejects(access(join(agent.project, "approved.txt")), {
          code: "ENOENT",
        });
    },
  );
