// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortController, AbortSignal */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { makeHost, busyEdge, waitForIdle } from "./fence-fixture/host.mjs";
import { makeDestination } from "./fence-fixture/destination.mjs";
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";
import { reconcile, watchContinuation } from "./fence-fixture/reconcile.ts";
import { Fence, Placement } from "./fence-fixture/contract.ts";

import {
  agent,
  connect,
  verifiedOutcome,
  verifiedReview,
  listenTrial,
  observeOnce,
} from "./fence-fixture/transport.mjs";
for (const [kind, passive] of [
  ["input-required", false],
  ["completed", false],
  ["failed", false],
  ["completed", true],
])
  test(
    `ADR 0050 mTLS placement → ADR 0052 ${kind} → ADR 0048 ${passive ? "notification only" : "real follow-up"}`,
    { timeout: 45000 },
    async (t) => {
      const caller = randomUUID(),
        destinationId = randomUUID();
      let offerForWorker;
      const origin = await makeHost(t, async (target) =>
        target.session === origin.session &&
        target.peer === destinationId &&
        target.conversation === origin.conversation &&
        target.attempt === offerForWorker?.requestId
          ? offerForWorker.grant
          : "denied",
      );
      const scope = {
        originSessionId: origin.session,
        conversationId: origin.conversation,
      };
      const use = (fn) =>
        origin.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
      // Synthetic sibling history, never dispatched. Only the selected
      // input-required target and the origin notice run real workers.
      const siblings = [];
      if (kind === "input-required")
        await use(async (store) => {
          for (let i = 0; i < 52; i++) {
            const { attempt } = await store.create({
              requestId: randomUUID(),
              peerId: destinationId,
              assignment: `Sibling ${i}`,
              ...(i === 1 ? { continuation: "notification-only" } : {}),
            });
            siblings.push({
              delegationId: attempt.delegationId,
              attemptId: attempt.attemptId,
            });
          }
        });
      const { attempt } = await use((store) =>
        store.create({
          requestId: randomUUID(),
          peerId: destinationId,
          assignment: "Report the isolated test decision.",
          ...(passive ? { continuation: "notification-only" } : {}),
        }),
      );
      const tuple = {
        delegation_id: attempt.delegationId,
        attempt_id: attempt.attemptId,
      };
      const destination = await makeDestination(
        t,
        {
          peer: caller,
          destinationId,
          ...tuple,
        },
        [
          `\u0001call report_attempt ${JSON.stringify({ kind })}`,
          "Untrusted peer prose must not reach origin",
        ],
      );
      const { receipt, peer, options } = await connect(
        t,
        caller,
        destinationId,
        destination,
        tuple,
      );
      await use((store) =>
        store.bind({
          peerId: destinationId,
          delegationId: receipt.delegation_id,
          attemptId: receipt.attempt_id,
          sessionId: receipt.session_id,
          submissionId: receipt.submission_id,
        }),
      );
      assert.equal(
        await destination.observed(),
        true,
        "real tool declaration published independently of placement",
      );
      assert.equal(
        (await destination.host.runner()).pids().length,
        1,
        "a decision is actionable even with a living worker",
      );
      const fetchOutcome = (input) =>
        agent.sendSkill(peer, "roam.outcome", input, options);
      await assert.rejects(
        fetchOutcome(receipt),
        /outcome unavailable/,
        "execution approval does not grant observation",
      );
      await assert.rejects(
        fetchOutcome(tuple),
        { code: -32602 },
        "lost placement receipt cannot be recovered by partial tuple",
      );
      destination.allowRead(caller, receipt);
      await assert.rejects(
        fetchOutcome({ ...receipt, submission_id: "999999" }),
        /outcome unavailable/,
        "read authority is scoped to the exact submission",
      );
      const selected = siblings.length
        ? { delegationId: attempt.delegationId, attemptId: attempt.attemptId }
        : undefined;
      const history = async (store) =>
        Promise.all(siblings.map((ref) => store.currentNotification(ref)));
      let before;
      if (selected)
        await use(async (store) => {
          for (const [index, ref] of siblings.entries()) {
            const binding = {
              ...ref,
              peerId: destinationId,
              sessionId: receipt.session_id,
              submissionId: String(1000 + index),
            };
            await store.bind(binding);
            await store.reviseOutcome({
              ...binding,
              revision: 1,
              outcome: { kind: "completed" },
            });
          }
          before = await history(store);
          assert.equal(before[0].state, "pending");
          assert.equal(before[1].state, "notification-only");
          const page = await store.list();
          assert.ok(
            page.next &&
              !page.rows.some((row) => row.attemptId === selected.attemptId),
            "target beyond first attempt page",
          );
        });
      const read = async ({ peerId, ...bound }) => {
        assert.deepEqual(
          bound,
          receipt,
          "only the selected submission may be observed",
        );
        assert.equal(peerId, destinationId);
        const report = verifiedOutcome(await fetchOutcome(bound), bound);
        const { kind, request_id } = report.outcome;
        return {
          delegationId: report.delegation_id,
          attemptId: report.attempt_id,
          peerId: destinationId,
          sessionId: report.session_id,
          submissionId: report.submission_id,
          revision: report.revision,
          outcome:
            kind === "input-required"
              ? { kind, requestId: request_id }
              : { kind },
        };
      };
      assert.deepEqual(
        destination.host.starts,
        [destination.host.session],
        "counter sees positive worker start",
      );
      await destination.host.restart();
      await origin.restart();
      const eligibility = async () => {
        const observed = await origin.root(origin.inspect);
        if (observed.main !== scope.conversationId) return "revoked";
        const phase = await origin.root(async (ctx) =>
          (await ctx.get(Fence, {})).phase({}, ctx),
        );
        if (phase === "stopped") return "stopped";
        // In this required-fence fixture an empty slot proves no worker has
        // ever been admitted. A process count cannot establish turn state.
        if (phase !== "empty") return "revoked";
        if (observed.turn === "busy") return "busy";
        if (observed.turn !== undefined && observed.turn !== "idle")
          return "revoked";
        return "ready";
      };
      let calls = 0;
      const initialWatch = new AbortController();
      const place = async (offer) => {
        calls++;
        const grants = new Map([
          ["A delegated attempt completed.", "completed"],
          ["A delegated attempt failed.", "failed"],
          ["A delegated attempt needs input.", "continuation"],
        ]);
        assert.ok(
          grants.has(offer.notice),
          "only fixed local notices may be placed",
        );
        offerForWorker = {
          requestId: offer.requestId,
          grant: grants.get(offer.notice),
        };
        return origin.root(async (ctx) => {
          const target = {
            session: offer.originSessionId,
            conversation: offer.conversationId,
            peer: destinationId,
            attempt: offer.requestId,
          };
          assert.equal(
            await (await ctx.get(Fence, {})).reserve(target, ctx),
            true,
          );
          const placement = await ctx.get(Placement, {
            session: target.session,
          });
          const request = {
            conversation: target.conversation,
            attempt: target.attempt,
          };
          const ack = await placement.place(request, ctx);
          // Once a call has reached Durable, cancellation must not discard its receipt.
          if (kind === "failed") initialWatch.abort();
          assert.equal(ack.requestId, `mesh.fence-fixture:${offer.requestId}`);
          const proof = await placement.audit(
            { conversation: target.conversation },
            ctx,
          );
          assert.equal(proof.text, offer.notice);
          assert.equal(proof.submissionId, ack.submissionId);
          assert.equal(
            proof.outcome,
            "unknown",
            "a follow-up cannot recursively report a decision",
          );
          return { ...ack, requestId: offer.requestId };
        });
      };
      let passes = 0;
      const dispatch = (
        signal = new AbortController().signal,
        event = selected,
      ) =>
        watchContinuation(
          (fn) => {
            passes++;
            return use(fn);
          },
          scope,
          read,
          async () => {
            const actual = await eligibility();
            if (actual === "ready" && passes === 1) return "busy"; // Controlled contention before worker admission.
            if (passes === 2 && !passive) {
              assert.equal(calls, 0, "busy pass did not submit");
              assert.deepEqual(
                origin.starts,
                [],
                "busy pass did not start a worker",
              );
            }
            return actual;
          },
          place,
          signal,
          event,
        );
      const event = selected ? { ...selected } : undefined;
      const running = dispatch(initialWatch.signal, event);
      if (event) Object.assign(event, siblings[0]);
      assert.equal(
        await dispatch(),
        "running",
        "overlapping signal must not start another pass",
      );
      assert.equal(
        await running,
        passive ? "not-reserved" : "accepted",
        "current transition must be selected independently of the first notification page",
      );
      assert.equal(
        passes,
        passive ? 1 : 2,
        "only verified busy retries without a human poll",
      );
      assert.equal(
        initialWatch.signal.aborted,
        kind === "failed",
        "failure branch cancels in flight before returning the verified receipt",
      );
      const notices = await use((store) => store.listNotifications());
      let notice = notices.rows[0];
      if (selected) {
        assert.ok(
          notices.next &&
            !notices.rows.some((row) => row.attemptId === selected.attemptId),
          "target beyond first notification page",
        );
        notice = await use((store) => store.currentNotification(selected));
      } else assert.equal(notices.rows.length, 1);
      assert.equal(
        notice.state,
        passive ? "notification-only" : "accepted",
        "only the selected transition can be handed off",
      );
      assert.equal(notice.outcome.kind, kind);
      await origin.restart();
      assert.equal(await dispatch(), "not-reserved");
      assert.equal(calls, passive ? 0 : 1, "no repeat after restart");
      if (selected)
        assert.deepEqual(
          await use(history),
          before,
          "no sibling transition changed across either restart",
        );
      assert.deepEqual(
        origin.starts,
        passive ? [] : [origin.session],
        "only automatic notices wake an origin worker",
      );
      const beforeDenial = passes;
      destination.revokeRead();
      await assert.rejects(
        dispatch(),
        /outcome unavailable/,
        "withdrawn read cannot expose a retained projection",
      );
      assert.equal(
        passes,
        beforeDenial + 1,
        "read refusal ends watch without retry",
      );
      assert.deepEqual(
        (await destination.host.runner()).pids(),
        [],
        "no wake during passive recovery",
      );
      assert.deepEqual(
        destination.host.starts,
        [destination.host.session],
        "no transient worker during restart or passive reads",
      );
    },
  );

