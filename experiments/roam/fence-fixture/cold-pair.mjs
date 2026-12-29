// SPDX-License-Identifier: GPL-3.0-or-later
/* global process, AbortController, URL */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import { MeshOverseer } from "../packaged/own.ts";
import { BACKGROUND_CONTEXT as c } from "@earendil-works/pi-roam/v1";
import { makeHost, reopenHost } from "./host.mjs";
import { makeDestination, verifyPrivateTarget } from "./destination.mjs";
import { agent, connect, listenTrial, verifiedOutcome } from "./transport.mjs";
import { attemptsForOrigin } from "../mesh-plugin/attempts.ts";
import { watchContinuation } from "./reconcile.ts";
import { Fence, Placement } from "./contract.ts";

const [{ caller, destinationId, paths, lose }] = await once(process, "message");
const cleanups = [],
  t = { after: (f) => cleanups.push(f) },
  preserve = { after: () => {} };
function manifest({
  paths,
  session,
  conversation,
  project,
  machine,
  folder,
  provider,
}) {
  return { paths, session, conversation, project, machine, folder, provider };
}
let permit, reopened;
const origin = paths
  ? await reopenHost(
      t,
      paths.origin,
      async (target) => {
        if (
          !permit ||
          target.attempt !== permit ||
          target.peer !== destinationId ||
          target.session !== origin.session ||
          target.conversation !== origin.conversation
        )
          return "denied";
        permit = undefined;
        await verifyPrivateTarget(origin);
        return "continuation";
      },
      (server) => {
        reopened = server;
      },
    )
  : await makeHost(preserve, async () => "denied", undefined, undefined, {
      packagedStore: fileURLToPath(new URL("../packaged", import.meta.url)),
    });
const scope = {
  originSessionId: origin.session,
  conversationId: origin.conversation,
};
const use = (fn, target = origin) =>
  origin.root((ctx) =>
    fn(
      attemptsForOrigin(ctx, async () => {
        await verifyPrivateTarget(target);
        return scope;
      }),
    ),
  );
