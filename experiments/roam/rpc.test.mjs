// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal, fetch */
import { prepare, runCheck, passing } from "./rpc-fixture/check.mjs";
import { makeView } from "./rpc-fixture/view.mjs";
import { inspect, packagedStore } from "./rpc-fixture/overseer.mjs";
import { env } from "node:process";
import { randomBytes } from "node:crypto";
import { pairedExchange } from "./rpc-fixture/paired.mjs";
import { access, realpath, mkdtemp, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { PHONE, DESKTOP } from "@earendil-works/pi-roam/v1/testing";
import {
  observe,
  auditDestination,
  freshAgent,
  controller,
} from "./rpc-fixture/agent.mjs";
import { stage } from "./rpc-fixture/trial.mjs";
import { makeHost } from "./fence-fixture/host.mjs";
import { choose } from "./fence-fixture/inbox-browser.mjs";

async function paired(t, lifetime = 60000) {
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
    lease: {
      ledger: await realpath(await mkdtemp(join(env.TMPDIR, "grant-"))),
      expires: Date.now() + lifetime,
      listen: peer,
      client: { host, fingerprint256: client.fingerprint256 },
      tls: { ...server, ca },
    },
  });
  await assert.rejects(
    fetch(
      `http://127.0.0.1:${local.lease.bootstrapPort}/.well-known/agent-card.json`,
      { signal: AbortSignal.timeout(2000) },
    ),
    /fetch failed/,
    "bootstrap cannot serve HTTP",
  );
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
    `ADR 0105 Roam → real Pi RPC: ${mode}`,
    { timeout: 60000 },
    async (t) => {
      const agent = mode === "complete" ? await paired(t) : await freshAgent(t);
      let flow;
      const receiptView = await makeView();
      const origin = await makeHost(
        t,
        (target) => flow.authority(target),
        ["One response"],
        undefined,
        { packagedStore, receiptView },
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
        receiptView,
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
      async function act(index, choice, choices, afterAnswer) {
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
          { viewport: job ? PHONE : DESKTOP, choices, afterAnswer },
        );
      }
      await act(0, "Start once", undefined, async (desktop, url) => {
        await Promise.race([
          steps[1].promise,
          finished.then((outcome) => {
            throw outcome.error ?? Error("no held job");
          }),
        ]);
        await desktop.open(`${url}/?app=mesh.codec.result`);
        const status = async (state) =>
          desktop.wait(
            `document.querySelector('[data-codec="${state}"]')!==null`,
          );
        await status("held");
        await desktop.evaluate("window.sameReceiptDocument=true");
        await act(
          1,
          { abort: "Abort run", stop: "Stop job", leave: "Do not authorize" }[
            mode
          ] ?? "Steer once",
          ["Steer once", "Abort run", "Stop job", "Do not authorize"],
        );

        assert.equal(agent.starts(), 1);
        assert.deepEqual(origin.starts, []);

        if (!["abort", "stop", "leave"].includes(mode)) {
          await status("queued");
          await act(
            2,
            mode === "decline" ? "Do not authorize" : "Run tests once",
          );
        }
        const result = await finished;
        await status(result.error ? "unknown" : result.value);
        assert.equal(
          await desktop.evaluate("window.sameReceiptDocument"),
          true,
        );
        assert.equal(
          await desktop.evaluate(
            'document.body.innerText.includes("27 passed, 0 skipped")',
          ),
          ["complete", "notify"].includes(mode),
        );
      });
      const { job_id, pid } = flow.job();
      const intervened = ["abort", "stop", "leave"].includes(mode);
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
        await assert.rejects(access(join(agent.project, "report.json")), {
          code: "ENOENT",
        });
    },
  );

test("ADR 0105: reject suite replacement, missing cases and skips", async () => {
  const dir = await realpath(await mkdtemp(join(env.TMPDIR, "pin-check-")));
  await prepare(join(env.M7_ROOT, "experiments/roam"), dir);
  const tap = await runCheck(dir);
  assert.throws(
    () => passing(tap.replace("ok 27 -", "ok 26 -")),
    /complete passing/,
  );
  assert.throws(
    () => passing(tap.replace("# skipped 0", "# skipped 1")),
    /complete passing/,
  );
  const path = join(dir, "suite/inference-codec.test.mjs");
  await rename(path, path + ".original");
  await writeFile(path, 'throw Error("should not execute")', { flag: "wx" });
  await assert.rejects(runCheck(dir), /Reviewed suite pin changed/);
});

test(
  "ADR 0109 origin disappearance expires held Pi and spent grant cannot reopen",
  { timeout: 25000 },
  async (t) => {
    const agent = await paired(t, 7000);
    const job = await agent.call("process.spawn", {
      cwd: agent.project,
      project: "trial",
      interactive: true,
      prompt: `Run codec suite 5425334 · ${agent.nonce}`,
    });
    await observe(
      async () =>
        (await agent.call("session.decisions", { job_id: job.job_id }))
          .decisions.length === 1,
      "must have a real pending question before disconnect",
    );
    assert.equal(agent.starts(), 1);
    assert.equal(
      await agent.lease.done,
      "closed",
      "lease expiry must observe terminal exit",
    );
    await assert.rejects(
      agent.call("process.list", {}),
      /ECONNREFUSED/,
      "expired listener refuses new clients",
    );
    await assert.rejects(access(join(agent.project, "report.json")), {
      code: "ENOENT",
    });
  },
);
test("ADR 0109 restart cannot rearm the same nonce even with time remaining", async (t) => {
  const agent = await paired(t);
  assert.equal(await agent.lease.close(), "closed");
  await assert.rejects(
    agent.reopen(),
    { code: "EEXIST" },
    "reservation survives listener closure",
  );
});
