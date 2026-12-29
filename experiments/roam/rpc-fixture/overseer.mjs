// SPDX-License-Identifier: GPL-3.0-or-later
import { resolve } from "node:path";
import assert from "node:assert/strict";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import { BACKGROUND_CONTEXT as c } from "@earendil-works/pi-roam/v1";
import { MeshOverseer } from "../packaged/own.ts";
export const packagedStore = resolve("packaged");
// Exercise the actual owner read facet without mounting interactive Coding.
export async function inspect(origin, flow, delivery) {
  const before = [...origin.starts];
  const client = await origin.server.client(await owner(origin.server, c), c);
  const snapshot = await client.root(
    async (ctx) =>
      (await ctx.get(MeshOverseer, { session: origin.session })).snapshot(
        {},
        ctx,
      ),
    c,
  );
  assert.deepEqual(
    origin.starts,
    before,
    "reading RPC evidence must not start a worker",
  );
  assert.equal(snapshot.main, origin.conversation);
  assert.equal(snapshot.attempts.length, 1);
  const [row] = snapshot.attempts;
  assert.equal(row.attempt, flow.attemptId);
  assert.equal(row.job, flow.job().job_id);
  assert.equal(row.session, flow.job().session_id);
  assert.ok(row.submission);
  assert.equal(row.dispatch, "bound");
  assert.equal(row.delivery, delivery);
  assert.equal(snapshot.notifications.length, delivery ? 1 : 0);
  if (delivery) {
    assert.equal(row.outcome, "completed");
    const [notice] = snapshot.notifications;
    assert.equal(notice.attempt, row.attempt);
    assert.equal(notice.delivery, delivery);
    assert.equal(notice.revision, 1);
  } else assert.equal(row.outcome, undefined);
  return row.submission;
}
