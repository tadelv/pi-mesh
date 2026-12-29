// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal, process */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { owner, person } from "@earendil-works/pi-roam/v1/testing";
import {
  BACKGROUND_CONTEXT as c,
  Request,
  RequestInbox,
  until,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { Fence, PublishApproval } from "./fence-fixture/contract.ts";
import {
  makeDestination,
  verifiedPublication,
} from "./fence-fixture/destination.mjs";
import { agent, connect, verifiedOutcome } from "./fence-fixture/transport.mjs";

for (const mode of [
  "allow",
  "deny",
  "decline",
  "withdraw",
  "privacy",
  "expiry",
  ...(process.env.M7_INBOX_UI === "1" ? ["browser", "browser deny"] : []),
])
  test(
    `ADR 0088 native worker permission: ${mode}`,
    { timeout: mode === "expiry" ? 65000 : 20000 },
    async (t) => {
      const caller = randomUUID(),
        destinationId = randomUUID(),
        tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
      const approved = ["allow", "browser"].includes(mode);
      let audit;
      const dest = await makeDestination(
        t,
        { peer: caller, destinationId, ...tuple },
        ['\u0001call report_attempt {"kind":"completed"}', "After approval"],
        undefined,
        {
          permission: true,
          beforePublish: async () => {
            if (mode === "privacy")
              await person(
                host.server,
                {
                  name: "Changed membership",
                  in: [host.session],
                  role: "viewer",
                },
                c,
              );
          },
          audited: (e) => {
            audit = e;
          },
        },
      );
      const { host } = dest;
      const client = await host.server.client(await owner(host.server, c), c);
      const { receipt, peer, options } = await connect(
        t,
        caller,
        destinationId,
        dest,
        tuple,
      );
      dest.allowRead(caller, receipt);
      const read = () =>
        agent.sendSkill(peer, "roam.outcome", receipt, options);
      const item = await client.root(
        async (ctx) => {
          const inbox = await ctx.get(RequestInbox, {});
          const watch = await inbox.revision.watch(ctx);
          try {
            for (;;) {
              const rev = inbox.revision.value;
              const { rows } = await inbox.actionablePage({ limit: 5 }, ctx);
              if (rows.length) {
                assert.equal(rows.length, 1);
                return rows[0];
              }
              await until(inbox.revision, (x) => x !== rev, ctx);
            }
          } finally {
            await watch.stop();
          }
        },
        withAbortSignal(AbortSignal.timeout(4000), c),
      );
      assert.equal(item.type, PublishApproval.name);
      assert.equal(item.input.attempt, tuple.attempt_id);
      const request = item.request;
      assert.equal(audit, undefined, "worker still parked before permission");
      await assert.rejects(
        read(),
        { code: -32004 },
        "pending request is not an outcome",
      );
      const answer = (allow) =>
        client.root(
          async (ctx) =>
            (await ctx.get(Request, { request })).answer(
              { answer: { allow } },
              ctx,
            ),
          c,
        );
      if (mode === "withdraw") dest.withdraw();
      if (mode.startsWith("browser"))
        await (
          await import("./fence-fixture/inbox-browser.mjs")
        ).choose(host, request, tuple.attempt_id, approved);
      else if (mode === "decline")
        await client.root(
          async (ctx) => (await ctx.get(Request, { request })).decline({}, ctx),
          c,
        );
      else if (mode === "expiry")
        assert.equal(
          await dest.observed(),
          false,
          "unanswered request expires without publication",
        );
      else await answer(mode !== "deny");
      await assert.rejects(
        answer(true),
        { code: "invalid" },
        "duplicate owner answer cannot resume the worker twice",
      );
      assert.equal(
        await dest.observed(),
        approved,
        "only owner-approved live declaration can publish",
      );
      assert.equal(audit.inputs, "1");
      assert.equal(audit.answers, "2");
      assert.equal(audit.queued, "0");
      assert.equal(audit.submissionId, receipt.submission_id);
      assert.equal(
        audit.permission,
        approved || mode === "withdraw" || mode === "privacy"
          ? request
          : undefined,
      );
      if (mode === "allow") {
        const view = await client.root(
          async (ctx) => (await ctx.get(Request, { request })).read({}, ctx),
          c,
        );
        const expected = {
          session: host.session,
          conversation: host.conversation,
          attempt: tuple.attempt_id,
          approver: (await owner(host.server, c)).person,
        };
        const auth = view.outcome;
        assert.equal(
          verifiedPublication(expected, audit, view, auth),
          true,
          "positive permission joins the actual invocation",
        );
        for (const [clause, patch] of Object.entries({
          request: { request: randomUUID() },
          type: { type: "other" },
          attempt: { input: { attempt: randomUUID() } },
          invocation: {
            conversation: { ...view.conversation, toolCall: "other" },
          },
          main: { conversation: { ...view.conversation, key: "99" } },
        }))
          assert.equal(
            verifiedPublication(expected, audit, { ...view, ...patch }, auth),
            false,
            `refuse substituted ${clause}`,
          );
        assert.equal(
          verifiedPublication(expected, audit, view, {
            ...auth,
            answers: [{ ...auth.answers[0], person: randomUUID() }],
          }),
          false,
          "refuse another person's affirmative",
        );
      }
      // Independent of the volatile read permission and discovery lifetime.
      assert.equal(
        await host.root(async (ctx) =>
          (await ctx.get(Fence, {})).reportState(
            {
              peer: caller,
              session: host.session,
              conversation: host.conversation,
              attempt: tuple.attempt_id,
              delegation: tuple.delegation_id,
              submission: receipt.submission_id,
            },
            ctx,
          ),
        ),
        approved ? "ready" : "absent",
        "only an approved declaration reaches the destination store",
      );
      if (mode === "expiry") {
        const view = await client.root(
          async (ctx) => (await ctx.get(Request, { request })).read({}, ctx),
          c,
        );
        assert.equal(
          view.outcome.kind,
          "expired",
          "stock request actually expired before refusal",
        );
        await assert.rejects(
          read(),
          /current discovery/,
          "45-second question outlives the original discovery entry",
        );
      } else if (approved)
        assert.deepEqual(verifiedOutcome(await read(), receipt), {
          ...receipt,
          revision: 1,
          outcome: { kind: "completed" },
        });
      else
        await assert.rejects(
          read(),
          { code: -32004 },
          "no declaration after refusal or withdrawal",
        );
      assert.deepEqual(host.starts, [host.session]);
    },
  );
