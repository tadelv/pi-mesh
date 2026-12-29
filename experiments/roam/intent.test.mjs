// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortController, URL */
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import { BACKGROUND_CONTEXT as c } from "@earendil-works/pi-roam/v1";
import { MeshOverseer } from "./packaged/own.ts";
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";
import { makeHost } from "./fence-fixture/host.mjs";
import { makeDestination } from "./fence-fixture/destination.mjs";
import { Placement } from "./fence-fixture/contract.ts";
import { listenTrial } from "./fence-fixture/transport.mjs";
import { assignment, stagedIntent } from "./fence-fixture/intent.mjs";

for (const mode of [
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
    `ADR 0085 unattended staged intent: ${mode}`,
    { timeout: 25000 },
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
      const link = await listenTrial(t, caller, peerId, {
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
          if (mode === "lost permission" && counts.read === 2) allowed = false;
          return dest.readOutcome(...args);
        },
      });
      const permissions = {
        execute: () => mode !== "execution denied",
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
      coordinator = open();
      const run = () => coordinator.start(cancel.signal);
      assert.deepEqual(origin.starts, []);
      assert.deepEqual(dest.host.starts, []);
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
