// SPDX-License-Identifier: GPL-3.0-or-later
import { Placement } from "./fence-fixture/contract.ts";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { makeDestination } from "./fence-fixture/destination.mjs";
const peer = randomUUID();
const request = () => ({
  delegation_id: randomUUID(),
  attempt_id: randomUUID(),
});
for (const mode of ["allowed", "revoked", "withdrawn"])
  test(`ADR 0050 destination grant: ${mode}`, { timeout: 30000 }, async (t) => {
    const tuple = request();
    const destination = await makeDestination(t, { peer, ...tuple });
    const { host, place } = destination;
    let checks = 0;
    function recheck() {
      checks++;
      if (checks === 2 && mode === "revoked")
        throw Error("Revoked at exact claim");
    }
    for (const [who, input] of [
      [randomUUID(), tuple],
      [peer, { ...tuple, delegation_id: randomUUID() }],
      [peer, { ...tuple, attempt_id: randomUUID() }],
    ])
      await assert.rejects(
        place(who, input, recheck),
        /approval unavailable/,
        "matching origin and both IDs required",
      );
    assert.equal(checks, 0);
    assert.deepEqual((await host.runner()).pids(), []);
    if (mode === "withdrawn") {
      destination.withdraw();
      await assert.rejects(place(peer, tuple, recheck), /approval unavailable/);
      assert.deepEqual((await host.runner()).pids(), []);
      return;
    }
    const pending = place(peer, tuple, recheck);
    await assert.rejects(
      place(peer, tuple, recheck),
      /approval unavailable/,
      "one operator approval consumed synchronously",
    );
    if (mode === "allowed") {
      const receipt = await pending;
      assert.deepEqual(receipt, {
        ...tuple,
        session_id: host.session,
        submission_id: receipt.submission_id,
      });
      assert.match(receipt.submission_id, /^[1-9][0-9]*$/);
    } else
      await assert.rejects(
        pending,
        /Revoked at exact claim/,
        "revoking during wake prevents placement",
      );
    assert.equal(
      checks,
      2,
      "grant checked before wake and in current worker claim",
    );
    assert.equal(
      (await host.runner()).pids().length,
      1,
      "claim was evaluated on a live worker",
    );
    const audit = await host.root(async (ctx) => {
      const target = { conversation: host.conversation };
      const control = await ctx.get(SessionControl, { session: host.session });
      for (let i = 0; i < 80; i++) {
        const answer = await control.answer({ ...target, entries: 10 }, ctx);
        if (
          answer.state === "idle" &&
          (mode === "revoked" || answer.answers.length)
        )
          return (await ctx.get(Placement, { session: host.session })).audit(
            target,
            ctx,
          );
        await wait(25);
      }
      assert.fail("scripted destination did not settle");
    });
    assert.equal(
      audit.inputs,
      mode === "allowed" ? "1" : "0",
      "no durable input under a revoked claim",
    );
    assert.equal(
      audit.text,
      mode === "allowed" ? "Report the isolated test decision." : "",
      "only destination-installed work may run",
    );
    assert.equal(await destination.stop(), true);
    await host.restart();
    await assert.rejects(
      place(peer, tuple, recheck),
      /approval unavailable/,
      "restart cannot revive authorization",
    );
    assert.deepEqual((await host.runner()).pids(), []);
  });
