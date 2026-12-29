// SPDX-License-Identifier: GPL-3.0-or-later
/* global process, URL */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
// Stock Roam test installation + built agent. No default discovery or credentials.
const repo = process.env.M7_ROOT;
if (!repo) throw Error("M7_ROOT must name a built pi-mesh checkout");
const entry = pathToFileURL(join(repo, "packages/agent/dist/index.js"));
export const agent = await import(entry);
export const {
  controlReceipt,
  delegationAcceptance,
  verifiedOutcome,
  verifiedReview,
} = await import(new URL("./roam-delegation.js", entry));
const { loadRoamTlsConfig, resolveRoamTlsPeer } = await import(
  new URL("./roam-client.js", entry)
);
const { makeRoamPki, writeRoamConfig, reserveLoopbackPort, loopback } =
  await import(new URL("../test/roam-tls-fixture.ts", entry));

export async function connect(
  t,
  caller,
  destinationId,
  destination,
  tuple,
  controls,
  confirm,
) {
  const { peer, options, close } = await listenTrial(
    t,
    caller,
    destinationId,
    destination,
    controls,
    confirm,
  );
  const receipt = await agent.sendSkill(peer, "roam.delegate", tuple, options);
  assert.deepEqual(receipt, {
    ...tuple,
    session_id: destination.host.session,
    submission_id: receipt.submission_id,
  });
  assert.match(receipt.submission_id, /^[1-9][0-9]*$/);
  return { receipt, peer, options, close };
}
export async function listenTrial(
  t,
  caller,
  destinationId,
  destination,
  controls,
  confirm,
) {
  const dir = await mkdtemp(join(tmpdir(), "delegation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const pki = await makeRoamPki(dir);
  const held = await reserveLoopbackPort();
  const listen = { host: loopback, port: held.port };
  const tls = await loadRoamTlsConfig(
    await writeRoamConfig(dir, "agent", {
      listen,
      peers: [
        { ...listen, id: caller, fingerprint256: pki.client.fingerprint256 },
      ],
    }),
  );
  const roamTls = await loadRoamTlsConfig(
    await writeRoamConfig(dir, "client", {
      peers: [
        {
          ...listen,
          id: destinationId,
          fingerprint256: pki.agent.fingerprint256,
        },
      ],
    }),
  );
  const swarmKey = randomBytes(32);
  const server = agent.createAgentServer({
    host: loopback,
    port: 0,
    identity: { name: "Destination", peerId: destinationId },
    swarmKey,
    spawnPolicy: agent.parseSpawnPolicy(destination.place ? caller : "", ""),
    roamDelegation: {
      tls,
      ...(controls ? { controls } : {}),
      ...(confirm ? { confirm, readPending: destination.readPending } : {}),
      place:
        destination.place ??
        (async () => assert.fail("read-only controller cannot place")),
      readOutcome: destination.readOutcome,
      ...(destination.reviewAdapter
        ? { readReview: destination.reviewAdapter }
        : {}),
      ...(destination.awaitOutcome
        ? { awaitOutcome: destination.awaitOutcome }
        : {}),
    },
  });
  await held.close();
  await server.start();
  t.after(() => server.stop());
  const options = {
    swarmKey,
    identity: { name: "Origin", peerId: caller },
    roamTls,
    timeoutMs: 8000,
  };
  const peer = resolveRoamTlsPeer(
    [
      {
        id: destinationId,
        serviceType: "mesh",
        expiresAt: Date.now() + 30000,
      },
    ],
    destinationId,
    roamTls,
  );
  assert.equal(await agent.handshake(peer, options), destinationId);
  return { peer, options, close: () => server.stop() };
}

// ADR 0072. Never substitute the observation for a fresh reconciliation.
// A refusal, bad echo or lost response ends the single request, not a retry.
export async function observeOnce(link, binding, signal, reconcile) {
  const { peer, options } = link;
  if (
    signal.aborted ||
    peer.id !== binding.peerId ||
    binding.jobId !== undefined
  )
    return "closed";
  const target = {
    delegation_id: binding.delegationId,
    attempt_id: binding.attemptId,
    session_id: binding.sessionId,
    submission_id: binding.submissionId,
  };
  const response = await agent.sendSkill(
    peer,
    "roam.awaitOutcome",
    { ...target },
    options,
  );
  verifiedOutcome(response, target);
  if (signal.aborted) return "closed";
  return reconcile();
}
