// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortController */
import assert from "node:assert/strict";
import { test } from "node:test";
import { env } from "node:process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { PHONE } from "@earendil-works/pi-roam/v1/testing";
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";
import { makeHost } from "./fence-fixture/host.mjs";
import { makeDestination } from "./fence-fixture/destination.mjs";
import { assignment } from "./fence-fixture/intent.mjs";
import {
  inboxIntent,
  startChoice,
  steerChoice,
  skipSteer,
} from "./fence-fixture/inbox.mjs";
import { listenTrial } from "./fence-fixture/transport.mjs";
import { Placement } from "./fence-fixture/contract.ts";
import { correctedControl } from "./correction-fixture/flow.mjs";

import { fixtures } from "./correction-fixture/setup.mjs";
if (env.M7_INBOX_UI === "1")
  for (const mode of ["accept", "decline", "lost"])
    test("ADR 0097 two browsers " + mode, { timeout: 60000 }, async (t) => {
      const { choose } = await import("./fence-fixture/inbox-browser.mjs");
      const { model, view } = await fixtures();
      const caller = randomUUID(),
        peerId = randomUUID();
      const origin = await makeHost(t, () => false, [], undefined, {
        receiptView: view,
      });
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
        store.create({
          requestId: randomUUID(),
          peerId,
          assignment,
          continuation: "notification-only",
        }),
      );
      const { delegationId, attemptId } = attempt;
      const dest = await makeDestination(
        t,
        {
          peer: caller,
          destinationId: peerId,
          delegation_id: delegationId,
          attempt_id: attemptId,
        },
        undefined,
        undefined,
        { correctionModel: model },
      );
      const { host } = dest;
      let verified = 0,
        dispatch = 0,
        actions = 0,
        receipt;
      const steer = correctedControl(dest);
      const link = await listenTrial(
        t,
        caller,
        peerId,
        {
          place: async (...args) => {
            dispatch++;
            receipt = await dest.place(...args);
            return receipt;
          },
        },
        {
          "roam.steer": async (...args) => {
            actions++;
            const result = await steer(...args);
            verified++;
            if (mode === "lost") throw Error("Lost after verified correction");
            return result;
          },
        },
      );
      const cancel = new AbortController();
      t.after(() => cancel.abort());
      const start = await inboxIntent(
        origin,
        attempt,
        caller,
        link,
        { execute: () => true, observe: () => false, continue: () => false },
        cancel.signal,
      );
      assert.equal(dispatch, 0);
      await choose(
        origin,
        start.request,
        attemptId,
        startChoice,
        [peerId, delegationId],
        {
          afterAnswer: async (desktop, url) => {
            assert.equal(await start.done, "bound");
            assert.equal(dispatch, 1);
            const row = await use((store) =>
              store.get({ delegationId, attemptId }),
            );
            assert.equal(row.binding.sessionId, host.session);
            assert.equal(row.binding.submissionId, receipt.submission_id);
            const held = () =>
              host.root(async (ctx) =>
                (await ctx.get(Placement, { session: host.session })).holding(
                  {},
                  ctx,
                ),
              );
            for (let i = 0; i < 60 && !(await held()); i++) await delay(40);
            assert.equal(await held(), true, "original turn actively held");
            const pid = (await host.runner()).pids();
            assert.equal(pid.length, 1);
            dest.allowTurn(caller, receipt, "steer");
            const decision = await view.offer(
              origin,
              caller,
              link,
              receipt,
              () => true,
              cancel.signal,
            );
            assert.notEqual(start.request, decision.request);
            await desktop.open(`${url}/?app=mesh.correction.result`);
            await desktop.wait(
              `!!document.querySelector('[data-correction="waiting"]')`,
            );
            assert.equal(
              await desktop.evaluate(
                `document.body.innerText.includes('${attemptId}')`,
              ),
              true,
            );
            assert.equal(actions, 0);
            const marker = randomUUID();
            await desktop.evaluate(`window.receiptCheck='${marker}'`);
            await choose(
              origin,
              decision.request,
              attemptId,
              mode === "decline" ? skipSteer : steerChoice,
              [host.session, delegationId, "Apply the isolated correction."],
              { viewport: PHONE },
            );
            const expected =
              mode === "decline"
                ? "denied"
                : mode === "lost"
                  ? "unknown"
                  : "steered";
            assert.equal(
              await decision.done,
              expected,
              "verified correction receipt only",
            );
            await desktop.wait(
              `!!document.querySelector('[data-correction="${expected}"]')`,
            );
            assert.equal(
              await desktop.evaluate("window.receiptCheck"),
              marker,
              "original desktop document, no refresh",
            );
            assert.equal(
              await desktop.evaluate(
                `document.body.innerText.includes('Corrected marker: GREEN')`,
              ),
              mode === "accept",
              "no corrected result without verified acknowledgement",
            );
            assert.equal(actions, Number(mode !== "decline"));
            assert.equal(
              verified,
              actions,
              "a lost receipt must follow a verified correction",
            );
            assert.equal(dispatch, 1);
            assert.deepEqual(host.starts, [host.session]);
            assert.deepEqual((await host.runner()).pids(), pid);
            assert.deepEqual(origin.starts, []);
            if (mode === "decline") assert.equal(await held(), true);
            else {
              const audit = await host.root(async (ctx) =>
                (await ctx.get(Placement, { session: host.session })).audit(
                  { conversation: host.conversation },
                  ctx,
                ),
              );
              assert.equal(audit.inputs, "2");
              assert.equal(audit.queued, "0");
              assert.equal(audit.text, "Apply the isolated correction.");
            }
            assert.equal(
              (await use((store) => store.get({ delegationId, attemptId })))
                .outcome,
              undefined,
            );
          },
        },
      );
    });
