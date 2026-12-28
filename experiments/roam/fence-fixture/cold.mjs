// SPDX-License-Identifier: GPL-3.0-or-later
/* global process */
import assert from "node:assert/strict";
import { once } from "node:events";
import { BACKGROUND_CONTEXT as c } from "@earendil-works/pi-roam/v1";
import { makeDestination } from "./destination.mjs";
import { agent, connect, listenTrial, verifiedOutcome } from "./transport.mjs";
const [{ pins, recovery, stop, refusal }] = await once(process, "message");
const cleanups = [],
  t = { after: (f) => cleanups.push(f) };
const { peer: caller, destinationId, ...tuple } = pins;
const dest = await makeDestination(
  recovery ? t : { after: () => {} },
  pins,
  undefined,
  recovery,
);
const { host } = dest;
const query = ({ peer, options }, receipt) =>
  agent.sendSkill(peer, "roam.outcome", receipt, options);
let result;
if (!recovery) {
  const link = await connect(t, caller, destinationId, dest, tuple);
  const { receipt } = link;
  assert.equal(await dest.observed(), true);
  dest.allowRead(caller, receipt);
  const expected = verifiedOutcome(await query(link, receipt), receipt);
  assert.equal(expected.outcome.kind, "input-required");
  assert.deepEqual(host.starts, [host.session]);
  if (stop) assert.equal(await dest.stop(), true);
  const { paths, session, project, machine, folder, provider, conversation } =
    host;
  result = {
    expected,
    recovery: {
      target: {
        paths,
        session,
        project,
        machine,
        folder,
        provider,
        conversation,
      },
      receipt,
    },
  };
  // The parent owns this isolated tree. close() would destroy the evidence.
  for (const close of cleanups.reverse()) await close();
  await host.server.stop(c);
} else {
  assert.equal(dest.place, undefined, "no placement callback on recovery");
  const { receipt } = recovery;
  const link = await listenTrial(t, caller, destinationId, dest);
  const read = () => query(link, receipt);
  await assert.rejects(
    read(),
    { code: -32004 },
    "fresh controller did not inherit read permission",
  );
  assert.throws(
    () => dest.allowRead(destinationId, receipt),
    /approval unavailable/,
  );
  dest.allowRead(caller, receipt);
  await assert.rejects(query(link, { ...receipt, submission_id: "999999" }), {
    code: -32004,
  });
  if (stop || refusal) {
    await assert.rejects(
      read(),
      { code: -32004 },
      refusal ?? "terminal fence survives process exit",
    );
    result = { refused: true };
  } else {
    const first = verifiedOutcome(await read(), receipt);
    const beforeRotation = await dest.readOutcome(caller, receipt, () => {});
    dest.revokeRead();
    dest.allowRead(caller, receipt);
    assert.equal(
      beforeRotation.authorizeRelease(),
      false,
      "replacement cannot release an older read",
    );
    const second = verifiedOutcome(await read(), receipt);
    assert.deepEqual(second, first, "read-only recovery is repeatable");
    dest.revokeRead();
    await assert.rejects(read(), { code: -32004 }, "new grant is revocable");
    result = { first };
  }
  assert.deepEqual((await host.runner()).pids(), []);
  for (const close of cleanups.reverse()) await close();
  assert.deepEqual(
    host.starts,
    [],
    "no worker even transiently during cold observation",
  );
}
process.send({ ...result, pid: process.pid });
process.disconnect();
