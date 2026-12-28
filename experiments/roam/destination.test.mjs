// SPDX-License-Identifier: GPL-3.0-or-later
import { Fence, Placement } from "./fence-fixture/contract.ts";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { makeDestination } from "./fence-fixture/destination.mjs";
const peer = randomUUID(),
  destinationId = randomUUID();
const request = () => ({
  delegation_id: randomUUID(),
  attempt_id: randomUUID(),
});
for (const mode of ["allowed", "revoked", "withdrawn"])
  test(`ADR 0050 destination grant: ${mode}`, { timeout: 30000 }, async (t) => {
    const tuple = request();
    const destination = await makeDestination(t, {
      peer,
      destinationId,
      ...tuple,
    });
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
    let accepted;
    if (mode === "allowed") {
      const receipt = await pending;
      accepted = receipt;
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
      await destination.observed(),
      mode === "allowed",
      "publish only explicit work outcomes",
    );
    assert.equal(
      checks,
      mode === "allowed" ? 3 : 2,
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
    assert.equal(
      audit.outcome,
      mode === "allowed" ? "input-required" : "unknown",
      "the explicit tool declaration, not an idle answer",
    );
    if (accepted) {
      const read = () =>
        destination.read(peer, tuple, accepted.submission_id, recheck);
      const report = await read();
      assert.equal(
        report.peerId,
        destinationId,
        "projection names destination, never the caller",
      );
      assert.equal(report.outcome.kind, "input-required");
      assert.ok(report.outcome.requestId);
      assert.equal(
        await destination.read(peer, tuple, "999999", recheck),
        null,
        "different submission has no projection",
      );
      await assert.rejects(
        destination.read(randomUUID(), tuple, accepted.submission_id, recheck),
        /approval unavailable/,
      );
      await host.restart();
      assert.deepEqual(
        await read(),
        report,
        "passive projection survives worker loss and restart",
      );
      assert.deepEqual(
        (await host.runner()).pids(),
        [],
        "read does not wake worker",
      );
    }
    assert.equal(await destination.stop(), true);
    await host.restart();
    await assert.rejects(
      place(peer, tuple, recheck),
      /approval unavailable/,
      "restart cannot revive authorization",
    );
    assert.deepEqual((await host.runner()).pids(), []);
  });

const declare = (kind) =>
  `\u0001call report_attempt ${JSON.stringify({ kind })}`;
for (const [label, script, expected] of [
  ["text-only decision", ["input-required"], null],
  ["false success", ["Work completed"], null],
  [
    "contradictory claims",
    [declare("failed"), declare("completed"), "done"],
    null,
  ],
  [
    "reported completion",
    [declare("completed"), "not the evidence"],
    "completed",
  ],
  ["reported failure", [declare("failed"), "Work completed"], "failed"],
])
  test(`ADR 0051 exact outcome: ${label}`, { timeout: 20000 }, async (t) => {
    const tuple = request();
    const destination = await makeDestination(
      t,
      { peer, destinationId, ...tuple },
      script,
    );
    const receipt = await destination.place(peer, tuple, () => {});
    assert.equal(
      await destination.observed(),
      expected !== null,
      "only a single explicit report is actionable",
    );
    const result = await destination.read(
      peer,
      tuple,
      receipt.submission_id,
      () => {},
    );
    assert.deepEqual(
      result?.outcome ?? null,
      expected === null ? null : { kind: expected },
      "words, idle and placement are not outcome evidence",
    );
    assert.equal(await destination.stop(), true);
    await assert.rejects(
      destination.read(peer, tuple, receipt.submission_id, () => {}),
      /approval unavailable/,
      "terminal withdrawal suppresses even a cached report",
    );
  });

for (const active of [true, false])
  test(
    `ADR 0053 independent terminal stop during ${active ? "work" : "idle"}`,
    { timeout: 30000 },
    async (t) => {
      const tuple = request();
      const dest = await makeDestination(
        t,
        { peer, destinationId, ...tuple },
        active ? ["\u0001call hold_test {}", "Should not resume"] : undefined,
      );
      const { host } = dest;
      const receipt = await dest.place(peer, tuple, () => {});
      const phase = () =>
        host.root(async (ctx) => (await ctx.get(Fence, {})).phase({}, ctx));
      if (active) {
        const holding = () =>
          host.root(async (ctx) =>
            (await ctx.get(Placement, { session: host.session })).holding(
              {},
              ctx,
            ),
          );
        for (let i = 0; i < 60; i++) {
          if (await holding()) break;
          await wait(25);
        }
        assert.equal(await holding(), true, "a real pending tool is active");
        assert.equal(
          (await host.root(host.inspect)).turn,
          "busy",
          "active turn before terminal stop",
        );
      } else
        assert.equal(
          await dest.observed(),
          true,
          "settled report exists before idle stop",
        );
      dest.allowRead(peer, receipt);
      await assert.rejects(
        dest.stopAccepted(peer, receipt),
        /approval unavailable/,
        "read and placement do not grant stop",
      );
      dest.allowStop(peer, receipt);
      for (const field of Object.keys(receipt))
        await assert.rejects(
          dest.stopAccepted(peer, { ...receipt, [field]: randomUUID() }),
          /approval unavailable/,
          `wrong ${field} cannot stop`,
        );
      await assert.rejects(
        dest.stopAccepted(randomUUID(), receipt),
        /approval unavailable/,
        "wrong peer cannot stop",
      );
      const stale = dest.stopAccepted(peer, receipt);
      dest.revokeStop();
      dest.allowStop(peer, receipt);
      await assert.rejects(
        stale,
        /Stop not authorized/,
        "revoked stop cannot inherit a replacement grant",
      );
      assert.equal(await phase(), "reserved", "refusals do not fence");
      assert.equal(
        (await host.runner()).pids().length,
        1,
        "real original worker before permitted stop",
      );
      const pending = active
        ? null
        : await dest.readOutcome(peer, receipt, () => {});
      assert.equal(
        await dest.stopAccepted(peer, receipt),
        "exit-confirmed",
        "separate grant fences and confirms exit",
      );
      if (pending)
        assert.equal(
          pending.authorizeRelease(),
          false,
          "stop invalidates in-flight report release",
        );
      assert.equal(await phase(), "stopped");
      assert.equal(
        await dest.observed(),
        !active,
        "stop never publishes a task result",
      );
      assert.deepEqual((await host.runner()).pids(), []);
      assert.equal(
        await dest.stopAccepted(peer, receipt),
        "exit-confirmed",
        "authorized duplicate succeeds",
      );
      await host.restart();
      assert.equal(
        await phase(),
        "stopped",
        "lost-response recovery reads tombstone without resending",
      );
      assert.deepEqual(host.starts, [host.session], "no recovery worker");
      assert.deepEqual((await host.runner()).pids(), []);
    },
  );

test(
  "ADR 0053 durable fence is not evidence of worker exit",
  { timeout: 20000 },
  async (t) => {
    const requestForStop = request();
    const dest = await makeDestination(t, {
      peer,
      destinationId,
      ...requestForStop,
    });
    const { host } = dest;
    const receipt = await dest.place(peer, requestForStop, () => {});
    assert.equal(await dest.observed(), true);
    dest.allowStop(peer, receipt);
    host.simulateStopFailure(true);
    try {
      assert.equal(
        await dest.stopAccepted(peer, receipt),
        "fenced",
        "runner failure cannot report exit",
      );
      assert.equal(
        await host.root(async (ctx) =>
          (await ctx.get(Fence, {})).phase({}, ctx),
        ),
        "stopped",
        "fence committed before stopping the worker",
      );
      assert.equal(
        (await host.runner()).pids().length,
        1,
        "test failure leaves an actual worker alive",
      );
    } finally {
      host.simulateStopFailure(false);
    }
    // Deliberately discard the response to a separately authorized operator action.
    dest.revokeStop();
    dest.allowStop(peer, receipt);
    await dest.stopAccepted(peer, receipt);
    await host.restart();
    assert.equal(
      await host.root(async (ctx) => (await ctx.get(Fence, {})).phase({}, ctx)),
      "stopped",
      "passive recovery proves the irreversible fence",
    );
    assert.deepEqual(host.starts, [host.session]);
  },
);