// Actual packaged owner contract, not a projection of the store in this test.
async function snapshot() {
  const server = reopened ?? origin.server;
  const client = await server.client(await owner(server, c), c);
  const view = await client.root(
    async (ctx) =>
      (await ctx.get(MeshOverseer, { session: origin.session })).snapshot(
        {},
        ctx,
      ),
    c,
  );
  assert.equal(view.main, origin.conversation);
  assert.equal(view.attempts.length, 1);
  return view;
}
let result;
if (!paths) {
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
  const dest = await makeDestination(preserve, {
    peer: caller,
    destinationId,
    ...tuple,
  });
  const link = await connect(t, caller, destinationId, dest, tuple);
  const { receipt } = link;
  await use((store) =>
    store.bind({
      peerId: destinationId,
      delegationId: receipt.delegation_id,
      attemptId: receipt.attempt_id,
      sessionId: receipt.session_id,
      submissionId: receipt.submission_id,
    }),
  );
  assert.equal(await dest.observed(), true);
  dest.allowRead(caller, receipt);
  const expected = verifiedOutcome(
    await agent.sendSkill(link.peer, "roam.outcome", receipt, link.options),
    receipt,
  );
  assert.equal(expected.outcome.kind, "input-required");
  const before = await snapshot();
  assert.equal(before.attempts[0].dispatch, "bound");
  assert.equal(
    before.attempts[0].outcome,
    undefined,
    "panel cannot infer a decision from placement",
  );
  assert.deepEqual(before.notifications, []);
  assert.deepEqual(origin.starts, []);
  assert.deepEqual(dest.host.starts, [dest.host.session]);
  result = {
    paths: { origin: manifest(origin), destination: manifest(dest.host) },
    expected,
  };
  for (const close of cleanups.reverse()) await close();
  await dest.host.server.stop(c);
  await origin.server.stop(c);
} else {
  for (const [field, value] of [
    ["conversation", randomUUID()],
    ["folder", paths.destination.folder],
    ["provider", randomUUID()],
  ]) {
    await assert.rejects(
      use((store) => store.list(), { ...origin, [field]: value }),
      /approval unavailable/,
      `changed origin ${field} cannot acquire the store`,
    );
  }
  const page = await use((store) => store.list());
  assert.equal(page.rows.length, 1);
  assert.equal(page.next, undefined);
  const [row] = page.rows;
  assert.equal(row.peerId, destinationId);
  assert.equal(row.dispatch, "bound");
  const tuple = { delegation_id: row.delegationId, attempt_id: row.attemptId };
  const receipt = {
    ...tuple,
    session_id: row.binding.sessionId,
    submission_id: row.binding.submissionId,
  };
  const dest = await makeDestination(
    t,
    { peer: caller, destinationId, ...tuple },
    undefined,
    { target: paths.destination, receipt },
  );
  const link = await listenTrial(t, caller, destinationId, dest);
  let calls = 0,
    audit;
  const read = async ({ peerId, ...bound }) => {
    assert.equal(peerId, destinationId);
    assert.deepEqual(bound, receipt);
    const report = verifiedOutcome(
      await agent.sendSkill(link.peer, "roam.outcome", bound, link.options),
      bound,
    );
    assert.equal(report.outcome.kind, "input-required");
    return {
      peerId,
      delegationId: report.delegation_id,
      attemptId: report.attempt_id,
      sessionId: report.session_id,
      submissionId: report.submission_id,
      revision: report.revision,
      outcome: { kind: "input-required", requestId: report.outcome.request_id },
    };
  };
  const eligible = async () =>
    origin.root(async (ctx) => {
      const phase = await (await ctx.get(Fence, {})).phase({}, ctx);
      if (phase !== "empty") return "revoked";
      const { turn } = await origin.inspect(ctx);
      return turn === undefined || turn === "idle" ? "ready" : "revoked";
    });
  const place = async (offer) => {
    calls++;
    if (
      offer.notice !== "A delegated attempt needs input." ||
      offer.originSessionId !== origin.session ||
      offer.conversationId !== origin.conversation
    )
      throw Error("Invalid continuation");
    await verifyPrivateTarget(origin);
    return origin.root(async (ctx) => {
      const target = {
        peer: destinationId,
        session: origin.session,
        conversation: origin.conversation,
        attempt: offer.requestId,
      };
      if (!(await (await ctx.get(Fence, {})).reserve(target, ctx)))
        throw Error("Origin already claimed");
      permit = offer.requestId;
      const placement = await ctx.get(Placement, { session: origin.session });
      const ack = await placement.place(
        { conversation: origin.conversation, attempt: offer.requestId },
        ctx,
      );
      const proof = await placement.audit(
        { conversation: origin.conversation },
        ctx,
      );
      audit = { proof, ack };
      return lose ? undefined : { ...ack, requestId: offer.requestId };
    });
  };
  const run = () =>
    watchContinuation(
      use,
      scope,
      read,
      eligible,
      place,
      new AbortController().signal,
    );
  await assert.rejects(
    run(),
    { code: -32004 },
    "cold read requires fresh permission",
  );
  assert.equal(calls, 0);
  const offline = await snapshot();
  assert.deepEqual(
    origin.starts,
    [],
    "owner evidence read cannot start a cold origin",
  );
  dest.allowRead(caller, receipt);
  const disposition = await run();
  const notices = await use((store) => store.listNotifications());
  assert.equal(notices.rows.length, 1);
  const view = await snapshot();
  const [notice] = notices.rows;
  if (calls === 0) {
    assert.deepEqual(
      offline.attempts,
      view.attempts,
      "recorded binding survives loss of live grant",
    );
    assert.deepEqual(
      offline.notifications,
      view.notifications,
      "panel history does not require a live read grant",
    );
  } else
    assert.deepEqual(
      offline.notifications,
      [],
      "no premature result during refusal",
    );
  const recordedAt = view.attempts[0].recordedAt;
  assert.ok(
    Number.isSafeInteger(recordedAt),
    "owner sees the local outcome recording time",
  );
  assert.deepEqual(
    view.attempts,
    [
      {
        recordedAt,
        delegation: tuple.delegation_id,
        attempt: tuple.attempt_id,
        peer: destinationId,
        assignment: "Report the isolated test decision.",
        continuation: "automatic",
        dispatch: "bound",
        session: receipt.session_id,
        submission: receipt.submission_id,
        decision: notice.outcome.requestId,
        delivery: notice.state,
        outcome: "input-required",
        revision: 1,
      },
    ],
    "native owner panel reflects the exact authenticated placement and reported outcome",
  );
  assert.deepEqual(
    view.notifications,
    [
      {
        delegation: tuple.delegation_id,
        attempt: tuple.attempt_id,
        decision: notice.outcome.requestId,
        delivery: notice.state,
        outcome: "input-required",
        revision: 1,
      },
    ],
    "native panel agrees with the durable dispatcher, including unknown delivery",
  );
  for (const close of cleanups.reverse()) await close();
  result = {
    calls,
    disposition,
    audit,
    notice: notices.rows[0],
    originStarts: origin.starts,
    destinationStarts: dest.host.starts,
  };
}
process.send({ ...result, pid: process.pid });
process.disconnect();
