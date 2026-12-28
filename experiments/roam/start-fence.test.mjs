// SPDX-License-Identifier: GPL-3.0-or-later
import { makeHost } from "./fence-fixture/host.mjs";
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";
import { continueOnce } from "./fence-fixture/continue.ts";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { join } from "node:path";

import { setTimeout as wait } from "node:timers/promises";
import { BACKGROUND_CONTEXT as c, Session } from "@earendil-works/pi-roam/v1";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { Fence, fixture, Placement } from "./fence-fixture/contract.ts";

for (const terminal of [true, false])
  test(
    `isolated required start fence: one placement, ${terminal ? "terminal exit" : "ordinary worker loss"}, no recovery on retry or restart`,
    { timeout: 45000 },
    async (t) => {
      const host = await makeHost(t, async () => "continuation");
      const { root, session, conversation, runner } = host;
      // Synthetic trusted destination. The origin, outbox, wake and receipt are real.
      const origin = { originSessionId: session, conversationId: conversation };
      const storeAt = (ctx) => attemptsForOrigin(ctx, async () => origin);
      const projection = await root(async (ctx) => {
        const store = storeAt(ctx);
        const { attempt } = await store.create({
          requestId: randomUUID(),
          peerId: randomUUID(),
          assignment: "Synthetic remote work",
        });
        const binding = {
          peerId: attempt.peerId,
          delegationId: attempt.delegationId,
          attemptId: attempt.attemptId,
          sessionId: randomUUID(),
          submissionId: "3",
        };
        await store.bind(binding);
        const projection = {
          ...binding,
          revision: 1,
          outcome: { kind: "input-required", requestId: randomUUID() },
        };
        await store.reviseOutcome(projection);
        return projection;
      });
      const notice = async () =>
        root(async (ctx) =>
          (await storeAt(ctx).listNotifications()).rows.find(
            (n) => n.attemptId === projection.attemptId,
          ),
        );
      const { requestId } = await notice();
      const ref = {
        session,
        conversation,
        attempt: requestId,
        peer: projection.peerId,
      };
      const dispatch = (eligibility, place) =>
        root((ctx) =>
          continueOnce(
            storeAt(ctx),
            origin,
            requestId,
            async () => ({ projection, eligibility }),
            place,
          ),
        );
      let calls = 0;
      const unexpected = async () => {
        calls++;
        throw Error("unexpected handoff");
      };
      const fence = (method, input = {}) =>
        root(async (ctx) => (await ctx.get(Fence, {}))[method](input, ctx));

      const denied = async (id, label) => {
        const current = await runner();
        await assert.rejects(
          current.start(Session({ session: id }), c),
          /No fresh attempt permit/,
          label,
        );
        assert.deepEqual(current.pids(), [], "denied before forking");
      };
      assert.equal(await fence("phase"), "empty");
      await denied(session, "no implicit startup grant");
      assert.equal(await dispatch("busy", unexpected), "not-reserved");
      assert.equal(
        (await notice()).state,
        "pending",
        "busy leaves the notice outside the worker inbox",
      );
      assert.deepEqual((await runner()).pids(), []);
      // Revoke on the second observation of a separate decision. No worker
      // or pending delivery may survive this change of authority.
      const withdrawn = await root(async (ctx) => {
        const store = storeAt(ctx);
        const { attempt } = await store.create({
          requestId: randomUUID(),
          peerId: projection.peerId,
          assignment: "Revocation test",
        });
        const binding = {
          peerId: attempt.peerId,
          delegationId: attempt.delegationId,
          attemptId: attempt.attemptId,
          sessionId: randomUUID(),
          submissionId: "3",
        };
        await store.bind(binding);
        const current = { ...projection, ...binding };
        await store.reviseOutcome(current);
        const item = (await store.listNotifications()).rows.find(
          (n) => n.attemptId === attempt.attemptId,
        );
        let reads = 0;
        const outcome = await continueOnce(
          store,
          origin,
          item.requestId,
          async () => ({
            projection: current,
            eligibility: ++reads === 1 ? "ready" : "revoked",
          }),
          unexpected,
        );
        assert.equal(
          outcome,
          "withheld",
          "revocation between reserve and placement prevents handoff",
        );
        assert.equal(reads, 2);
        assert.equal(calls, 0, "revoked notice cannot acquire a worker");
        return { id: item.requestId, projection: current };
      });
      const submit = async (offer) => {
        calls++;
        assert.equal(offer.notice, "A delegated attempt needs input.");
        assert.equal(offer.requestId, ref.attempt);
        assert.equal(await fence("reserve", ref), true);
        await denied(
          randomUUID(),
          "a different session cannot consume this permit",
        );
        assert.equal(
          await fence("reserve", ref),
          false,
          "duplicate start refused",
        );
        return root(async (ctx) => {
          const placement = await ctx.get(Placement, { session });
          const input = { conversation, attempt: ref.attempt };
          await assert.rejects(
            placement.place({ ...input, attempt: randomUUID() }, ctx),
            /Attempt not permitted/,
            "a fresh worker is not admission for another attempt",
          );
          const race = await Promise.allSettled([
            placement.place(input, ctx),
            placement.place(input, ctx),
          ]);
          const won = race.filter((r) => r.status === "fulfilled");
          assert.equal(
            won.length,
            1,
            "server grants one placement under contention",
          );
          assert.match(
            String(race.find((r) => r.status === "rejected").reason),
            /Attempt not permitted/,
          );
          const receipt = won[0].value;
          assert.equal(receipt.session, session);
          assert.equal(receipt.conversation, conversation);
          assert.equal(receipt.requestId, `mesh.fence-fixture:${ref.attempt}`);
          assert.match(
            receipt.submissionId,
            /^[1-9][0-9]*$/,
            "actual Durable submission, not the local request ID",
          );
          assert.ok(["queued", "placed", "done"].includes(receipt.status));
          await assert.rejects(
            placement.place({ ...input, attempt: randomUUID() }, ctx),
            /Attempt not permitted/,
            "worker cannot admit a second attempt",
          );
          return { ...receipt, requestId: offer.requestId };
        });
      };
      let verified, failure;
      const result = await dispatch("ready", async (offer) => {
        try {
          verified = await submit(offer);
        } catch (error) {
          failure = error;
          throw error;
        }
        if (!terminal) throw Error("receipt lost after real acceptance");
        return verified;
      });
      if (failure) throw failure;
      assert.ok(verified, "trusted offer produced a real verified placement");
      assert.equal(result, terminal ? "accepted" : "unknown");
      const auditOutbox = () => {
        const db = new DatabaseSync(
          join(host.server.dataDir, "server", "store.sqlite"),
          { readOnly: true },
        );
        try {
          const { name } = db
            .prepare("SELECT name FROM chord_tables WHERE name LIKE ?")
            .get("%:mesh.federation.continuation-outbox");
          const rows = db
            .prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`)
            .all();
          assert.equal(rows.length, 2);
          assert.equal(
            rows.find((r) => r.requestId === requestId).acceptedSubmissionId,
            terminal ? verified.submissionId : null,
            "only a verified acceptance stores the actual numeric submission ID",
          );
        } finally {
          db.close();
        }
      };
      auditOutbox();
      assert.equal((await notice()).state, result);
      assert.equal(calls, 1, "busy did not hand off; ready did exactly once");
      await root(async (ctx) => {
        const control = await ctx.get(SessionControl, { session });
        for (let i = 0; i < 80; i++) {
          const answer = await control.answer(
            { conversation, entries: 10 },
            ctx,
          );
          if (answer.state === "idle" && answer.answers.length) {
            const audit = await (
              await ctx.get(Placement, { session })
            ).audit({ conversation }, ctx);
            assert.deepEqual(
              audit,
              {
                outcome: "unknown",
                queued: "0",
                inputs: "1",
                answers: "1",
                text: "A delegated attempt needs input.",
                plugin: fixture.name,
                submissionId: verified.submissionId,
              },
              "one persisted input and answer with exact author, notice and submission",
            );
            assert.deepEqual(
              answer.answers.map((a) => a.text),
              ["One verified answer"],
            );
            return;
          }
          await wait(25);
        }
        assert.fail(
          "the issued permit starts a real worker and admits the exact input",
        );
      });
      const running = await runner();
      assert.equal(
        running.pids().length,
        1,
        "real worker before terminal stop",
      );
      await assert.rejects(
        fence("terminal", { ...ref, peer: randomUUID() }),
        /Attempt mismatch/,
        "different origin cannot stop",
      );
      await assert.rejects(
        fence("terminal", {
          ...ref,
          conversation: String(Number(ref.conversation) + 1),
        }),
        /Attempt mismatch/,
        "different conversation cannot stop",
      );
      assert.equal(running.pids().length, 1);
      if (terminal) {
        assert.equal(await fence("terminal", ref), true);
        assert.equal(
          await fence("terminal", ref),
          true,
          "terminal stop is idempotent",
        );
      } else {
        await running.stop(session);
      }
      assert.deepEqual(running.pids(), [], "exit verified before retry");
      running.retry(session);
      await denied(session, "stock retry does not rearm the start fence");
      await host.restart();
      auditOutbox();
      assert.equal(
        await fence("phase"),
        terminal ? "stopped" : "reserved",
        "slot survived restart",
      );
      assert.equal(
        await fence("reserve", { ...ref, attempt: randomUUID() }),
        false,
        "dedicated slot cannot be reused",
      );
      await denied(session, "restart cannot reopen a stopped worker");
      assert.equal(
        await root((ctx) =>
          continueOnce(
            storeAt(ctx),
            origin,
            withdrawn.id,
            async () => ({
              projection: withdrawn.projection,
              eligibility: "ready",
            }),
            unexpected,
          ),
        ),
        "not-reserved",
        "restored permission cannot revive a suppressed reservation",
      );
      assert.equal(await dispatch("ready", unexpected), "not-reserved");
      assert.equal(
        (await notice()).state,
        result,
        "restart preserves acceptance or uncertainty",
      );
      assert.equal(calls, 1, "reconciliation never retries an uncertain input");
      assert.deepEqual(host.server.errors, []);
    },
  );

test(
  "ADR 0062 worker-local spend watch preserves activity and idle retirement",
  { timeout: 30000 },
  async (t) => {
    const counts = [];
    for (const subscribe of [false, true]) {
      const host = await makeHost(
        t,
        async () => "task",
        ["One answer"],
        undefined,
        { idleMs: 500 },
      );
      const { root, session, conversation } = host;
      const probe = await root(async (ctx) => {
        const attempt = randomUUID();
        assert.equal(
          await (
            await ctx.get(Fence, {})
          ).reserve(
            { peer: randomUUID(), attempt, session, conversation },
            ctx,
          ),
          true,
        );
        const placement = await ctx.get(Placement, { session });
        await placement.place({ conversation, attempt }, ctx);
        const proof = await placement.audit({ conversation }, ctx);
        assert.equal(proof.answers, "1");
        return placement.probeDemand({ subscribe }, ctx);
      });
      assert.equal(
        probe.observed,
        subscribe,
        "positive control must see the actual main conversation through SessionSpend",
      );
      const activity = JSON.parse(probe.activity);
      assert.ok(
        activity.calls > 0,
        "instrumentation measures a real worker call",
      );
      counts.push(activity);
      assert.equal(
        (await host.runner()).pids().length,
        1,
        "real original worker before idle",
      );
      for (let i = 0; i < 60 && (await host.runner()).pids().length; i++)
        await wait(50);
      assert.deepEqual(
        (await host.runner()).pids(),
        [],
        `idle retirement with subscription=${subscribe}`,
      );
      assert.equal(
        (await host.root(host.inspect)).turn,
        "idle",
        "settled turn remains idle",
      );
      await host.restart();
      await wait(700);
      assert.deepEqual(
        host.starts,
        [session],
        "reading spend never restarts the worker",
      );
    }
    assert.deepEqual(
      counts[1],
      counts[0],
      "self-watch cannot add holds, calls, jobs or lingering work",
    );
  },
);