for (const [operation, state] of [
  ["abort", "aborted"],
  ["steer", "steered"],
  ["stop", "exit-confirmed"],
])
  test(
    `ADR 0055 mTLS scoped held ${operation}`,
    { timeout: 30000 },
    async (t) => {
      const caller = randomUUID(),
        destinationId = randomUUID(),
        tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
      const dest = await makeDestination(
        t,
        { peer: caller, destinationId, ...tuple },
        ["\u0001call hold_test {}", "Verified post-control answer"],
      );
      const { receipt, peer, options } = await connect(
        t,
        caller,
        destinationId,
        dest,
        tuple,
        dest.controls,
      );
      const { host } = dest;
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
        "real active tool before wire action",
      );
      const original = (await host.runner()).pids();
      assert.equal(original.length, 1);
      const send = (input) =>
        agent.sendSkill(peer, `roam.${operation}`, input, options);
      dest.allowRead(caller, receipt);
      await assert.rejects(
        send(receipt),
        { code: -32603 },
        "read and placement do not grant control",
      );
      if (operation === "stop") dest.allowStop(caller, receipt);
      else dest.allowTurn(caller, receipt, operation);
      await assert.rejects(
        send({ ...receipt, submission_id: "999999" }),
        { code: -32603 },
        "wrong submission refused",
      );
      assert.equal(await holding(), true, "refusals preserve held work");
      assert.deepEqual(
        await send(receipt),
        { ...receipt, state },
        "verified scoped response",
      );
      assert.equal(await dest.observed(), false, "control is not a report");
      assert.deepEqual(
        (await host.runner()).pids(),
        operation === "stop" ? [] : original,
        "only terminal stop ends worker",
      );
      assert.deepEqual(host.starts, [host.session]);
    },
  );

test("ADR 0056 cancellation before reservation leaves a pending notice and no handoff", async () => {
  const scope = { originSessionId: randomUUID(), conversationId: randomUUID() };
  const row = {
    ...scope,
    delegationId: randomUUID(),
    attemptId: randomUUID(),
    peerId: randomUUID(),
    dispatch: "bound",
    binding: { sessionId: randomUUID(), submissionId: "8" },
  };
  const cancel = new AbortController();
  let reads = 0,
    eligibility = 0;
  const store = {
    list: async () => ({ rows: [row] }),
    reviseOutcome: async () => "applied",
    currentNotification: async () => ({
      ...row,
      requestId: "notice",
      state: "pending",
    }),
    reserveContinuation: async () =>
      assert.fail("cancelled watch reserved a notice"),
  };
  const result = await watchContinuation(
    (fn) => fn(store),
    scope,
    async () => {
      reads++;
      return {
        ...row,
        ...row.binding,
        revision: 1,
        outcome: { kind: "completed" },
      };
    },
    async () => {
      eligibility++;
      cancel.abort();
      return "ready";
    },
    async () => assert.fail("cancelled watch started work"),
    cancel.signal,
  );
  assert.equal(result, "unverified");
  assert.equal(reads, 2);
  assert.equal(
    eligibility,
    1,
    "cancellation happened during a real eligibility check",
  );
});

for (const mode of ["approve", "decline", "lost"])
  test(
    `ADR 0058 mTLS held confirmation: ${mode}`,
    { timeout: 20000 },
    async (t) => {
      const caller = randomUUID(),
        destinationId = randomUUID(),
        tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
      const dest = await makeDestination(
        t,
        { peer: caller, destinationId, ...tuple },
        ["\u0001call confirm_test {}", "After tool"],
      );
      let verified = 0;
      const confirm = async (...args) => {
        const response = await dest.confirm(...args);
        verified++;
        if (mode === "lost") throw Error("response lost after settlement");
        return response;
      };
      const { receipt, peer, options } = await connect(
        t,
        caller,
        destinationId,
        dest,
        tuple,
        undefined,
        confirm,
      );
      const pending = () =>
        agent.sendSkill(peer, "roam.pending", receipt, options);
      await dest.waitForHeldEvidence();
      await assert.rejects(
        pending(),
        { code: -32004 },
        "placement cannot inspect pending confirmation",
      );
      dest.allowPending(caller, receipt);
      // No request for the private handle, answer or steer yet.
      const snapshot = await pending();
      assert.deepEqual(
        snapshot,
        { ...receipt, state: "confirmation-pending" },
        "only the accepted tuple and pending state cross the wire",
      );
      let handle;
      for (let i = 0; i < 60 && !handle; i++) {
        handle = await dest.pendingConfirmation();
        if (!handle) await wait(25);
      }
      assert.ok(handle, "a real confirmation must be held before answering");
      const answer = mode !== "decline";
      await dest.allowConfirmation(caller, receipt, handle, answer);
      const send = () =>
        agent.sendSkill(
          peer,
          "roam.confirm",
          { ...receipt, handle, answer },
          options,
        );
      if (mode === "lost")
        await assert.rejects(
          send(),
          { code: -32603 },
          "lost response is unknown",
        );
      else {
        const results = await Promise.allSettled([send(), send()]);
        assert.deepEqual(
          results.filter((r) => r.status === "fulfilled").map((r) => r.value),
          [{ ...receipt, state: "confirmed" }],
          "one verified receipt with no choice or handle",
        );
        assert.deepEqual(
          results
            .filter((r) => r.status === "rejected")
            .map((r) => r.reason.code),
          [-32603],
        );
      }
      assert.equal(
        verified,
        1,
        "one worker confirmation even on lost response",
      );
      await assert.rejects(
        pending(),
        { code: -32004 },
        "answer consumes the original pending observation",
      );
      assert.equal(dest.confirmationReceipt().actor, caller);
      assert.equal(dest.confirmationReceipt().disposition, "confirmed");
      assert.equal(await dest.observed(), false);
      assert.equal(await dest.pendingConfirmation(), null);
      await dest.host.restart();
      assert.deepEqual(dest.host.starts, [dest.host.session]);
      assert.equal(verified, 1);
    },
  );

