// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortController, URL, process */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import {
  inboxStop,
  stopChoice,
  keepChoice,
  inboxIntent,
  startChoice,
  refuseChoice,
} from "./fence-fixture/inbox.mjs";
import { owner, person } from "@earendil-works/pi-roam/v1/testing";
import {
  BACKGROUND_CONTEXT as c,
  Request,
  RequestInbox,
} from "@earendil-works/pi-roam/v1";
import { MeshOverseer } from "./packaged/own.ts";
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";
import { makeHost } from "./fence-fixture/host.mjs";
import { makeDestination } from "./fence-fixture/destination.mjs";
import { Fence, Placement } from "./fence-fixture/contract.ts";
import { listenTrial } from "./fence-fixture/transport.mjs";
import { assignment, stagedIntent } from "./fence-fixture/intent.mjs";

for (const mode of [
  ...(process.env.M7_INBOX_UI === "1" ? ["inbox browser"] : []),
  "inbox stop",
  "inbox stop refused",
  "inbox stop withdrawn",
  "inbox stop lost",
  "inbox stop keep",
  "inbox stop stale",
  "inbox yes",
  "inbox no",
  "inbox decline",
  "inbox cancel",
  "inbox expiry",
  "inbox private",
  "inbox restart",
  "inbox denied",
  "completed",
  "input-required",
  "failed",
  "concurrent",
  "independent",
  "passive",
  "lost acceptance",
  "late acceptance",
  "cancel in flight",
  "read denied",
  "lost permission",
  "wrong peer",
  "wrong destination",
  "execution denied",
  "observation denied",
  "superseded",
])
  test(
    `${mode.startsWith("inbox stop") ? "ADR 0087" : mode.startsWith("inbox ") ? "ADR 0086" : "ADR 0085 unattended staged intent:"} ${mode}`,
    { timeout: mode === "inbox browser" ? 80000 : 25000 },
    async (t) => {
      const caller = randomUUID(),
        peerId = randomUUID();
      const cancel = new AbortController();
      let coordinator;
      const origin = await makeHost(
        t,
        (target) => coordinator.authority(target),
        ["One response"],
        undefined,
        {
          packagedStore: fileURLToPath(new URL("./packaged", import.meta.url)),
        },
      );
      const { session, conversation } = origin;
      const scope = { originSessionId: session, conversationId: conversation };
      const use = (fn) =>
        origin.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
      const view = async () => {
        const client = await origin.server.client(
          await owner(origin.server, c),
          c,
        );
        return client.root(
          async (ctx) =>
            (await ctx.get(MeshOverseer, { session })).snapshot({}, ctx),
          c,
        );
      };
      const { attempt } = await use((store) =>
        store.create({
          requestId: randomUUID(),
          peerId,
          assignment,
          ...(["passive", "independent"].includes(mode)
            ? { continuation: "notification-only" }
            : {}),
        }),
      );
      const tuple = {
        delegation_id: attempt.delegationId,
        attempt_id: attempt.attemptId,
      };
      const kind = ["input-required", "failed"].includes(mode)
        ? mode
        : "completed";
      const dest = await makeDestination(
        t,
        { peer: caller, destinationId: peerId, ...tuple },
        [`\u0001call report_attempt ${JSON.stringify({ kind })}`, "Reported"],
      );
      const counts = { dispatch: 0, wait: 0, read: 0 };
      // Destination operator setup: separate read opt-in for this one placement.
      const readGrant = mode !== "read denied";
      let receipt,
        dispatchState,
        allowed = true;
      const stopping =
        mode.startsWith("inbox stop") || mode === "inbox browser";
      let stops = 0;
      const link = await listenTrial(
        t,
        caller,
        peerId,
        {
          place: async (peer, input, recheck) => {
            counts.dispatch++;
            dispatchState = (
              await use((store) =>
                store.get({
                  delegationId: attempt.delegationId,
                  attemptId: attempt.attemptId,
                }),
              )
            ).dispatch;
            receipt = await dest.place(peer, input, recheck);
            if (readGrant) dest.allowRead(caller, receipt);
            if (mode === "late acceptance") await delay(4000);
            if (mode === "lost acceptance") throw Error("withheld receipt");
            if (mode === "cancel in flight") cancel.abort();
            return receipt;
          },
          awaitOutcome: (...args) => {
            counts.wait++;
            return dest.observeReport(...args);
          },
          readOutcome: (...args) => {
            counts.read++;
            if (mode === "lost permission" && counts.read === 2)
              allowed = false;
            return dest.readOutcome(...args);
          },
        },
        stopping
          ? {
              ...dest.controls,
              "roam.stop": async (...args) => {
                stops++;
                const result = await dest.controls["roam.stop"](...args);
                if (mode === "inbox stop lost")
                  throw Error("Withheld terminal receipt");
                return result;
              },
            }
          : undefined,
      );
      const permissions = {
        execute: () => mode !== "execution denied" && mode !== "inbox denied",
        observe: () => mode !== "observation denied",
        continue: () => allowed,
      };
      const open = () =>
        stagedIntent(
          origin,
          attempt,
          mode === "wrong peer" ? randomUUID() : caller,
          mode === "wrong destination"
            ? { ...link, peer: { ...link.peer, id: randomUUID() } }
            : link,
          permissions,
          mode === "late acceptance" ? 3000 : undefined,
        );
      if (mode === "superseded")
        await use((store) =>
          store.create(
            {
              requestId: randomUUID(),
              retryOf: {
                delegationId: attempt.delegationId,
                attemptId: attempt.attemptId,
              },
            },
            async () => true,
          ),
        );
      const inbox = mode.startsWith("inbox ");
      coordinator = inbox
        ? await inboxIntent(
            origin,
            attempt,
            caller,
            link,
            permissions,
            cancel.signal,
            mode === "inbox expiry" ? 1500 : undefined,
          )
        : open();
      const run = () =>
        inbox ? coordinator.done : coordinator.start(cancel.signal);
      assert.deepEqual(origin.starts, []);
      assert.deepEqual(dest.host.starts, []);
      if (inbox) {
        const client = await origin.server.client(
          await owner(origin.server, c),
          c,
        );
        const { request } = coordinator;
        const rows = await client.root(
          async (ctx) =>
            (await ctx.get(RequestInbox, {})).actionablePage(
              { limit: 10 },
              ctx,
            ),
          c,
        );
        assert.deepEqual(
          rows.rows.map((row) => row.request),
          [request],
        );
        assert.ok(JSON.stringify(rows).includes(attempt.attemptId));
        const answer = (as, text) =>
          as.root(
            async (ctx) =>
              (await ctx.get(Request, { request })).answer(
                { answer: { text } },
                ctx,
              ),
            c,
          );
        if (mode === "inbox private" || mode === "inbox yes") {
          const other = await person(
            origin.server,
            {
              name: "Not the owner",
              in: [mode === "inbox private" ? session : origin.project],
              role: "viewer",
            },
            c,
          );
          await assert.rejects(
            answer(await origin.server.client(other, c), startChoice),
            { code: "forbidden" },
            "viewer cannot answer the owner request",
          );
        }
        assert.deepEqual(counts, { dispatch: 0, wait: 0, read: 0 });
        if (mode === "inbox browser") {
          await (
            await import("./fence-fixture/inbox-browser.mjs")
          ).choose(origin, request, attempt.attemptId);
        } else if (mode === "inbox restart") {
          await origin.restart();
          await answer(
            await origin.server.client(await owner(origin.server, c), c),
            startChoice,
          );
        } else if (mode === "inbox decline")
          await client.root(
            async (ctx) =>
              (await ctx.get(Request, { request })).decline({}, ctx),
            c,
          );
        else if (mode !== "inbox expiry") {
          if (mode === "inbox cancel") cancel.abort();
          await answer(
            client,
            mode === "inbox no" ? refuseChoice : startChoice,
          );
          await assert.rejects(
            answer(client, startChoice),
            { code: "invalid" },
            "closed owner question rejects another answer",
          );
        }
        if (!stopping && mode !== "inbox yes") {
          if (mode === "inbox expiry") {
            await run();
            await assert.rejects(
              answer(client, startChoice),
              { code: "invalid" },
              "closed owner question rejects another answer",
            );
          }
          assert.equal(
            await run(),
            "denied",
            "only a current exact owner start decision admits dispatch",
          );
          assert.deepEqual(counts, { dispatch: 0, wait: 0, read: 0 });
          assert.deepEqual(origin.starts, []);
          assert.deepEqual(dest.host.starts, []);
          return;
        }
      }
      // No approval, input, wait, observation or reconciliation calls from the
      // controller after this point. Only the coordinator drives the operation.
      if (
        [
          "wrong peer",
          "wrong destination",
          "execution denied",
          "superseded",
        ].includes(mode)
      ) {
        assert.equal(
          await run(),
          mode === "superseded" ? "spent" : "denied",
          "ineligible intent never consumes dispatch",
        );
        assert.equal(
          (await view()).attempts.find(
            (row) => row.attempt === attempt.attemptId,
          ).dispatch,
          "recorded",
        );
        assert.deepEqual(counts, { dispatch: 0, wait: 0, read: 0 });
        assert.deepEqual(dest.host.starts, []);
        return;
      }
      if (mode === "read denied") await assert.rejects(run(), { code: -32004 });
      else if (mode === "independent")
        assert.deepEqual(
          (await Promise.all([run(), open().start(cancel.signal)])).sort(),
          ["not-reserved", "spent"],
          "independent dispatchers consume one durable right",
        );
      else if (mode === "concurrent")
        assert.deepEqual((await Promise.all([run(), run()])).sort(), [
          "accepted",
          "spent",
        ]);
      else
        assert.equal(
          await run(),
          {
            "late acceptance": "uncertain",
            "lost acceptance": "uncertain",
            "cancel in flight": "bound",
            passive: "not-reserved",
            "lost permission": "not-reserved",
            "observation denied": "bound",
          }[mode] ?? "accepted",
        );
      const before = await view();
      const [row] = before.attempts;
      assert.equal(before.attempts.length, 1);
      assert.equal(row.attempt, attempt.attemptId);
      assert.equal(
        dispatchState,
        "uncertain",
        "durable uncertain marker precedes the only outbound request",
      );
      assert.equal(
        await dest.observed(),
        true,
        "actual destination settlement",
      );
      const uncertain = ["lost acceptance", "late acceptance"].includes(mode),
        waited =
          !uncertain &&
          mode !== "cancel in flight" &&
          mode !== "observation denied",
        reported = waited && readGrant,
        automatic =
          reported &&
          !["passive", "independent"].includes(mode) &&
          mode !== "lost permission";
      assert.deepEqual(
        counts,
        {
          dispatch: 1,
          wait: waited ? 1 : 0,
          read: automatic
            ? 3
            : reported
              ? ["passive", "independent"].includes(mode)
                ? 1
                : 2
              : 0,
        },
        "one dispatch, one independently authorized wait and fresh reads only",
      );
      assert.equal(row.dispatch, uncertain ? "uncertain" : "bound");
      assert.equal(
        row.submission,
        uncertain ? undefined : receipt.submission_id,
      );
      assert.equal(row.session, uncertain ? undefined : receipt.session_id);
      assert.equal(row.outcome, reported ? kind : undefined);
      assert.equal(before.notifications.length, reported ? 1 : 0);
      assert.equal(
        row.delivery,
        automatic
          ? "accepted"
          : ["passive", "independent"].includes(mode)
            ? "notification-only"
            : mode === "lost permission"
              ? "suppressed"
              : undefined,
      );
      assert.deepEqual(
        origin.starts,
        automatic ? [session] : [],
        "only automatic verified outcome can wake the origin",
      );
      if (automatic)
        await origin.root(async (ctx) => {
          const placement = await ctx.get(Placement, { session });
          const proof = await placement.audit({ conversation }, ctx);
          assert.equal(proof.inputs, "1");
          assert.equal(proof.answers, "1");
          assert.equal(proof.queued, "0");
          assert.equal(proof.plugin, "mesh.fence-fixture");
          assert.equal(
            proof.text,
            kind === "input-required"
              ? "A delegated attempt needs input."
              : `A delegated attempt ${kind}.`,
          );
        });
      if (stopping) {
        const { host } = dest;
        const pids = async () => (await host.runner()).pids();
        const phase = () =>
          host.root(async (ctx) => (await ctx.get(Fence, {})).phase({}, ctx));
        const alive = await pids();
        assert.equal(
          alive.length,
          1,
          "completion leaves an actual worker to stop",
        );
        assert.equal(stops, 0, "start approval does not grant stop");
        const offer = (tuple) =>
          inboxStop(origin, caller, link, tuple, () => allowed, cancel.signal);
        await assert.rejects(
          offer({ ...receipt, submission_id: "99" }),
          /No eligible completed binding/,
        );
        dest.allowStop(caller, receipt);
        const stop = await offer(receipt);
        assert.notEqual(stop.request, coordinator.request);
        if (mode === "inbox stop withdrawn") allowed = false;
        if (mode === "inbox stop refused") dest.revokeStop();
        if (mode === "inbox stop stale")
          await use((store) =>
            store.reviseOutcome({
              delegationId: attempt.delegationId,
              attemptId: attempt.attemptId,
              peerId,
              sessionId: receipt.session_id,
              submissionId: receipt.submission_id,
              revision: 2,
              outcome: { kind: "completed" },
            }),
          );
        const client = await origin.server.client(
          await owner(origin.server, c),
          c,
        );
        const answer = (text) =>
          client.root(
            async (ctx) =>
              (await ctx.get(Request, { request: stop.request })).answer(
                { answer: { text } },
                ctx,
              ),
            c,
          );
        await assert.rejects(
          answer(startChoice),
          { code: "invalid" },
          "start answer cannot authorize stop",
        );
        if (mode === "inbox browser")
          await (
            await import("./fence-fixture/inbox-browser.mjs")
          ).choose(origin, stop.request, attempt.attemptId, stopChoice);
        else await answer(mode === "inbox stop keep" ? keepChoice : stopChoice);
        await assert.rejects(answer(stopChoice), { code: "invalid" });
        const denied = [
          "inbox stop withdrawn",
          "inbox stop keep",
          "inbox stop stale",
        ].includes(mode);
        const stopped = !denied && mode !== "inbox stop refused";
        assert.equal(
          await stop.done,
          denied
            ? "denied"
            : mode === "inbox stop lost" || !stopped
              ? "unknown"
              : "exit-confirmed",
          "separate owner choice, current binding and exact stop receipt required",
        );
        assert.equal(
          stops,
          denied ? 0 : 1,
          "one stop at most, none after origin refusal",
        );
        assert.deepEqual(
          await pids(),
          stopped ? [] : alive,
          "only both approvals can terminate the original worker",
        );
        assert.equal(await phase(), stopped ? "stopped" : "reserved");
        if (stopped) {
          await host.restart();
          assert.equal(
            await phase(),
            "stopped",
            "terminal decision persisted before exit",
          );
        }
        if (mode === "inbox stop stale") return;
        assert.deepEqual(
          (await view()).attempts,
          before.attempts,
          "terminal action leaves completion history unchanged",
        );
      }
      const previous = { ...counts };
      await origin.restart();
      coordinator = open();
      assert.equal(
        await coordinator.start(new AbortController().signal),
        "spent",
        "fresh coordinator cannot replay a spent intent",
      );
      assert.deepEqual((await view()).attempts, before.attempts);
      assert.deepEqual(counts, previous);
      assert.deepEqual(origin.starts, automatic ? [session] : []);
      assert.deepEqual(dest.host.starts, [dest.host.session]);
    },
  );
