// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortController */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { env } from "node:process";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as c, Request } from "@earendil-works/pi-roam/v1";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";
import { makeHost } from "./fence-fixture/host.mjs";
import { makeDestination } from "./fence-fixture/destination.mjs";
import { Placement } from "./fence-fixture/contract.ts";
import { connect, delegationAcceptance } from "./fence-fixture/transport.mjs";
import { assignment } from "./fence-fixture/intent.mjs";
import { inboxSteer, steerChoice, skipSteer } from "./fence-fixture/inbox.mjs";

for (const mode of [
  "accept",
  "decline",
  "withdraw",
  "destination revoked",
  "lost receipt",
  "wrong submission",
  "cancel",
  ...(env.M7_INBOX_UI === "1" ? ["browser accept", "browser decline"] : []),
])
  test("ADR 0096 " + mode, { timeout: 45000 }, async (t) => {
    const caller = randomUUID(),
      peerId = randomUUID();
    const origin = await makeHost(t, () => false, []);
    const use = (fn) =>
      origin.root((ctx) =>
        fn(
          attemptsForOrigin(ctx, async () => ({
            originSessionId: origin.session,
            conversationId: origin.conversation,
          })),
        ),
      );
    const { attempt } = await use((store) =>
      store.create({ requestId: randomUUID(), peerId, assignment }),
    );
    const { delegationId, attemptId } = attempt;
    const ref = { delegationId, attemptId };
    const tuple = { delegation_id: delegationId, attempt_id: attemptId };
    const dest = await makeDestination(
      t,
      { peer: caller, destinationId: peerId, ...tuple },
      ["\u0001call hold_test {}", "Verified post-control answer"],
    );
    const { host } = dest;
    let actions = 0;
    assert.ok(await use((store) => store.claimDispatch(ref)));
    const link = await connect(t, caller, peerId, dest, tuple, {
      "roam.steer": async (...args) => {
        actions++;
        const result = await dest.controls["roam.steer"](...args);
        if (mode === "lost receipt")
          throw Error("Withheld after verified steering");
        return result;
      },
    });
    const receipt = delegationAcceptance(link.receipt, tuple);
    assert.equal(
      await use((store) =>
        store.bind({
          ...ref,
          peerId,
          sessionId: receipt.session_id,
          submissionId: receipt.submission_id,
        }),
      ),
      "bound",
    );
    const holding = () =>
      host.root(async (ctx) =>
        (await ctx.get(Placement, { session: host.session })).holding({}, ctx),
      );
    for (let i = 0; i < 80 && !(await holding()); i++) await delay(25);
    assert.equal(await holding(), true, "original tool held before question");
    const pids = (await host.runner()).pids();
    assert.equal(pids.length, 1);
    dest.allowTurn(caller, receipt, "steer");
    const cancel = new AbortController();
    let allowed = true;
    const offer = () =>
      inboxSteer(
        origin,
        caller,
        link,
        mode === "wrong submission"
          ? { ...receipt, submission_id: "999999" }
          : receipt,
        () => allowed,
        cancel.signal,
      );
    if (mode === "wrong submission") {
      await assert.rejects(offer(), /No eligible steer binding/);
      assert.equal(actions, 0);
      assert.equal(await holding(), true);
      return;
    }
    const { request, done } = await offer();
    await assert.rejects(offer(), /Steer offer spent/);
    assert.equal(actions, 0, "no action before owner answer");
    if (mode === "withdraw") allowed = false;
    if (mode === "destination revoked") dest.revokeTurn();
    const yes = !mode.endsWith("decline");
    const text = yes ? steerChoice : skipSteer;
    if (mode === "cancel") cancel.abort();
    else if (mode.startsWith("browser")) {
      const { choose } = await import("./fence-fixture/inbox-browser.mjs");
      await choose(origin, request, attemptId, text, [
        "Apply the isolated correction.",
        origin.session,
        peerId,
        delegationId,
        receipt.session_id,
        `submission ${receipt.submission_id}`,
      ]);
    } else {
      const client = await origin.server.client(
        await owner(origin.server, c),
        c,
      );
      await client.root(
        async (ctx) =>
          (await ctx.get(Request, { request })).answer(
            { answer: { text } },
            ctx,
          ),
        c,
      );
    }
    const applied = mode.endsWith("accept") || mode === "lost receipt";
    const sent = applied || mode === "destination revoked";
    assert.equal(
      await done,
      !sent ? "denied" : mode.endsWith("accept") ? "steered" : "unknown",
      `${mode}: only a verified action may be called steered`,
    );
    await assert.rejects(offer(), /Steer offer spent/);
    assert.equal(
      actions,
      Number(sent),
      "one dispatch at most, including lost receipt",
    );
    if (applied) {
      assert.equal(
        await dest.observed(),
        false,
        "steering must not declare a report",
      );
      const audit = await host.root(async (ctx) =>
        (await ctx.get(Placement, { session: host.session })).audit(
          { conversation: host.conversation },
          ctx,
        ),
      );
      assert.equal(audit.inputs, "2", "exactly two inputs");
      assert.equal(audit.text, "Apply the isolated correction.");
      assert.equal(audit.queued, "0");
      const answer = await host.root(async (ctx) =>
        (await ctx.get(SessionControl, { session: host.session })).answer(
          { conversation: host.conversation, entries: 30 },
          ctx,
        ),
      );
      assert.equal(answer.state, "idle");
      assert.deepEqual(
        answer.answers.map((a) => a.text),
        ["Verified post-control answer"],
        "one final answer for the original turn",
      );
    } else
      assert.equal(
        await holding(),
        true,
        "refusal preserves original held work",
      );
    assert.deepEqual((await host.runner()).pids(), pids, "same worker process");
    assert.deepEqual(host.starts, [host.session]);
    assert.deepEqual(origin.starts, []);
    assert.equal((await use((store) => store.get(ref))).outcome, undefined);
  });