test(
  "ADR 0065 held evidence cannot move between live bindings of the same peer",
  { timeout: 15000 },
  async (t) => {
    const caller = randomUUID(),
      destinationId = randomUUID(),
      tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
    const dest = await makeDestination(
      t,
      { peer: caller, destinationId, ...tuple },
      ["\u0001call confirm_test {}", "After tool"],
    );
    const replacement = await listenTrial(
      t,
      caller,
      destinationId,
      dest,
      undefined,
      dest.confirm,
    );
    const original = await connect(
      t,
      caller,
      destinationId,
      dest,
      tuple,
      undefined,
      dest.confirm,
    );
    await dest.waitForHeldEvidence();
    dest.allowPending(caller, original.receipt);
    const read = ({ peer, options }) =>
      agent.sendSkill(peer, "roam.pending", original.receipt, options);
    assert.equal((await read(original)).state, "confirmation-pending");
    await assert.rejects(
      read(replacement),
      { code: -32004 },
      "parallel listener is not the original route",
    );
    assert.equal(
      (await read(original)).state,
      "confirmation-pending",
      "original worker still held",
    );
    await original.close();
    await assert.rejects(
      read(replacement),
      { code: -32004 },
      "replacement cannot inherit retired placement",
    );
    assert.equal(await dest.stop(), true);
    assert.equal(await dest.observed(), false);
    assert.deepEqual(dest.host.starts, [dest.host.session]);
  },
);

test("ADR 0066 exact selection precedes any outcome write, including for a valid sibling", async (t) => {
  const host = await makeHost(t, async () => "denied");
  const scope = {
    originSessionId: host.session,
    conversationId: host.conversation,
  };
  const use = (fn) =>
    host.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
  const peerId = randomUUID(),
    sessionId = randomUUID();
  async function seed(submissionId, passive = false) {
    return use(async (store) => {
      const { attempt } = await store.create({
        requestId: randomUUID(),
        peerId,
        assignment: "Recorded only",
        ...(passive ? { continuation: "notification-only" } : {}),
      });
      const ref = {
        delegationId: attempt.delegationId,
        attemptId: attempt.attemptId,
      };
      const binding = { ...ref, peerId, sessionId, submissionId };
      await store.bind(binding);
      return { ref, binding };
    });
  }
  const one = await seed("1"),
    two = await seed("2", true);
  const observe = (row, revision = 1, requestId = randomUUID()) => ({
    ...row.binding,
    revision,
    outcome: { kind: "input-required", requestId },
  });
  const watch = (ref, projection) =>
    watchContinuation(
      use,
      scope,
      async () => projection,
      async () => assert.fail("unselected or suppressed attempted eligibility"),
      async () => assert.fail("unexpected handoff"),
      new AbortController().signal,
      ref,
    );
  const sibling = observe(two);
  assert.equal(
    await watch(undefined, sibling),
    "unavailable",
    "no implicit selection across attempts",
  );
  assert.equal(
    await watch(one.ref, sibling),
    "unverified",
    "valid sibling cannot be substituted",
  );
  assert.equal(
    await use((store) => store.currentNotification(two.ref)),
    null,
    "no sibling transition written before matching",
  );
  assert.equal(await watch(two.ref, sibling), "not-reserved");
  assert.equal(
    (await use((store) => store.currentNotification(two.ref))).state,
    "notification-only",
  );
  const earlier = observe(one),
    latest = observe(one, 2);
  await use(async (store) => {
    await store.reviseOutcome(earlier);
    await store.reviseOutcome(latest);
    await store.reviseOutcome({ ...latest, revision: 3 });
    const current = await store.currentNotification(one.ref);
    assert.equal(
      current.revision,
      2,
      "current decision is keyed by transition, not revision",
    );
    assert.equal(current.outcome.requestId, latest.outcome.requestId);
    await store.create(
      { requestId: randomUUID(), retryOf: one.ref },
      async () => true,
    );
  });
  assert.equal(await watch(one.ref, earlier), "stale");
  assert.equal(
    await watch(one.ref, { ...latest, revision: 3 }),
    "not-reserved",
    "superseded attempt cannot continue",
  );
  assert.deepEqual(host.starts, []);
});

test(
  "ADR 0056 real busy origin defers the exact notice, then explicit terminal stop suppresses it",
  { timeout: 20000 },
  async (t) => {
    const peer = randomUUID(),
      destinationId = randomUUID();
    const tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
    const origin = await makeDestination(t, { peer, destinationId, ...tuple }, [
      "\u0001call hold_test {}",
      "Do not resume",
    ]);
    const { host } = origin;
    const scope = {
      originSessionId: host.session,
      conversationId: host.conversation,
    };
    const use = (fn) =>
      host.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
    // Trusted fixture projection for a distinct delegation. Only the busy
    // originating turn is executing in this test, never a second task.
    const { ref, projection } = await use(async (store) => {
      const { attempt } = await store.create({
        peerId: randomUUID(),
        requestId: randomUUID(),
        assignment: "Recorded remote completion",
      });
      const ref = {
        delegationId: attempt.delegationId,
        attemptId: attempt.attemptId,
      };
      const binding = {
        ...ref,
        peerId: attempt.peerId,
        sessionId: randomUUID(),
        submissionId: "3",
      };
      await store.bind(binding);
      return {
        ref,
        projection: { ...binding, revision: 1, outcome: { kind: "completed" } },
      };
    });
    const receipt = await origin.place(peer, tuple, () => {});
    const turn = {
      attempt: tuple.attempt_id,
      submission: receipt.submission_id,
      conversation: host.conversation,
    };
    const active = () =>
      host.root(async (ctx) =>
        (await ctx.get(Placement, { session: host.session })).active(turn, ctx),
      );
    for (
      let i = 0;
      i < 60 &&
      (!(await active()) || (await host.root(host.inspect)).turn !== "busy");
      i++
    )
      await wait(25);
    await host.root(async (ctx) => {
      const task = await ctx.get(Placement, { session: host.session });
      assert.equal(
        await task.finishBusy(turn, ctx),
        false,
        "ordinary task cannot release as busy-origin",
      );
      await assert.rejects(
        task.completeNotice({ ...turn, requestId: randomUUID() }, ctx),
        /Not a ready test origin/,
        "ordinary task cannot request a local notice",
      );
    });
    const worker = host.currentWorker(host.session);
    assert.ok(
      worker && (await active()),
      "positive control: original held turn before watch",
    );
    const states = [];
    let pending,
      placements = 0;
    const notice = () => use((store) => store.currentNotification(ref));
    const phase = () =>
      host.root(async (ctx) => (await ctx.get(Fence, {})).phase({}, ctx));
    const result = await watchContinuation(
      async (pass) => {
        const value = await use(pass);
        if (states.length === 1) {
          assert.equal(
            value,
            "busy",
            "genuine busy is retryable before reservation",
          );
          pending = await notice();
          assert.ok(
            pending?.requestId && pending.state === "pending",
            "busy retains the exact actionable notice",
          );
          assert.equal(pending.delegationId, ref.delegationId);
          assert.equal(pending.attemptId, ref.attemptId);
          assert.equal(
            placements,
            0,
            "no handoff even if a second permit would be denied",
          );
          // Abort checks the original input and an empty Durable inbox. This is
          // not the terminal stop: require its separate grant and tombstone.
          origin.allowTurn(peer, receipt, "abort");
          assert.deepEqual(await origin.act(peer, receipt, "abort"), {
            reason: "aborted",
          });
          assert.equal(
            await phase(),
            "reserved",
            "abort alone is not a terminal stop",
          );
          origin.allowStop(peer, receipt);
          assert.equal(
            await origin.stopAccepted(peer, receipt),
            "exit-confirmed",
          );
          assert.equal(await origin.observed(), false);
        }
        return value;
      },
      scope,
      async (target) => {
        assert.deepEqual(target, {
          peerId: projection.peerId,
          delegation_id: ref.delegationId,
          attempt_id: ref.attemptId,
          session_id: projection.sessionId,
          submission_id: "3",
        });
        return projection;
      },
      async () => {
        const status = await host.root(host.inspect);
        assert.equal(status.main, scope.conversationId);
        if ((await phase()) === "stopped") {
          states.push("stopped");
          return "stopped";
        }
        assert.equal(status.turn, "busy", "actual stock main reports busy");
        assert.equal(host.currentWorker(host.session), worker);
        assert.equal(
          await active(),
          true,
          "original submission still held at eligibility",
        );
        states.push("busy");
        return "busy";
      },
      async () => {
        placements++;
        return undefined;
      },
      new AbortController().signal,
      ref,
    );
    assert.deepEqual(
      states,
      ["busy", "stopped"],
      "second pass observes the durable stop instead of stale busy",
    );
    assert.equal(result, "not-reserved");
    assert.equal(placements, 0, "no placement callback on a stopped origin");
    assert.deepEqual(
      await notice(),
      { ...pending, state: "suppressed" },
      "stop suppresses the same request without dropping or replacing it",
    );
    await host.restart();
    assert.deepEqual(
      await notice(),
      { ...pending, state: "suppressed" },
      "terminal suppression survives restart",
    );
    assert.deepEqual(
      host.starts,
      [host.session],
      "worker never replaced to resume the notice",
    );
  },
);

