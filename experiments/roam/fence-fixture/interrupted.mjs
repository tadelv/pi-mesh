// SPDX-License-Identifier: GPL-3.0-or-later
/* global process */
import { once } from "node:events";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { makeDestination } from "./destination.mjs";
import { Placement } from "./contract.ts";
const [{ seed }] = await once(process, "message");
assert.equal(seed, true);
const peer = randomUUID(),
  tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
const dest = await makeDestination(
  { after: () => {} },
  { peer, destinationId: randomUUID(), ...tuple },
  ["\u0001call hold_test {}", "Scripted recovery only"],
);
const { host } = dest;
const receipt = await dest.place(peer, tuple, () => {});
const { session, conversation, paths } = host;
for (let i = 0; i < 60; i++) {
  const status = await host.root(host.inspect);
  if (
    status.turn === "busy" &&
    status.main === conversation &&
    (await host.root(async (ctx) =>
      (await ctx.get(Placement, { session })).active(
        {
          attempt: tuple.attempt_id,
          submission: receipt.submission_id,
          conversation,
        },
        ctx,
      ),
    ))
  ) {
    const [worker] = (await host.runner()).pids();
    process.send({ session, conversation, paths, worker, receipt }, () =>
      process.exit(73),
    );
    break;
  }
  await wait(25);
}
