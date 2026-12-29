// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal, process */
// Staged beside the operator's standalone bundle, never in the plugin.
import { writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import {
  connectLocal,
  recover,
  originate,
  destinationGate,
} from "./controller.mjs";
import { requireTrial as check, uuid } from "./channel.ts";
const clean = [],
  after = (fn) => clean.push(fn);
const record = (name, value) =>
  writeFile("audit-" + name + ".json", JSON.stringify(value), {
    mode: 0o600,
    flag: "wx",
  });
async function run() {
  const agent = await import("./trial-agent.mjs");
  const signal = AbortSignal.timeout(1800000);
  const { link, phase, id, other, source } = await connectLocal(
    process.argv[2],
    signal,
    after,
  );
  check(!phase || (source && ["park", "read"].includes(phase)));
  const swarmKey = await readFile("swarm");
  check(swarmKey.length === 32);
  const identity = { name: "m8-" + id.slice(0, 8), peerId: id };
  const tls = await agent.loadRoamTlsConfig(
    join(process.cwd(), "binding.json"),
  );
  const registry = new agent.PeerRegistry();
  let gate, audit, dest;
  if (!source) {
    const { makeDestination } = await import("./fence-fixture/destination.mjs");
    const { inference } = await import("./inference-host.mjs");
    const tuple = JSON.parse(await readFile("tuple.json", "utf8"));
    const { attempt_id, delegation_id } = tuple;
    uuid(attempt_id);
    uuid(delegation_id);
    dest = await makeDestination(
      { after },
      { peer: other, destinationId: id, attempt_id, delegation_id },
      undefined,
      undefined,
      {
        inference,
        audited: (e) => {
          audit = e;
        },
      },
    );
    gate = destinationGate(link, dest, other, tuple, record);
  }
  const server = agent.createAgentServer({
    host: "127.0.0.1",
    port: 0,
    identity,
    registry,
    swarmKey,
    controlCredentials: [],
    spawnPolicy: agent.parseSpawnPolicy(source ? "" : other, ""),
    ...(source ? {} : { roamDelegation: { tls, ...gate.adapters } }),
  });
  const { port } = await server.start();
  after(() => server.stop());
  const browse = agent.browsePeers(registry, { intervalMs: 1500 });
  after(() => browse.stop());
  const pub = await agent.publishAgent({
    id,
    name: identity.name,
    port,
    capabilities: [],
    swarmKey,
    version: "1.0.0",
    agentVersion: "1.0.0",
  });
  after(() => pub.stop());
  if (!source) {
    try {
      await record("destination", { session: dest.host.session });
      await gate.supervise(() => audit);
    } finally {
      dest.revokeRead();
      await dest.stop();
    }
    return;
  }
  const peer = () =>
    agent.resolveRoamTlsPeer(
      registry.peers.map((p) => ({
        ...p,
        expiresAt: p.lastSeen + registry.ttlMs,
      })),
      other,
      tls,
    );
  const options = { swarmKey, identity, roamTls: tls, timeoutMs: 8000 };
  async function stage(tuple, session) {
    await record("origin", { session });
    await record("tuple", tuple);
    const end = performance.now() + 220000;
    while (link.live() && performance.now() < end) {
      let remote;
      try {
        remote = JSON.parse(await readFile("destination.json", "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      const target = peer();
      if (target && remote) {
        uuid(remote.session);
        check((await agent.handshake(target, options)) === other);
        return remote.session;
      }
      await delay(500, undefined, { signal: link.signal });
    }
    throw Error("Not staged");
  }
  async function call(skill, input) {
    check(
      phase === "read"
        ? skill === "roam.outcome"
        : phase === "park"
          ? skill === "roam.delegate"
          : true,
    );
    const target = peer();
    check(target && link.live());
    check((await agent.handshake(target, options)) === other && link.live());
    const value = await agent.sendSkill(target, skill, input, options);
    return skill === "roam.delegate"
      ? agent.delegationAcceptance(value, input)
      : agent.verifiedOutcome(value, input);
  }
  if (phase === "read") await recover(link, call, record);
  else await originate(link, stage, call, record, phase === "park");
}
try {
  await run();
} catch {
  await record("unconfirmed", { at: Date.now() });
  process.exitCode = 1;
} finally {
  for (const close of clean.reverse()) await close();
}
