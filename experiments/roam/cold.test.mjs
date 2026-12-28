// SPDX-License-Identifier: GPL-3.0-or-later
/* global URL, process */
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
for (const stop of [false, true])
  test(
    `ADR 0059 cold destination: ${stop ? "terminal fence" : "explicit reauthorization"}`,
    { timeout: 45000 },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "cold-"));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const pins = {
        peer: randomUUID(),
        destinationId: randomUUID(),
        delegation_id: randomUUID(),
        attempt_id: randomUUID(),
      };
      async function run(recovery, refusal) {
        const child = fork(
          new URL("./fence-fixture/cold.mjs", import.meta.url),
          [],
          { env: { ...process.env, TMPDIR: dir }, timeout: 20000 },
        );
        let result;
        child.once("message", (message) => {
          result = message;
        });
        const exit = once(child, "exit");
        child.send({ pins, recovery, stop, refusal });
        assert.deepEqual(await exit, [0, null], "controller exited cleanly");
        assert.ok(result, "controller supplied proof");
        return result;
      }
      const original = await run();
      if (!stop) {
        for (const [reason, alter] of [
          [
            "submission mismatch",
            (copy) => {
              copy.receipt.submission_id = "123456";
            },
          ],
          [
            "changed provider",
            (copy) => {
              copy.target.provider = randomUUID();
            },
          ],
        ]) {
          const copy = JSON.parse(JSON.stringify(original.recovery));
          alter(copy);
          assert.equal((await run(copy, reason)).refused, true, reason);
        }
      }
      const restored = await run(original.recovery);
      assert.notEqual(restored.pid, original.pid);
      if (stop) assert.equal(restored.refused, true);
      else
        assert.deepEqual(
          restored.first,
          original.expected,
          "new controller recovered the exact original decision and revision",
        );
    },
  );

const offlineMs =
  process.env.MESH_TRIAL_OVERNIGHT === "1" ? 9 * 60 * 60 * 1000 : 0;
for (const lose of [false, true])
  test(
    `ADR 0060 both controllers cold: ${lose ? "lost receipt" : "accepted receipt"}`,
    { timeout: 60000 + offlineMs },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "pair-"));
      t.after(() => rm(dir, { recursive: true, force: true }));
      const caller = randomUUID(),
        destinationId = randomUUID();
      async function generation(paths) {
        const child = fork(
          new URL("./fence-fixture/cold-pair.mjs", import.meta.url),
          [],
          { env: { ...process.env, TMPDIR: dir }, timeout: 18000 },
        );
        let result;
        child.once("message", (message) => {
          result = message;
        });
        const exit = once(child, "exit");
        child.send({ caller, destinationId, paths, lose });
        assert.deepEqual(
          await exit,
          [0, null],
          "paired controller exited cleanly",
        );
        assert.ok(result);
        return result;
      }
      const { paths, expected, pid } = await generation();
      if (offlineMs && !lose) {
        const began = performance.now(),
          wall = Date.now();
        t.diagnostic(
          `Both controllers stopped at ${new Date(wall).toISOString()}`,
        );
        process.stdout.write(
          `Cold interval started ${new Date(wall).toISOString()} after seed PID ${pid} exited.\n`,
        );
        while (performance.now() - began < offlineMs)
          await delay(
            Math.max(1, Math.ceil(offlineMs - (performance.now() - began))),
          );
        assert.ok(
          Date.now() - wall >= offlineMs,
          "wall clock must also confirm the full outage",
        );
        t.diagnostic(
          `Cold interval ${Math.floor(performance.now() - began)} ms; recovery starting ${new Date().toISOString()}`,
        );
      }
      const first = await generation(paths);
      assert.equal(first.calls, 1, "one handoff attempted");
      assert.deepEqual(first.originStarts, [paths.origin.session]);
      assert.deepEqual(first.destinationStarts, []);
      assert.ok(
        first.audit,
        "handoff reached durable settlement before receipt loss",
      );
      const { ack, proof } = first.audit;
      assert.equal(
        ack.requestId,
        `mesh.fence-fixture:${first.notice.requestId}`,
      );
      assert.equal(ack.conversation, paths.origin.conversation);
      assert.equal(ack.session, paths.origin.session);
      assert.equal(proof.submissionId, ack.submissionId);
      assert.equal(proof.inputs, "1");
      assert.equal(proof.answers, "1");
      assert.equal(proof.text, "A delegated attempt needs input.");
      assert.equal(proof.plugin, "mesh.fence-fixture");
      assert.equal(first.notice.delegationId, expected.delegation_id);
      assert.equal(first.notice.attemptId, expected.attempt_id);
      assert.equal(first.notice.outcome.requestId, expected.outcome.request_id);
      assert.equal(first.disposition, lose ? "unknown" : "accepted");
      assert.equal(first.notice.state, first.disposition);
      const second = await generation(paths);
      assert.equal(new Set([pid, first.pid, second.pid]).size, 3);
      assert.equal(second.disposition, "not-reserved");
      assert.equal(
        second.calls,
        0,
        "cold restart cannot resubmit a consumed notice",
      );
      assert.deepEqual(second.notice, first.notice);
      assert.deepEqual(second.originStarts, []);
      assert.deepEqual(second.destinationStarts, []);
    },
  );