for (const [mode, permitted] of [
  ["one verified notice", true],
  ["ADR 0072 remote signal", true],
  ["ADR 0072 withdrawn after hint", false],
  ["notice grant denied", false],
  ["cancelled subscription", false],
  ["outcome withdrawn", false],
])
  test(
    `ADR 0068 real busy to ready: ${mode}`,
    { timeout: 20000 },
    async (t) => {
      const peer = randomUUID(),
        attempt = randomUUID();
      let allowed,
        claims = 0;
      const host = await makeHost(
        t,
        async (target) => {
          if (
            target.session !== host.session ||
            target.conversation !== host.conversation ||
            target.peer !== peer
          )
            return "denied";
          if (target.attempt === attempt) return "busy-origin";
          claims++;
          if (!permitted || target.attempt !== allowed) return "denied";
          allowed = undefined;
          return "completed";
        },
        ["\u0001call hold_test {}", "Original settled", "Notice settled"],
      );
      const { session, conversation } = host;
      const scope = { originSessionId: session, conversationId: conversation };
      const use = (fn) =>
        host.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
      const ref = await use(async (store) => {
        const { attempt: row } = await store.create({
          requestId: randomUUID(),
          peerId: peer,
          assignment: "Recorded sibling work",
        });
        return { delegationId: row.delegationId, attemptId: row.attemptId };
      });
      const caller = randomUUID();
      const tuple = {
        delegation_id: ref.delegationId,
        attempt_id: ref.attemptId,
      };
      const remote = mode.startsWith("ADR 0072");
      const revokeAfterHint = mode === "ADR 0072 withdrawn after hint";
      const publish = Promise.withResolvers(),
        subscribed = Promise.withResolvers();
      let waits = 0,
        detached = 0;
      const destination = await makeDestination(
        t,
        { peer: caller, destinationId: peer, ...tuple },
        [
          '\u0001call report_attempt {"kind":"completed"}',
          "Destination settled",
        ],
        undefined,
        remote
          ? {
              beforePublish: () => publish.promise,
              attached: () => subscribed.resolve(),
              detached: () => detached++,
            }
          : undefined,
      );
      const link = await connect(
        t,
        caller,
        peer,
        remote
          ? {
              ...destination,
              awaitOutcome: (...args) => {
                waits++;
                return destination.observeReport(...args);
              },
            }
          : destination,
        tuple,
      );
      const binding = {
        ...ref,
        peerId: peer,
        sessionId: link.receipt.session_id,
        submissionId: link.receipt.submission_id,
      };
      assert.equal(await use((store) => store.bind(binding)), "bound");
      if (!remote) {
        assert.equal(
          await destination.observed(),
          true,
          "explicit report persisted before the origin watch",
        );
        await destination.host.restart();
      }
      destination.allowRead(caller, link.receipt);
      let withdrawn = false,
        refusals = 0,
        reads = 0;
      const read = async ({ peerId, ...target }) => {
        assert.equal(peerId, peer);
        assert.deepEqual(
          target,
          link.receipt,
          "every observation uses the selected durable binding",
        );
        reads++;
        let response;
        try {
          response = await agent.sendSkill(
            link.peer,
            "roam.outcome",
            target,
            link.options,
          );
        } catch (error) {
          if (error.code !== -32004) throw error;
          refusals++;
          return undefined;
        }
        const report = verifiedOutcome(response, target);
        return {
          ...binding,
          revision: report.revision,
          outcome: report.outcome,
        };
      };
      const notice = () => use((store) => store.currentNotification(ref));
      let proof,
        pending,
        calls = 0;
      await host.root(async (ctx) => {
        const fence = await ctx.get(Fence, {});
        assert.equal(
          await fence.reserve({ peer, attempt, session, conversation }, ctx),
          true,
        );
        const placement = await ctx.get(Placement, { session });
        const ack = await placement.place({ conversation, attempt }, ctx);
        const worker = host.currentWorker(session);
        assert.ok(worker);
        const turn = { attempt, conversation, submission: ack.submissionId };
        const active = () => placement.active(turn, ctx);
        const reported = async () => {
          const status = await host.root(host.inspect);
          assert.equal(status.main, conversation, "origin main remains pinned");
          assert.equal(
            host.currentWorker(session),
            worker,
            "original worker remains pinned",
          );
          return status.turn;
        };
        for (
          let i = 0;
          i < 60 && (!(await active()) || (await reported()) !== "busy");
          i++
        )
          await wait(25);
        assert.equal(await active(), true, "original real tool is held");
        await assert.rejects(
          placement.steer(turn, ctx),
          /Not active/,
          "busy origin has no steering grant",
        );
        const states = [];
        const cancel = new AbortController();
        const attached = Promise.withResolvers();
        const settled = Promise.withResolvers();
        let passes = 0,
          signals = 0;
        const run = () =>
          watchContinuation(
            async (pass) => {
              passes++;
              return use(pass);
            },
            scope,
            read,
            async () => {
              assert.equal(host.currentWorker(session), worker);
              const state = await reported();
              states.push(state);
              if (state === "busy" && (await active())) return "busy";
              return state === "idle" ? "ready" : "revoked";
            },
            async (offer) => {
              calls++;
              if (
                offer.requestId !== pending.requestId ||
                offer.originSessionId !== session ||
                offer.conversationId !== conversation ||
                offer.notice !== "A delegated attempt completed."
              )
                throw Error("wrong offer");
              allowed = offer.requestId;
              proof = await placement.completeNotice(
                { ...turn, requestId: offer.requestId },
                ctx,
              );
              return {
                session,
                conversation,
                requestId: offer.requestId,
                submissionId: proof.submissionId,
              };
            },
            AbortSignal.any([cancel.signal, AbortSignal.timeout(4000)]),
            ref,
            async (origin, signal) => {
              const idle = await waitForIdle(
                host,
                origin,
                worker,
                signal,
                attached.resolve,
              );
              if (!idle) return false;
              signals++;
              return settled.promise;
            },
          );
        const running = remote
          ? observeOnce(link, binding, cancel.signal, () => {
              if (revokeAfterHint) destination.revokeRead();
              return run();
            })
          : run();
        if (remote) {
          await Promise.race([
            subscribed.promise,
            running.then(() =>
              assert.fail("wait returned before report publication"),
            ),
          ]);
          assert.equal(passes, 0);
          assert.equal(reads, 0);
          assert.equal(await notice(), null);
          assert.equal(waits, 1);
          await assert.rejects(
            agent.sendSkill(
              link.peer,
              "roam.outcome",
              link.receipt,
              link.options,
            ),
            { code: -32004 },
            "snapshot stays immediate while a wait is attached",
          );
          publish.resolve();
          if (revokeAfterHint) {
            assert.equal(
              await running,
              "unverified",
              "the wait result cannot replace fresh permission",
            );
            assert.equal(await destination.observed(), true);
            assert.deepEqual(
              { waits, detached, passes, reads, refusals, calls, claims },
              {
                waits: 1,
                detached: 1,
                passes: 1,
                reads: 1,
                refusals: 1,
                calls: 0,
                claims: 0,
              },
            );
            assert.equal(
              await notice(),
              null,
              "revoked hint cannot write a projection",
            );
            assert.equal(await placement.finishBusy(turn, ctx), true);
            return;
          }
        }
        await Promise.race([
          attached.promise,
          running.then((result) =>
            assert.fail(`watch ended before attachment: ${result}`),
          ),
        ]);
        assert.deepEqual(
          states,
          ["busy"],
          "stock watch attaches after a verified busy pass",
        );
        if (remote) {
          assert.equal(await destination.observed(), true);
          assert.equal(waits, 1, "one remote observation without rearm");
          assert.equal(
            detached,
            1,
            "remote observer released before reconciliation",
          );
          assert.equal(
            reads,
            2,
            "remote hint does not replace fresh outcome authorization",
          );
        }
        pending = await notice();
        assert.equal(pending.state, "pending");
        assert.equal(calls, 0, "no call to the original busy worker");
        assert.equal(
          await placement.finishBusy({ ...turn, submission: "999999" }, ctx),
          false,
          "wrong original submission cannot release held turn",
        );
        if (mode === "cancelled subscription") cancel.abort();
        if (mode === "outcome withdrawn") {
          withdrawn = true;
          destination.revokeRead();
        }
        const finished = await placement.finishBusy(turn, ctx);
        settled.resolve(finished);
        assert.equal(finished, true, "original settled with no queued input");
        const result = await running;
        if (signals === 0) {
          assert.equal(
            passes,
            1,
            "without an observed idle frame no second reconciliation may run",
          );
          assert.equal(
            calls,
            0,
            "settlement without idle evidence cannot place a notice",
          );
          assert.deepEqual(await notice(), pending);
        }
        assert.equal(
          refusals,
          withdrawn ? 1 : 0,
          "withdrawal refuses the fresh authenticated outcome read",
        );
        if (cancel.signal.aborted || withdrawn) {
          assert.equal(
            reads,
            withdrawn ? 3 : 2,
            "no remote poll while waiting or after refusal",
          );
          assert.equal(result, withdrawn ? "unverified" : "closed");
          assert.equal(
            signals,
            withdrawn ? 1 : 0,
            "cancellation cannot manufacture an idle frame",
          );
          assert.equal(
            passes,
            withdrawn ? 2 : 1,
            "no timer fallback or repeated pass after withdrawal",
          );
          assert.equal(
            calls,
            0,
            "lost authority or cancellation forbids handoff despite settlement",
          );
          assert.equal(claims, 0);
          assert.deepEqual(await notice(), pending);
          return;
        }
        assert.equal(
          signals,
          1,
          "only a stock main idle frame releases the settled turn",
        );
        assert.equal(passes, 2, "one fresh pass after the passive edge");
        assert.equal(
          reads,
          5,
          "busy verifies twice; idle verifies again before reserve and release",
        );
        assert.deepEqual(
          states,
          ["busy", "idle", "idle"],
          "fresh ready observations before reservation and actual handoff",
        );
        assert.equal(claims, 1, "one independent worker notice check");
        assert.equal(calls, 1, "one handoff attempted after busy");
        assert.equal(
          result,
          permitted ? "accepted" : "unknown",
          "refused post-reservation notice is not reported as accepted",
        );
        if (permitted) {
          assert.equal(proof.text, "A delegated attempt completed.");
          assert.equal(proof.plugin, "mesh.fence-fixture");
          assert.equal(
            proof.requestId,
            `mesh.fence-fixture:${pending.requestId}`,
          );
          assert.notEqual(proof.submissionId, turn.submission);
          assert.equal(
            new Set([
              proof.firstEntry,
              proof.firstAnswer,
              proof.entry,
              proof.answer,
            ]).size,
            4,
            "original and notice have distinct committed input and answer IDs",
          );
        } else {
          assert.equal(proof, undefined);
          const audit = await placement.audit({ conversation }, ctx);
          assert.equal(audit.queued, "0", "denied grant left no queued notice");
          assert.equal(
            audit.inputs,
            "1",
            "denied worker grant placed no second input",
          );
        }
        await assert.rejects(
          placement.completeNotice(
            { ...turn, requestId: pending.requestId },
            ctx,
          ),
          /Not a ready test origin/,
          "no second handoff after consumption",
        );
      });
      await host.restart();
      assert.deepEqual(
        destination.host.starts,
        [destination.host.session],
        "passive verification did not restart destination",
      );
      if (revokeAfterHint) {
        assert.equal(await notice(), null);
        assert.deepEqual(host.starts, [session]);
        return;
      }
      if (mode === "cancelled subscription" || withdrawn) {
        assert.deepEqual(
          await notice(),
          pending,
          "no silent retry or reservation after a missed signal",
        );
        assert.deepEqual(host.starts, [session]);
        return;
      }
      assert.equal(
        await watchContinuation(
          use,
          scope,
          read,
          async () => "ready",
          async () => {
            calls++;
          },
          new AbortController().signal,
          ref,
        ),
        "not-reserved",
      );
      assert.deepEqual(await notice(), {
        ...pending,
        state: permitted ? "accepted" : "unknown",
      });
      assert.equal(calls, 1, "restart cannot submit again");
      assert.deepEqual(host.starts, [session]);
    },
  );

