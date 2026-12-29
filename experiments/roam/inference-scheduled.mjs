// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortController */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { inference } from "./inference-host.mjs";
import { makeHost } from "./fence-fixture/host.mjs";
import { makeDestination } from "./fence-fixture/destination.mjs";
import { listenTrial } from "./fence-fixture/transport.mjs";
import { stagedIntent, assignment } from "./fence-fixture/intent.mjs";
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";

export async function scheduledTrial(t, mode) {
  const caller = randomUUID(),
    peerId = randomUUID();
  let coordinator;
  const origin = await makeHost(t, (target) => coordinator.authority(target), [
    "One response",
  ]);
  const use = (fn) =>
    origin.root((ctx) =>
      fn(
        attemptsForOrigin(ctx, async () => ({
          originSessionId: origin.session,
          conversationId: origin.conversation,
        })),
      ),
    );
  const passive = mode === "scheduled-passive",
    late = mode === "scheduled-late",
    revoked = mode === "scheduled-revoked";
  const { attempt } = await use((store) =>
    store.create({
      requestId: randomUUID(),
      assignment,
      peerId,
      ...(passive ? { continuation: "notification-only" } : {}),
    }),
  );
  const ref = {
    delegationId: attempt.delegationId,
    attemptId: attempt.attemptId,
  };
  const release = Promise.withResolvers();
  let settled = false,
    live = true;
  const dest = await makeDestination(
    t,
    {
      peer: caller,
      destinationId: peerId,
      delegation_id: ref.delegationId,
      attempt_id: ref.attemptId,
    },
    undefined,
    undefined,
    {
      inference,
      beforePublish: async () => {
        if (revoked) live = false;
        if (late) await release.promise;
        settled = true;
      },
    },
  );
  let sent = 0,
    waits = 0,
    reads = 0,
    placed,
    first;
  const link = await listenTrial(t, caller, peerId, {
    place: async (...args) => {
      sent++;
      const receipt = await dest.place(...args);
      dest.allowRead(caller, receipt);
      placed = performance.now();
      return receipt;
    },
    awaitOutcome: (...args) => {
      waits++;
      return dest.observeReport(...args);
    },
    readOutcome: (...args) => {
      reads++;
      first ??= performance.now();
      return dest.readOutcome(...args);
    },
  });
  const open = () =>
    stagedIntent(origin, attempt, caller, link, {
      scheduled: true,
      execute: () => true,
      observe: () => live,
      continue: () => true,
    });
  coordinator = open();
  let status;
  try {
    status = await coordinator.start(new AbortController().signal);
  } finally {
    release.resolve();
  }
  assert.equal(
    status,
    revoked
      ? "closed"
      : late
        ? "unverified"
        : passive
          ? "not-reserved"
          : "accepted",
    "one scheduled sample, never a fallback",
  );
  assert.equal(
    await dest.observed(),
    true,
    "actual completion declaration eventually published",
  );
  assert.equal(settled, true);
  assert.equal(waits, 0, "scheduled sampling never uses the wait");
  if (!revoked) assert.ok(first - placed >= 18000, "no early read");
  const delivered = !revoked && !late && !passive;
  assert.equal(
    reads,
    revoked ? 0 : delivered ? 3 : 1,
    "only one reconciliation, including a missed report",
  );
  assert.deepEqual(origin.starts, delivered ? [origin.session] : []);
  const notice = await use((store) => store.currentNotification(ref));
  assert.equal(
    notice?.state,
    delivered ? "accepted" : passive ? "notification-only" : undefined,
  );
  const row = await use((store) => store.get(ref));
  assert.equal(row.dispatch, "bound");
  assert.equal(
    row.outcome?.outcome.kind,
    revoked || late ? undefined : "input-required",
  );
  const before = reads;
  live = true;
  assert.equal(await open().start(new AbortController().signal), "spent");
  assert.equal(sent, 1);
  assert.equal(
    reads,
    before,
    "no replay after late settlement or grant restoration",
  );
}
