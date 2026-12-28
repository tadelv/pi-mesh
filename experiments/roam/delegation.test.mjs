// SPDX-License-Identifier: GPL-3.0-or-later
/* global process, URL */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { makeHost } from "./fence-fixture/host.mjs";
import { makeDestination } from "./fence-fixture/destination.mjs";
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";
import { reconcile } from "./fence-fixture/reconcile.ts";
import { Fence, Placement } from "./fence-fixture/contract.ts";

// Stock Roam test installation + built agent. No default discovery or credentials.
const repo = process.env.M7_ROOT;
if (!repo) throw Error("M7_ROOT must name a built pi-mesh checkout");
const entry = pathToFileURL(join(repo, "packages/agent/dist/index.js"));
const agent = await import(entry);
const { verifiedOutcome } = await import(
  new URL("./roam-delegation.js", entry)
);
const { loadRoamTlsConfig, resolveRoamTlsPeer } = await import(
  new URL("./roam-client.js", entry)
);
const { makeRoamPki, writeRoamConfig, reserveLoopbackPort, loopback } =
  await import(new URL("../test/roam-tls-fixture.ts", entry));

test(
  "ADR 0050 mTLS placement → ADR 0052 authenticated projection → ADR 0048 real follow-up",
  { timeout: 45000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "delegation-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const caller = randomUUID(),
      destinationId = randomUUID();
    const origin = await makeHost(t, async (target) =>
      target.session === origin.session &&
      target.peer === destinationId &&
      target.conversation === origin.conversation
        ? "continuation"
        : "denied",
    );
    const scope = {
      originSessionId: origin.session,
      conversationId: origin.conversation,
    };
    const use = (fn) =>
      origin.root((ctx) => fn(attemptsForOrigin(ctx, async () => scope)));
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
    const destination = await makeDestination(t, {
      peer: caller,
      destinationId,
      ...tuple,
    });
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
      spawnPolicy: agent.parseSpawnPolicy(caller, ""),
      roamDelegation: {
        tls,
        place: destination.place,
        readOutcome: destination.readOutcome,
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
    const receipt = await agent.sendSkill(
      peer,
      "roam.delegate",
      tuple,
      options,
    );
    assert.deepEqual(receipt, {
      ...tuple,
      session_id: destination.host.session,
      submission_id: receipt.submission_id,
    });
    assert.match(receipt.submission_id, /^[1-9][0-9]*$/);
    await use((store) =>
      store.bind({
        peerId: destinationId,
        delegationId: receipt.delegation_id,
        attemptId: receipt.attempt_id,
        sessionId: receipt.session_id,
        submissionId: receipt.submission_id,
      }),
    );
    assert.equal(
      await destination.observed(),
      true,
      "real tool declaration published independently of placement",
    );
    assert.equal(
      (await destination.host.runner()).pids().length,
      1,
      "a decision is actionable even with a living worker",
    );
    const fetchOutcome = (input) =>
      agent.sendSkill(peer, "roam.outcome", input, options);
    await assert.rejects(
      fetchOutcome(receipt),
      /outcome unavailable/,
      "execution approval does not grant observation",
    );
    await assert.rejects(
      fetchOutcome(tuple),
      { code: -32602 },
      "lost placement receipt cannot be recovered by partial tuple",
    );
    destination.allowRead(caller, receipt);
    await assert.rejects(
      fetchOutcome({ ...receipt, submission_id: "999999" }),
      /outcome unavailable/,
      "read authority is scoped to the exact submission",
    );
    const read = async ({ peerId, ...bound }) => {
      assert.equal(peerId, destinationId);
      const report = verifiedOutcome(await fetchOutcome(bound), bound);
      const { kind, request_id } = report.outcome;
      return {
        delegationId: report.delegation_id,
        attemptId: report.attempt_id,
        peerId: destinationId,
        sessionId: report.session_id,
        submissionId: report.submission_id,
        revision: report.revision,
        outcome:
          kind === "input-required"
            ? { kind, requestId: request_id }
            : { kind },
      };
    };
    assert.deepEqual(
      destination.host.starts,
      [destination.host.session],
      "counter sees positive worker start",
    );
    await destination.host.restart();
    await origin.restart();
    const eligibility = async () => {
      const observed = await origin.root(origin.inspect);
      if (observed.main !== scope.conversationId) return "revoked";
      const phase = await origin.root(async (ctx) =>
        (await ctx.get(Fence, {})).phase({}, ctx),
      );
      if (phase === "stopped") return "stopped";
      // In this required-fence fixture an empty slot proves no worker has
      // ever been admitted. A process count cannot establish turn state.
      if (phase !== "empty") return "revoked";
      if (observed.turn === "busy") return "busy";
      if (observed.turn !== undefined && observed.turn !== "idle")
        return "revoked";
      return "ready";
    };
    let calls = 0;
    const dispatch = () =>
      use((store) =>
        reconcile(store, scope, read, eligibility, async (offer) => {
          calls++;
          return origin.root(async (ctx) => {
            const target = {
              session: offer.originSessionId,
              conversation: offer.conversationId,
              peer: destinationId,
              attempt: offer.requestId,
            };
            assert.equal(
              await (await ctx.get(Fence, {})).reserve(target, ctx),
              true,
            );
            const placement = await ctx.get(Placement, {
              session: target.session,
            });
            const request = {
              conversation: target.conversation,
              attempt: target.attempt,
            };
            const ack = await placement.place(request, ctx);
            assert.equal(
              ack.requestId,
              `mesh.fence-fixture:${offer.requestId}`,
            );
            const proof = await placement.audit(
              { conversation: target.conversation },
              ctx,
            );
            assert.equal(proof.text, offer.notice);
            assert.equal(proof.submissionId, ack.submissionId);
            assert.equal(
              proof.outcome,
              "unknown",
              "a follow-up cannot recursively report a decision",
            );
            return { ...ack, requestId: offer.requestId };
          });
        }),
      );
    assert.equal(await dispatch(), "accepted");
    const notices = await use((store) => store.listNotifications());
    assert.equal(notices.rows.length, 1);
    assert.equal(notices.rows[0].state, "accepted");
    assert.equal(notices.rows[0].outcome.kind, "input-required");
    await origin.restart();
    assert.equal(await dispatch(), "not-reserved");
    assert.equal(calls, 1, "no repeat after restart");
    assert.deepEqual(
      origin.starts,
      [origin.session],
      "one actual origin worker",
    );
    destination.revokeRead();
    await assert.rejects(
      dispatch(),
      /outcome unavailable/,
      "withdrawn read cannot expose a retained projection",
    );
    assert.deepEqual(
      (await destination.host.runner()).pids(),
      [],
      "no wake during passive recovery",
    );
    assert.deepEqual(
      destination.host.starts,
      [destination.host.session],
      "no transient worker during restart or passive reads",
    );
  },
);