test(
  "ADR 0056 cancellation during committed recheck prevents the final handoff",
  { timeout: 15000 },
  async (t) => {
    const host = await makeHost(t, async () => "denied");
    const scope = {
      originSessionId: host.session,
      conversationId: host.conversation,
    };
    const use = (fn) =>
      host.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
    const peerId = randomUUID();
    const { attempt } = await use((store) =>
      store.create({
        requestId: randomUUID(),
        peerId,
        assignment: "Cancel after recheck",
      }),
    );
    const ref = {
      delegationId: attempt.delegationId,
      attemptId: attempt.attemptId,
    };
    const binding = {
      ...ref,
      peerId,
      sessionId: randomUUID(),
      submissionId: "3",
    };
    await use((store) => store.bind(binding));
    const read = async () => ({
      ...binding,
      revision: 1,
      outcome: { kind: "completed" },
    });
    const ready = async () => "ready";
    let calls = 0,
      checked;
    const cancel = new AbortController();
    const place = async () => {
      calls++;
      return undefined;
    };
    const result = await use((store) =>
      reconcile(
        {
          ...store,
          recheckContinuation: async (...args) => {
            checked = await store.recheckContinuation(...args);
            cancel.abort();
            return checked;
          },
        },
        scope,
        read,
        ready,
        place,
        () => !cancel.signal.aborted,
        ref,
      ),
    );
    assert.equal(
      checked?.notice,
      "A delegated attempt completed.",
      "cancellation follows a real checked reservation",
    );
    assert.equal(
      calls,
      0,
      "cancelled controller must not dispatch after the asynchronous recheck",
    );
    assert.equal(result, "unknown");
    const notice = () => use((store) => store.currentNotification(ref));
    const frozen = await notice();
    assert.equal(frozen.requestId, checked.requestId);
    assert.equal(frozen.state, "unknown");
    await host.restart();
    assert.equal(
      await watchContinuation(
        use,
        scope,
        read,
        ready,
        place,
        new AbortController().signal,
        ref,
      ),
      "not-reserved",
    );
    assert.deepEqual(await notice(), frozen);
    assert.equal(calls, 0, "no retry after cancelled reservation");
  },
);

