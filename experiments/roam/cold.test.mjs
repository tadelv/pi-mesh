// SPDX-License-Identifier: GPL-3.0-or-later
/* global URL, process */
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
