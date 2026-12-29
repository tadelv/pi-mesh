// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortController */
import { performance } from "node:perf_hooks";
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
for (const [label, script, expected, competing] of [
  ["text-only decision", ["input-required"], null],
  ["false success", ["Work completed"], null],
  [
    "contradictory claims",
    [declare("failed"), declare("completed"), "done"],
    null,
    "failed,completed",
  ],
  [
    "repeated decision",
    [declare("input-required"), declare("input-required"), "done"],
    null,
    "input-required,input-required",
  ],
  [
    "decision then terminal claim",
    [declare("input-required"), declare("completed"), "done"],
    null,
    "input-required,completed",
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
      undefined,
      {
        audited: (value) => {
          audit = value;
        },
      },
    );
    let audit;
    const receipt = await destination.place(peer, tuple, () => {});
    assert.equal(
      await destination.observed(),
      expected !== null,
      "only a single explicit report is actionable",
    );
    if (competing) {
      assert.equal(
        audit?.submissionId,
        receipt.submission_id,
        "both declarations settled on the accepted input",
      );
      assert.equal(
        audit?.competingReports,
        competing,
        "both scripted reports ran successfully with distinct durable results",
      );
      assert.equal(audit.inputs, "1");
      assert.equal(audit.answers, "3");
      assert.equal(
        audit.outcome,
        "unknown",
        "competing claims cannot establish revisions",
      );
    }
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
    const review = () => destination.readReview(peer, receipt, () => {});
    destination.allowRead(peer, receipt);
    await assert.rejects(
      review(),
      /approval unavailable/,
      "outcome grant never enables review",
    );
    destination.allowReview(peer, receipt);
    if (competing || expected) {
      await assert.rejects(
        review(),
        /approval unavailable/,
        "a declaration is never a clean report-free turn",
      );
    } else {
      assert.equal(
        audit?.reportFree,
        true,
        "clean answer positively witnessed by original worker",
      );
      const evidence = await review();
      assert.deepEqual(
        evidence.projection,
        { ...receipt, state: "needs-review" },
        "a settled answer is not an outcome",
      );
      assert.equal(evidence.authorizeRelease(), true);
      destination.allowReview(peer, receipt);
      assert.equal(
        evidence.authorizeRelease(),
        false,
        "replacement is not the original review grant",
      );
      await destination.host.restart();
      assert.deepEqual((await review()).projection, evidence.projection);
      assert.deepEqual(
        destination.host.starts,
        [destination.host.session],
        "passive review after restart never starts a worker",
      );
      await assert.rejects(
        destination.readReview(
          peer,
          { ...receipt, submission_id: "999999" },
          () => {},
        ),
        /approval unavailable/,
      );
      await assert.rejects(
        destination.readReview(randomUUID(), receipt, () => {}),
        /approval unavailable/,
      );
      await assert.rejects(
        destination.readOutcome(peer, receipt, () => {}),
        /approval unavailable/,
        "review never populates report storage",
      );
      destination.revokeReview();
      await assert.rejects(review(), /approval unavailable/);
    }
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
      await assert.rejects(
        dest.stopAccepted(peer, receipt),
        /approval unavailable/,
        "a consumed stop grant cannot be reused",
      );
      dest.allowStop(peer, receipt);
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

for (const operation of ["abort", "steer"])
  test(
    `ADR 0054 scoped held turn: ${operation}`,
    { timeout: 25000 },
    async (t) => {
      const tuple = request();
      const dest = await makeDestination(t, { peer, destinationId, ...tuple }, [
        "\u0001call hold_test {}",
        "Verified post-control answer",
      ]);
      const { host } = dest;
      let revokeAtCheck = false;
      const receipt = await dest.place(peer, tuple, () => {
        if (revokeAtCheck) dest.revokeTurn();
      });
      const holding = () =>
        host.root(async (ctx) =>
          (await ctx.get(Placement, { session: host.session })).holding(
            {},
            ctx,
          ),
        );
      for (let i = 0; i < 60 && !(await holding()); i++) await wait(25);
      assert.equal(
        await holding(),
        true,
        "test tool must block the admitted turn",
      );
      const pids = (await host.runner()).pids();
      assert.equal(pids.length, 1);
      dest.allowRead(peer, receipt);
      dest.allowStop(peer, receipt);
      const run = () => dest.act(peer, receipt, operation);
      await assert.rejects(
        run(),
        /approval unavailable/,
        "stop and read do not confer turn authority",
      );
      dest.allowTurn(peer, receipt, operation);
      await assert.rejects(
        dest.act(peer, receipt, operation === "abort" ? "steer" : "abort"),
        /approval unavailable/,
        "different control not granted",
      );
      await assert.rejects(
        dest.act(peer, { ...receipt, submission_id: "999999" }, operation),
        /approval unavailable/,
        "different submission not granted",
      );
      const stale = run();
      dest.revokeTurn();
      dest.allowTurn(peer, receipt, operation);
      await assert.rejects(
        stale,
        /approval unavailable/,
        "replacement authority invalidates in-flight check",
      );
      assert.equal(
        await holding(),
        true,
        "negative probes must preserve live work",
      );
      revokeAtCheck = true;
      await assert.rejects(
        run(),
        /approval unavailable/,
        "withdrawal in last grant callback refuses action",
      );
      revokeAtCheck = false;
      dest.allowTurn(peer, receipt, operation);
      const result = await run();
      if (operation === "abort")
        assert.equal(
          result.reason,
          "aborted",
          "Durable confirms original input was aborted",
        );
      else {
        assert.match(result.submission, /^[1-9][0-9]*$/);
        assert.notEqual(result.submission, receipt.submission_id);
      }
      assert.equal(
        await dest.observed(),
        false,
        "control is not a work report",
      );
      await assert.rejects(run(), /approval unavailable/, "one action only");
      assert.deepEqual(
        (await host.runner()).pids(),
        pids,
        "turn control preserves the original worker",
      );
      const answer = await host.root(async (ctx) =>
        (await ctx.get(SessionControl, { session: host.session })).answer(
          { conversation: host.conversation, entries: 30 },
          ctx,
        ),
      );
      assert.equal(answer.state, "idle");
      assert.deepEqual(
        answer.answers.map((a) => a.text),
        operation === "abort" ? [] : ["Verified post-control answer"],
      );
      if (operation === "steer") {
        const history = await host.root(async (ctx) =>
          (await ctx.get(Placement, { session: host.session })).audit(
            { conversation: host.conversation },
            ctx,
          ),
        );
        assert.equal(
          history.inputs,
          "2",
          "exactly two inputs participated in the same answer",
        );
        assert.equal(history.text, "Apply the isolated correction.");
      }
      assert.equal(await dest.stopAccepted(peer, receipt), "exit-confirmed");
      assert.deepEqual(host.starts, [host.session]);
    },
  );

test(
  "ADR 0054 released and restarted turns cannot be steered or aborted",
  { timeout: 20000 },
  async (t) => {
    const tuple = request(),
      dest = await makeDestination(t, { peer, destinationId, ...tuple });
    const receipt = await dest.place(peer, tuple, () => {});
    assert.equal(await dest.observed(), true);
    for (const operation of ["steer", "abort"]) {
      dest.allowTurn(peer, receipt, operation);
      await assert.rejects(
        dest.act(peer, receipt, operation),
        /approval unavailable/,
        "settled work is not a control target",
      );
    }
    await dest.host.restart();
    for (const operation of ["steer", "abort"]) {
      dest.allowTurn(peer, receipt, operation);
      await assert.rejects(
        dest.act(peer, receipt, operation),
        /approval unavailable/,
        "an explicit grant cannot demand a new worker",
      );
    }
    assert.deepEqual(dest.host.starts, [dest.host.session]);
    assert.deepEqual((await dest.host.runner()).pids(), []);
  },
);

test(
  "ADR 0054 active worker lost before a control cannot be replaced",
  { timeout: 20000 },
  async (t) => {
    const tuple = request(),
      dest = await makeDestination(t, { peer, destinationId, ...tuple }, [
        "\u0001call hold_test {}",
        "Should not resume",
      ]);
    const receipt = await dest.place(peer, tuple, () => {});
    const { host } = dest;
    const holding = () =>
      host.root(async (ctx) =>
        (await ctx.get(Placement, { session: host.session })).holding({}, ctx),
      );
    for (let i = 0; i < 60 && !(await holding()); i++) await wait(25);
    assert.equal(await holding(), true, "actual pending tool before restart");
    dest.allowTurn(peer, receipt, "steer");
    await host.restart();
    assert.equal(
      await dest.observed(),
      false,
      "lost held worker is not an outcome",
    );
    await assert.rejects(
      dest.act(peer, receipt, "steer"),
      /approval unavailable/,
      "no surviving held route",
    );
    assert.deepEqual(
      host.starts,
      [host.session],
      "restart refuses to resume the interrupted turn",
    );
    assert.deepEqual((await host.runner()).pids(), []);
  },
);

async function heldConfirmation(t, recheck = () => {}) {
  const tuple = request(),
    dest = await makeDestination(t, { peer, destinationId, ...tuple }, [
      "\u0001call confirm_test {}",
      "After tool",
    ]);
  const receipt = await dest.place(peer, tuple, recheck);
  let handle;
  for (let i = 0; i < 60 && !handle; i++) {
    handle = await dest.pendingConfirmation();
    if (!handle) await wait(25);
  }
  assert.ok(handle, "original worker has a pending typed confirmation");
  return { dest, receipt, handle };
}
for (const value of [false, true])
  test(
    `ADR 0057 exact confirmation ${value}`,
    { timeout: 15000 },
    async (t) => {
      const { dest, receipt, handle } = await heldConfirmation(t);
      const answer = () =>
        dest.answerConfirmation(peer, receipt, handle, value);
      dest.allowRead(peer, receipt);
      dest.allowTurn(peer, receipt, "steer");
      await assert.rejects(
        answer(),
        /approval unavailable/,
        "read and steer cannot answer",
      );
      await assert.rejects(
        dest.act(peer, receipt, "steer"),
        /approval unavailable/,
        "steer cannot release a confirmation",
      );
      const installing = dest.allowConfirmation(peer, receipt, handle, value);
      dest.revokeConfirmation();
      await assert.rejects(
        installing,
        /approval unavailable/,
        "revocation wins during grant installation",
      );
      await assert.rejects(
        answer(),
        /approval unavailable/,
        "revoked grant cannot reappear",
      );
      await dest.allowConfirmation(peer, receipt, handle, value);
      for (const args of [
        [randomUUID(), receipt, handle, value],
        [peer, { ...receipt, submission_id: "999" }, handle, value],
        [peer, receipt, randomUUID(), value],
        [peer, receipt, handle, !value],
        [peer, receipt, handle, String(value)],
      ])
        await assert.rejects(
          dest.answerConfirmation(...args),
          /approval unavailable/,
          "only the scoped peer, receipt, handle and typed choice are accepted",
        );
      const stale = assert.rejects(
        answer(),
        /approval unavailable/,
        "replacement grant cannot authorize a stale answer",
      );
      dest.revokeConfirmation();
      await dest.allowConfirmation(peer, receipt, handle, value);
      await stale;
      assert.equal(
        await dest.pendingConfirmation(),
        handle,
        "all negative probes preserve the same handle",
      );
      const results = await Promise.allSettled([answer(), answer()]);
      assert.equal(
        results.filter((x) => x.status === "fulfilled").length,
        1,
        "one answer with the exact committed marker",
      );
      const audit = dest.confirmationReceipt();
      assert.equal(audit.actor, peer);
      assert.equal(audit.handle, handle);
      assert.equal(audit.disposition, "confirmed");
      assert.ok(audit.grantId);
      assert.deepEqual(Object.keys(audit).sort(), [
        "actor",
        "at",
        "authority",
        "disposition",
        "grantId",
        "handle",
      ]);
      assert.equal(
        await dest.observed(),
        false,
        "a confirmation is not an outcome report",
      );
      await assert.rejects(
        answer(),
        /approval unavailable/,
        "stale answer refused",
      );
      assert.equal(await dest.pendingConfirmation(), null);
      assert.deepEqual(dest.host.starts, [dest.host.session]);
    },
  );

for (const cause of ["expiry", "abort", "stop", "restart"])
  test(
    `ADR 0057 pending confirmation retired by ${cause}`,
    { timeout: 15000 },
    async (t) => {
      const { dest, receipt, handle } = await heldConfirmation(t);
      dest.allowPending(peer, receipt);
      const read = () => dest.readPending(peer, receipt, () => {});
      const witness = await read();
      assert.equal(
        witness.authorizeRelease(),
        true,
        "confirmation visible before retirement",
      );
      await dest.allowConfirmation(peer, receipt, handle, true);
      assert.equal(
        await dest.pendingConfirmation(),
        handle,
        "positive control before retirement",
      );
      if (cause === "expiry") await wait(4050);
      if (cause === "abort") {
        dest.allowTurn(peer, receipt, "abort");
        assert.equal(
          (await dest.act(peer, receipt, "abort")).reason,
          "aborted",
        );
      }
      if (cause === "stop") {
        dest.allowStop(peer, receipt);
        assert.equal(await dest.stopAccepted(peer, receipt), "exit-confirmed");
      }
      if (cause === "restart") await dest.host.restart();
      assert.equal(await dest.observed(), false, "retirement is not a report");
      assert.equal(
        witness.authorizeRelease(),
        false,
        `held evidence retired after ${cause}`,
      );
      await assert.rejects(
        read(),
        /approval unavailable/,
        "passive read cannot recover retired worker",
      );
      await assert.rejects(
        dest.answerConfirmation(peer, receipt, handle, true),
        /approval unavailable/,
        "retired approval cannot resume",
      );
      assert.equal(
        dest.confirmationReceipt(),
        undefined,
        "no answer was dispatched",
      );
      assert.equal(await dest.pendingConfirmation(), null);
      assert.deepEqual(dest.host.starts, [dest.host.session]);
    },
  );

test(
  "ADR 0064 held evidence requires a separate current grant, not approval or a worker call",
  { timeout: 15000 },
  async (t) => {
    let original = true;
    const { dest, receipt, handle } = await heldConfirmation(t, () => {
      if (!original) throw Error("Original route revoked");
    });
    const read = (recheck = () => {}) =>
      dest.readPending(peer, receipt, recheck);
    dest.allowRead(peer, receipt);
    await assert.rejects(
      read(),
      /approval unavailable/,
      "outcome read cannot observe pending",
    );
    dest.allowPending(peer, receipt);
    const first = await read();
    original = false;
    assert.equal(
      first.authorizeRelease(),
      false,
      "withdrawn original placement blocks release",
    );
    original = true;
    const generation = dest.host.currentWorker;
    try {
      dest.host.currentWorker = () => undefined;
      assert.equal(
        first.authorizeRelease(),
        false,
        "lost worker generation blocks release",
      );
    } finally {
      dest.host.currentWorker = generation;
    }
    const clock = t.mock.method(
      performance,
      "now",
      () => Number.MAX_SAFE_INTEGER,
    );
    try {
      assert.equal(
        first.authorizeRelease(),
        false,
        "exclusive controller deadline blocks late release",
      );
    } finally {
      clock.mock.restore();
    }
    assert.equal(
      first.authorizeRelease(),
      true,
      "original retained worker reports the live confirmation",
    );
    assert.deepEqual(
      first.projection,
      { ...receipt, state: "confirmation-pending" },
      "no handle or answer in snapshot",
    );
    await assert.rejects(
      dest.readPending(randomUUID(), receipt, () => {}),
      /approval unavailable/,
      "wrong peer",
    );
    await assert.rejects(
      dest.readPending(peer, { ...receipt, submission_id: "999999" }, () => {}),
      /approval unavailable/,
      "wrong submission",
    );
    await assert.rejects(
      dest.answerConfirmation(peer, receipt, handle, true),
      /approval unavailable/,
      "observation does not authorize an answer",
    );
    dest.revokePending();
    dest.allowPending(peer, receipt);
    assert.equal(
      first.authorizeRelease(),
      false,
      "replacement grant cannot authorize a prior read",
    );
    let calls = 0;
    await assert.rejects(
      read(() => {
        if (++calls === 2) dest.revokePending();
      }),
      /approval unavailable/,
      "withdrawn during target verification",
    );
    dest.allowPending(peer, receipt);
    const second = await read();
    assert.equal(second.authorizeRelease(), true);
    await dest.allowConfirmation(peer, receipt, handle, false);
    await dest.answerConfirmation(peer, receipt, handle, false);
    assert.equal(
      second.authorizeRelease(),
      false,
      "reserved answer retires pending evidence",
    );
    await assert.rejects(
      read(),
      /approval unavailable/,
      "settled confirmation cannot be observed again",
    );
    assert.deepEqual(dest.host.starts, [dest.host.session]);
  },
);

for (const mode of [
  "after attach",
  "before attach",
  "race",
  "regrant",
  "stop",
  "cancel",
  "deadline",
])
  test(
    `ADR 0071 committed observation: ${mode}`,
    { timeout: 15000 },
    async (t) => {
      const tuple = request();
      const publish = Promise.withResolvers(),
        ready = Promise.withResolvers(),
        attached = Promise.withResolvers();
      let watches = 0,
        stops = 0,
        initial;
      const dest = await makeDestination(
        t,
        { peer, destinationId, ...tuple },
        undefined,
        undefined,
        {
          beforePublish: () => {
            ready.resolve();
            return publish.promise;
          },
          beforeAttach: async (status) => {
            initial = status;
            if (mode === "race") {
              publish.resolve();
              assert.equal(await dest.observed(), true);
            }
          },
          attached: () => {
            watches++;
            attached.resolve();
          },
          detached: () => stops++,
        },
      );
      const receipt = await dest.place(peer, tuple, () => {});
      await Promise.race([
        ready.promise,
        dest
          .observed()
          .then(() =>
            assert.fail("report missing before the publication barrier"),
          ),
      ]);
      const cancel = new AbortController();
      const observe = (caller = peer, target = receipt) =>
        dest.observeReport(caller, target, () => {}, cancel.signal);
      await assert.rejects(observe(), /approval unavailable/);
      dest.allowRead(peer, receipt);
      await assert.rejects(observe(randomUUID()), /approval unavailable/);
      await assert.rejects(
        observe(peer, { ...receipt, submission_id: "999999" }),
        /approval unavailable/,
      );
      assert.equal(stops, 0);
      if (mode === "before attach") {
        publish.resolve();
        assert.equal(await dest.observed(), true);
        await dest.host.restart();
      }
      const began = performance.now();
      const result = observe();
      if (mode !== "before attach" && mode !== "race") {
        await Promise.race([
          attached.promise,
          result.then(() => assert.fail("result before durable report")),
        ]);
        assert.equal(watches, 1);
        await assert.rejects(
          observe(),
          /approval unavailable/,
          "concurrent second observer refused",
        );
      }
      if (["regrant", "stop", "cancel", "deadline"].includes(mode)) {
        const refused = assert.rejects(
          result,
          /approval unavailable/,
          "invalidated waiter cannot release",
        );
        if (mode === "regrant") {
          dest.revokeRead();
          dest.allowRead(peer, receipt);
        }
        if (mode === "stop") {
          dest.allowStop(peer, receipt);
          await dest.stopAccepted(peer, receipt);
        }
        if (mode === "cancel") cancel.abort();
        await refused;
        if (mode === "deadline")
          assert.ok(
            performance.now() - began >= 1950,
            "authorized empty observation waited for its deadline",
          );
        else
          assert.ok(
            performance.now() - began < 1800,
            "invalidation detaches without waiting for expiry",
          );
        publish.resolve();
        assert.equal(await dest.observed(), mode !== "stop");
      } else {
        if (mode === "after attach") publish.resolve();
        const observed = await result.catch((e) => {
          if (mode !== "after attach") throw e;
          assert.fail(
            "committed report must wake the pre-publication observer",
          );
        });
        assert.equal(await dest.observed(), true);
        assert.equal(observed.authorizeRelease(), true);
        assert.deepEqual(
          observed.projection,
          (await dest.readOutcome(peer, receipt, () => {})).projection,
          "wake corresponds to the exact committed decision",
        );
        assert.equal(observed.projection.revision, 1);
        assert.equal(observed.projection.outcome.kind, "input-required");
        dest.revokeRead();
        assert.equal(observed.authorizeRelease(), false);
      }
      assert.equal(initial, mode === "before attach" ? "ready" : "absent");
      assert.equal(stops, 1, "one observation detached before return");
      assert.deepEqual(
        dest.host.starts,
        [dest.host.session],
        "report observation cannot demand another worker",
      );
    },
  );

for (const revoke of [false, true])
  test(
    `ADR 0073 review publication ${revoke ? "lost authority" : "current authority"}`,
    { timeout: 20000 },
    async (t) => {
      const tuple = request();
      let settled = false,
        checked = false;
      const dest = await makeDestination(
        t,
        { peer, destinationId, ...tuple },
        ["A plain answer"],
        undefined,
        {
          audited: (a) => {
            settled = a.reportFree === true;
          },
        },
      );
      const receipt = await dest.place(peer, tuple, () => {
        if (settled) {
          checked = true;
          if (revoke) throw Error("publication withdrawn");
        }
      });
      assert.equal(await dest.observed(), false, "no report publication");
      assert.equal(
        settled,
        true,
        "the same clean answer settled on both paths",
      );
      assert.equal(
        checked,
        true,
        "original transport rechecked at review publication",
      );
      const ref = {
        peer,
        session: dest.host.session,
        conversation: dest.host.conversation,
        attempt: tuple.attempt_id,
        delegation: tuple.delegation_id,
        submission: receipt.submission_id,
      };
      const stored = () =>
        dest.host.root(async (ctx) =>
          (await ctx.get(Fence, {})).needsReview(ref, ctx),
        );
      assert.equal(
        await stored(),
        !revoke,
        "only a current original grant can record review",
      );
      dest.allowReview(peer, receipt);
      if (!revoke) {
        let checks = 0;
        await assert.rejects(
          dest.readReview(peer, receipt, () => {
            if (++checks === 2) dest.allowReview(peer, receipt);
          }),
          /approval unavailable/,
          "replacement at release is not authorization",
        );
        assert.equal(checks, 2);
        const evidence = await dest.readReview(peer, receipt, () => {});
        assert.equal(evidence.authorizeRelease(), true);
        assert.equal(await dest.stop(), true);
        assert.equal(
          evidence.authorizeRelease(),
          false,
          "terminal withdrawal closes a previously valid review",
        );
        await dest.host.restart();
        assert.equal(
          await stored(),
          false,
          "persisted stop excludes review even without the controller",
        );
      }
      await assert.rejects(
        dest.readReview(peer, receipt, () => {}),
        /approval unavailable/,
      );
      assert.deepEqual(dest.host.starts, [dest.host.session]);
    },
  );

test(
  "ADR 0073 an intervening report supersedes even an outstanding local review",
  { timeout: 20000 },
  async (t) => {
    const tuple = request();
    const dest = await makeDestination(t, { peer, destinationId, ...tuple }, [
      "A plain answer",
    ]);
    const receipt = await dest.place(peer, tuple, () => {});
    assert.equal(await dest.observed(), false);
    dest.allowReview(peer, receipt);
    const read = () => dest.readReview(peer, receipt, () => {});
    const prior = await read();
    assert.equal(prior.authorizeRelease(), true);
    // Synthetic privileged conflict injection only; not a second model outcome.
    const ref = {
      peer,
      session: dest.host.session,
      conversation: dest.host.conversation,
      attempt: tuple.attempt_id,
      delegation: tuple.delegation_id,
      submission: receipt.submission_id,
    };
    await dest.host.root(async (ctx) => {
      const fence = await ctx.get(Fence, {});
      assert.equal(await fence.publish({ ...ref, kind: "failed" }, ctx), true);
      assert.equal(await fence.reportState(ref, ctx), "ready");
    });
    assert.equal(
      prior.authorizeRelease(),
      false,
      "report takes precedence at review release",
    );
    dest.allowReview(peer, receipt);
    await assert.rejects(
      read(),
      /approval unavailable/,
      "fresh review grant cannot shadow a committed report",
    );
  },
);

test(
  "ADR 0073 changed main observation before review publication",
  { timeout: 20000 },
  async (t) => {
    const tuple = request();
    let changed = false;
    const dest = await makeDestination(
      t,
      { peer, destinationId, ...tuple },
      ["A plain answer"],
      undefined,
      {
        beforeReview: () => {
          changed = true;
        },
      },
    );
    const inspect = dest.host.inspect;
    dest.host.inspect = async (ctx) => {
      const target = await inspect(ctx);
      return changed ? { ...target, main: randomUUID() } : target;
    };
    const receipt = await dest.place(peer, tuple, () => {});
    assert.equal(await dest.observed(), false);
    assert.equal(changed, true, "settled at the review publication barrier");
    dest.host.inspect = inspect;
    dest.allowReview(peer, receipt);
    await assert.rejects(
      dest.readReview(peer, receipt, () => {}),
      /approval unavailable/,
      "restoring a changed main cannot recover a stale review",
    );
  },
);