test("ADR 0070 only a non-retired busy to idle main edge releases the waiter", async () => {
  const rows = (kind) => ({
    rows: [
      { conversation: "other", run: { kind: "idle" } },
      ...(kind ? [{ conversation: "main", run: { kind } }] : []),
    ],
  });
  const value = (kind) => ({
    kind: "value",
    retired: false,
    value: rows(kind),
  });
  for (const [label, initial, frames, expected] of [
    ["already idle", "idle", [value("idle")], false],
    ["unrelated idle", "busy", [value("busy")], false],
    ["ended", "busy", [], false],
    ["failed frame", "busy", [{ kind: "failed" }, value("idle")], false],
    ["retired", "busy", [{ ...value("idle"), retired: true }], false],
    ["missing main", "busy", [value(), value("idle")], false],
    ["failed turn", "busy", [value("failed"), value("idle")], false],
    ["stopped turn", "busy", [value("stopped"), value("idle")], false],
    ["busy then idle", "busy", [value("busy"), value("idle")], true],
  ]) {
    const end = Promise.withResolvers();
    let stops = 0;
    const result = await busyEdge(
      {
        value: rows(initial),
        closed: end.promise,
        start(listener) {
          void (async () => {
            for (const frame of frames) await listener(frame);
            end.resolve({ kind: "ended" });
          })();
        },
        async stop() {
          stops++;
        },
      },
      "main",
    );
    assert.equal(result, expected, label);
    assert.equal(stops, 1, `${label} releases the passive subscription`);
  }
});

test(
  "ADR 0074 mTLS review is passive, distinct from an outcome and independently revocable",
  { timeout: 30000 },
  async (t) => {
    const caller = randomUUID(),
      destinationId = randomUUID();
    const origin = await makeHost(t, async () => "denied");
    const scope = {
      originSessionId: origin.session,
      conversationId: origin.conversation,
    };
    const use = (fn) =>
      origin.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
    const { attempt } = await use((store) =>
      store.create({
        requestId: randomUUID(),
        peerId: destinationId,
        assignment: "Report the isolated test decision.",
      }),
    );
    const tuple = {
      delegation_id: attempt.delegationId,
      attempt_id: attempt.attemptId,
    };
    const dest = await makeDestination(
      t,
      { peer: caller, destinationId, ...tuple },
      ["The work is complete"],
    );
    let rotate = false,
      reads = 0;
    const link = await connect(
      t,
      caller,
      destinationId,
      {
        ...dest,
        reviewAdapter: async (...args) => {
          reads++;
          const observed = await dest.readReview(...args);
          if (rotate) dest.allowReview(caller, link.receipt);
          return observed;
        },
      },
      tuple,
    );
    const { receipt, peer, options } = link;
    const binding = {
      delegationId: attempt.delegationId,
      attemptId: attempt.attemptId,
      peerId: destinationId,
      sessionId: receipt.session_id,
      submissionId: receipt.submission_id,
    };
    assert.equal(await use((store) => store.bind(binding)), "bound");
    const history = () =>
      use(async (store) => (await store.evidence()).rows[0]);
    const record = async () => {
      assert.equal(peer.id, binding.peerId);
      const verified = verifiedReview(await read(), receipt);
      return use((store) =>
        store.recordReview({ ...binding, state: verified.state }),
      );
    };
    const read = (target = receipt) =>
      agent.sendSkill(peer, "roam.review", target, options);
    assert.equal(await dest.observed(), false, "text is not a trusted report");
    dest.allowRead(caller, receipt);
    await assert.rejects(
      agent.sendSkill(peer, "roam.outcome", receipt, options),
      { code: -32004 },
    );
    assert.equal(reads, 0, "unavailable outcome did not probe for a review");
    await assert.rejects(
      record(),
      { code: -32004 },
      "outcome grant did not enable review",
    );
    dest.revokeRead();
    dest.allowReview(caller, receipt);
    await assert.rejects(read({ ...receipt, submission_id: "999999" }), {
      code: -32004,
    });
    const expected = { ...receipt, state: "needs-review" };
    const review = await read();
    assert.deepEqual(review, expected);
    assert.deepEqual(verifiedReview(review, receipt), expected);
    assert.throws(
      () => verifiedOutcome(review, receipt),
      /Unverified outcome/,
      "review cannot feed continuation",
    );
    await dest.host.restart();
    assert.deepEqual(await read(), expected);
    rotate = true;
    await assert.rejects(
      record(),
      { code: -32004 },
      "replacement review permission cannot release the old observation",
    );
    assert.equal(
      (await history()).review,
      undefined,
      "denied or revoked evidence is never stored",
    );
    rotate = false;
    assert.equal(await record(), "recorded");
    assert.equal(await record(), "duplicate");
    dest.revokeReview();
    await assert.rejects(read(), { code: -32004 });
    dest.allowReview(caller, receipt);
    await dest.stop();
    await assert.rejects(read(), { code: -32004 });
    const priorReads = reads;
    await origin.restart();
    const past = await history();
    assert.equal(
      past.review,
      true,
      "previously authorized review survived withdrawal and origin restart",
    );
    assert.equal(past.attempt.outcome, undefined);
    assert.equal(past.delivery, undefined);
    assert.equal(
      (await use((store) => store.listNotifications())).rows.length,
      0,
    );
    assert.equal(reads, priorReads, "history never refreshes the remote grant");
    assert.deepEqual(
      origin.starts,
      [],
      "historical review cannot wake the origin",
    );
    assert.deepEqual(
      dest.host.starts,
      [dest.host.session],
      "review never demanded a replacement worker",
    );
  },
);

for (const mode of [
  "completed",
  "input-required",
  "wrong decision",
  "revoked before claim",
  "revoked before publication",
  "competing declarations",
  "asynchronous grant",
  "expired after placement",
  "stop before grant",
])
  test(
    `ADR 0076 distinct destination settlements: ${mode}`,
    { timeout: 30000 },
    async (t) => {
      const caller = randomUUID(),
        destinationId = randomUUID();
      const origin = await makeHost(t, async () => "denied");
      const scope = {
        originSessionId: origin.session,
        conversationId: origin.conversation,
      };
      const use = (fn) =>
        origin.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
      const { attempt } = await use((store) =>
        store.create({
          requestId: randomUUID(),
          peerId: destinationId,
          assignment: "Report the isolated test decision.",
          continuation: "notification-only",
        }),
      );
      const tuple = {
        delegation_id: attempt.delegationId,
        attempt_id: attempt.attemptId,
      };
      const ready = Promise.withResolvers(),
        permit = Promise.withResolvers();
      const declare = (kind) =>
        `\u0001call report_attempt ${JSON.stringify({ kind })}`;
      let proof,
        step,
        checks = 0,
        live = true;
      const kind = mode === "input-required" ? mode : "completed";
      const dest = await makeDestination(
        t,
        { peer: caller, destinationId, ...tuple },
        [
          declare("input-required"),
          "First settled",
          mode === "expired after placement"
            ? "\u0001call hold_test {}"
            : declare(kind),
          ...(mode === "competing declarations" ? [declare("failed")] : []),
          "Second settled",
        ],
        undefined,
        {
          progress: (receipt, decision) => {
            ready.resolve({ receipt, decision });
            return permit.promise;
          },
          beforeAdvance: (next, ref) => {
            step = ref;
            proof = next;
            if (mode === "revoked before publication") live = false;
          },
        },
      );
      const { peer, options, receipt } = await connect(
        t,
        caller,
        destinationId,
        dest,
        tuple,
      );
      const bound = {
        delegationId: attempt.delegationId,
        attemptId: attempt.attemptId,
        peerId: destinationId,
        sessionId: receipt.session_id,
        submissionId: receipt.submission_id,
      };
      await use((store) => store.bind(bound));
      const initial = await Promise.race([
        ready.promise,
        dest
          .observed()
          .then(() => assert.fail("missing first verified decision")),
      ]);
      assert.deepEqual(initial.receipt, receipt);
      dest.allowRead(caller, receipt);
      const project = async () => {
        const r = verifiedOutcome(
          await agent.sendSkill(peer, "roam.outcome", receipt, options),
          receipt,
        );
        return {
          ...bound,
          revision: r.revision,
          outcome:
            r.outcome.kind === "input-required"
              ? { kind: r.outcome.kind, requestId: r.outcome.request_id }
              : r.outcome,
        };
      };
      const notices = () =>
        use(async (store) => (await store.listNotifications()).rows);
      const first = await project();
      assert.equal(first.revision, 1);
      assert.deepEqual(first.outcome, {
        kind: "input-required",
        requestId: initial.decision,
      });
      assert.equal(await use((store) => store.reviseOutcome(first)), "applied");
      const prior = await notices();
      assert.equal(prior.length, 1);
      assert.equal(prior[0].state, "notification-only");
      const worker = dest.host.currentWorker(dest.host.session);
      assert.ok(worker);
      const stale = await dest.readOutcome(caller, receipt, () => {});
      assert.equal(stale.authorizeRelease(), true);
      if (mode === "stop before grant") {
        dest.allowStop(caller, receipt);
        assert.equal(
          await dest.stopAccepted(caller, receipt),
          "exit-confirmed",
        );
        permit.resolve({
          peer: caller,
          receipt,
          decision: initial.decision,
          revision: 1,
          active: () => {
            checks++;
            return true;
          },
        });
        assert.equal(await dest.observed(), false);
        assert.equal(checks, 0, "terminal stop retires the operator window");
        assert.equal(stale.authorizeRelease(), false);
        await dest.host.restart();
        await assert.rejects(project(), { code: -32004 });
        assert.deepEqual(dest.host.starts, [dest.host.session]);
        assert.deepEqual(await notices(), prior);
        return;
      }
      const began = performance.now();
      permit.resolve({
        peer: caller,
        receipt,
        decision: mode === "wrong decision" ? randomUUID() : initial.decision,
        revision: 1,
        active: () => {
          checks++;
          return mode === "asynchronous grant"
            ? Promise.resolve(false)
            : live && mode !== "revoked before claim";
        },
      });
      const positive = mode === kind;
      assert.equal(
        await dest.observed(),
        positive,
        "only a separate authorized settlement can publish revision 2",
      );
      assert.equal(dest.host.currentWorker(dest.host.session), worker);
      assert.equal(
        stale.authorizeRelease(),
        !positive,
        "a second commit supersedes an in-flight first revision",
      );
      const expired = mode === "expired after placement";
      if (expired)
        assert.ok(
          performance.now() - began < 3000,
          "progress deadline releases observer before root timeout",
        );
      await dest.host.root(async (ctx) => {
        const placement = await ctx.get(Placement, {
          session: dest.host.session,
        });
        if (step)
          await assert.rejects(
            placement.progress(step, ctx),
            /Progress unavailable/,
            "the exact progress claim cannot be used twice",
          );
        if (expired)
          assert.equal(
            await placement.holding({}, ctx),
            true,
            "timeout does not claim cancellation of a placed input",
          );
        const audit = await placement.audit(
          { conversation: dest.host.conversation },
          ctx,
        );
        assert.equal(
          audit.inputs,
          [
            "asynchronous grant",
            "wrong decision",
            "revoked before claim",
          ].includes(mode)
            ? "1"
            : "2",
          "count actual durable inputs, not worker starts or publication attempts",
        );
        assert.equal(audit.queued, "0");
      });
      if (expired) {
        dest.allowStop(caller, receipt);
        assert.equal(
          await dest.stopAccepted(caller, receipt),
          "exit-confirmed",
        );
        assert.equal((await notices()).length, 1);
        return;
      }
      assert.equal(
        checks,
        mode === "wrong decision"
          ? 0
          : mode === "asynchronous grant" ||
              mode === "revoked before claim" ||
              mode === "competing declarations"
            ? 1
            : 2,
        "claim and publication have separate authority checks",
      );
      if (positive || mode === "revoked before publication") {
        assert.equal(proof?.kind, kind);
        assert.notEqual(proof.nextSubmission, receipt.submission_id);
      } else assert.equal(proof, undefined);
      if (proof)
        await dest.host.root(async (ctx) => {
          const fence = await ctx.get(Fence, {});
          assert.equal(
            await fence.advance({ ...step, ...proof }, ctx),
            false,
            "spent or withdrawn publication cannot be replayed",
          );
        });
      const latest = await project();
      if (positive) {
        assert.equal(latest.revision, 2);
        assert.equal(latest.outcome.kind, kind);
        if (kind === "input-required")
          assert.notEqual(latest.outcome.requestId, initial.decision);
        assert.equal(
          await use((store) => store.reviseOutcome(latest)),
          "applied",
        );
      } else
        assert.deepEqual(
          latest,
          first,
          "no replacement report from ambiguous or unauthorized work",
        );
      await dest.host.restart();
      await origin.restart();
      assert.deepEqual(
        await project(),
        latest,
        "latest projection survives without a replacement submission",
      );
      assert.equal(
        await use((store) => store.reviseOutcome(latest)),
        "duplicate",
      );
      const rows = await notices();
      assert.equal(
        rows.length,
        positive ? 2 : 1,
        "one notice per distinct transition after replay",
      );
      assert.equal(new Set(rows.map((r) => r.requestId)).size, rows.length);
      assert.ok(rows.every((r) => r.state === "notification-only"));
      assert.deepEqual(dest.host.starts, [dest.host.session]);
      assert.deepEqual(origin.starts, []);
    },
  );

for (const mode of ["accepted", "lost first", "lost second", "wrong grant"])
  test(
    `ADR 0081 two targeted automatic notices: ${mode}`,
    { timeout: 25000 },
    async (t) => {
      const caller = randomUUID(),
        destinationId = randomUUID();
      let approval, incarnation, turn, second, error;
      const claims = [],
        offers = [],
        ids = [];
      const origin = await makeHost(
        t,
        async (target) => {
          const current = approval;
          approval = undefined;
          claims.push(target.attempt);
          if (
            !current ||
            target.session !== session ||
            target.conversation !== conversation ||
            target.peer !== destinationId ||
            target.attempt !== current.requestId
          )
            return "denied";
          const notice = await use((store) => store.currentNotification(ref));
          if (
            notice?.state !== "reserved" ||
            notice.requestId !== target.attempt ||
            notice.revision !== (current.kind === "completed" ? 2 : 1) ||
            notice.outcome.kind !==
              (current.kind === "completed" ? "completed" : "input-required")
          )
            return "denied";
          if (current.kind === "completed") {
            const state = await origin.root(origin.inspect);
            if (
              state.turn !== "idle" ||
              state.main !== conversation ||
              origin.currentWorker(session) !== incarnation
            )
              return "denied";
          }
          return current.kind;
        },
        ["Decision notice received", "Completion notice received"],
      );
      const { session, conversation } = origin;
      const scope = { originSessionId: session, conversationId: conversation };
      const use = (fn) =>
        origin.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
      const { attempt } = await use((store) =>
        store.create({
          requestId: randomUUID(),
          peerId: destinationId,
          assignment: "Report the isolated test decision.",
        }),
      );
      const ref = {
        delegationId: attempt.delegationId,
        attemptId: attempt.attemptId,
      };
      const tuple = {
        delegation_id: ref.delegationId,
        attempt_id: ref.attemptId,
      };
      const ready = Promise.withResolvers(),
        permit = Promise.withResolvers();
      const dest = await makeDestination(
        t,
        { peer: caller, destinationId, ...tuple },
        [
          '\u0001call report_attempt {"kind":"input-required"}',
          "First settled",
          '\u0001call report_attempt {"kind":"completed"}',
          "Second settled",
        ],
        undefined,
        {
          progress: (receipt, decision) => {
            ready.resolve({ receipt, decision });
            return permit.promise;
          },
        },
      );
      const { peer, options, receipt } = await connect(
        t,
        caller,
        destinationId,
        dest,
        tuple,
      );
      const binding = {
        ...ref,
        peerId: destinationId,
        sessionId: receipt.session_id,
        submissionId: receipt.submission_id,
      };
      await use((store) => store.bind(binding));
      const initial = await Promise.race([
        ready.promise,
        dest
          .observed()
          .then(() =>
            assert.fail("first declaration did not reach progress barrier"),
          ),
      ]);
      assert.deepEqual(initial.receipt, receipt);
      dest.allowRead(caller, receipt);
      const read = async (target) => {
        assert.deepEqual(target, { peerId: destinationId, ...receipt });
        const result = verifiedOutcome(
          await agent.sendSkill(peer, "roam.outcome", receipt, options),
          receipt,
        );
        return {
          ...binding,
          revision: result.revision,
          outcome:
            result.outcome.kind === "input-required"
              ? { kind: "input-required", requestId: result.outcome.request_id }
              : result.outcome,
        };
      };
      const eligible = async () => {
        const state = await origin.root(origin.inspect);
        const phase = await origin.root(async (ctx) =>
          (await ctx.get(Fence, {})).phase({}, ctx),
        );
        if (state.main !== conversation || phase === "stopped")
          return "revoked";
        if (!turn)
          return phase === "empty" &&
            (state.turn === undefined || state.turn === "idle")
            ? "ready"
            : "revoked";
        return phase === "reserved" &&
          state.turn === "idle" &&
          origin.currentWorker(session) === incarnation
          ? "ready"
          : "revoked";
      };
      const submit = async (offer) => {
        offers.push(offer.requestId);
        try {
          return await origin.root(async (ctx) => {
            assert.equal(offer.originSessionId, session);
            assert.equal(offer.conversationId, conversation);
            const requestId = offer.requestId;
            if (offers.length === 1) {
              assert.equal(offer.notice, "A delegated attempt needs input.");
              assert.deepEqual(
                origin.starts,
                [],
                "no origin worker before the first checked offer",
              );
              approval = { requestId, kind: "decision-origin" };
              const fence = await ctx.get(Fence, {});
              assert.equal(
                await fence.reserve(
                  {
                    peer: destinationId,
                    attempt: requestId,
                    session,
                    conversation,
                  },
                  ctx,
                ),
                true,
              );
              const placement = await ctx.get(Placement, { session });
              const ack = await placement.place(
                { conversation, attempt: requestId },
                ctx,
              );
              const proof = await placement.audit({ conversation }, ctx);
              assert.equal(proof.text, offer.notice);
              assert.equal(proof.plugin, "mesh.fence-fixture");
              assert.equal(proof.queued, "0");
              assert.equal(proof.inputs, "1");
              assert.equal(proof.answers, "1");
              assert.equal(proof.submissionId, ack.submissionId);
              assert.equal(ack.requestId, `mesh.fence-fixture:${requestId}`);
              turn = {
                attempt: requestId,
                conversation,
                submission: ack.submissionId,
              };
              incarnation = origin.currentWorker(session);
              assert.ok(incarnation);
              ids.push(ack.submissionId);
              return mode === "lost first" ? undefined : { ...ack, requestId };
            }
            assert.equal(offers.length, 2);
            assert.equal(offer.notice, "A delegated attempt completed.");
            assert.notEqual(requestId, turn.attempt);
            assert.equal(await eligible(), "ready");
            approval = {
              requestId: mode === "wrong grant" ? randomUUID() : requestId,
              kind: "completed",
            };
            const placement = await ctx.get(Placement, { session });
            const deliver = () =>
              placement.completeNotice({ ...turn, requestId }, ctx);
            if (mode === "wrong grant") {
              await assert.rejects(
                deliver(),
                /Notice not permitted/,
                "wrong second approval cannot reach the harness",
              );
              return;
            }
            second = await deliver();
            assert.equal(second.text, offer.notice);
            assert.equal(second.plugin, "mesh.fence-fixture");
            assert.equal(second.requestId, `mesh.fence-fixture:${requestId}`);
            assert.equal(
              new Set([
                second.firstEntry,
                second.firstAnswer,
                second.entry,
                second.answer,
              ]).size,
              4,
              "two distinct input/answer pairs",
            );
            assert.notEqual(second.submissionId, turn.submission);
            ids.push(second.submissionId);
            return mode === "lost second"
              ? undefined
              : {
                  session,
                  conversation,
                  requestId,
                  submissionId: second.submissionId,
                };
          });
        } catch (e) {
          error = e;
          throw e;
        }
      };
      const run = async () => {
        const result = await watchContinuation(
          use,
          scope,
          read,
          eligible,
          submit,
          new AbortController().signal,
          ref,
        );
        if (error) throw error;
        return result;
      };
      function audit(states) {
        const db = new DatabaseSync(
          join(origin.server.dataDir, "server", "store.sqlite"),
          { readOnly: true },
        );
        try {
          const { name } = db
            .prepare("SELECT name FROM chord_tables WHERE name LIKE ?")
            .get("%:mesh.federation.continuation-outbox");
          const records = db
            .prepare(
              `SELECT * FROM "${name.replaceAll('"', '""')}" ORDER BY revision`,
            )
            .all();
          assert.equal(records.length, states.length);
          for (const [index, row] of records.entries()) {
            assert.equal(row.revision, index + 1);
            assert.equal(row.attemptId, ref.attemptId);
            assert.equal(row.delegationId, ref.delegationId);
            assert.equal(row.requestId, offers[index]);
            assert.equal(row.state, states[index]);
            assert.equal(
              row.acceptedSubmissionId,
              states[index] === "accepted" ? ids[index] : null,
              "durable receipt matches the actual handoff, never inferred",
            );
          }
        } finally {
          db.close();
        }
      }
      const lost = mode === "lost first";
      const states = [lost ? "unknown" : "accepted"];
      const firstDisposition = await run();
      assert.equal(firstDisposition, states[0]);
      audit(states);
      assert.equal(
        (await use((store) => store.currentNotification(ref))).outcome
          .requestId,
        initial.decision,
      );
      assert.equal(
        await eligible(),
        "ready",
        "first turn settled on the same idle main",
      );
      if (firstDisposition !== "accepted") {
        permit.resolve(undefined);
        assert.equal(
          await dest.observed(),
          false,
          "no progress grant after lost first receipt",
        );
      } else {
        permit.resolve({
          peer: caller,
          receipt,
          decision: initial.decision,
          revision: 1,
          active: () => true,
        });
        assert.equal(
          await dest.observed(),
          true,
          "second independent declaration published within the original deadline",
        );
        states.push(mode === "accepted" ? "accepted" : "unknown");
        assert.equal(await run(), states[1]);
      }
      await dest.host.root(async (ctx) => {
        const placement = await ctx.get(Placement, {
          session: dest.host.session,
        });
        const audit = await placement.audit(
          { conversation: dest.host.conversation },
          ctx,
        );
        assert.equal(
          audit.inputs,
          lost ? "1" : "2",
          "no destination progress input after unknown first receipt",
        );
        assert.equal(audit.queued, "0");
      });
      audit(states);
      assert.equal(await run(), "not-reserved");
      assert.equal(origin.currentWorker(session), incarnation);
      await origin.root(async (ctx) => {
        const placement = await ctx.get(Placement, { session });
        if (!lost)
          await assert.rejects(
            placement.completeNotice({ ...turn, requestId: offers[1] }, ctx),
            /Not a ready test origin/,
            "second notice consumes the only follow-up right",
          );
        const proof = await placement.audit({ conversation }, ctx);
        const count = lost || mode === "wrong grant" ? "1" : "2";
        assert.equal(proof.inputs, count, "actual input count after replay");
        assert.equal(proof.answers, count);
        assert.equal(proof.queued, "0");
      });
      await origin.restart();
      await dest.host.restart();
      assert.equal(await run(), "not-reserved");
      audit(states);
      assert.deepEqual(claims, offers);
      assert.equal(offers.length, states.length);
      assert.deepEqual(origin.starts, [session]);
      assert.deepEqual(dest.host.starts, [dest.host.session]);
      assert.deepEqual(origin.server.errors, []);
    },
  );
