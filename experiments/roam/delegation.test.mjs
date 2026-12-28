// SPDX-License-Identifier: GPL-3.0-or-later
/* global process, URL, AbortController */
import { setTimeout as wait } from "node:timers/promises";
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
import { watchContinuation } from "./fence-fixture/reconcile.ts";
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

async function connect(
  t,
  caller,
  destinationId,
  destination,
  tuple,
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
    spawnPolicy: agent.parseSpawnPolicy(caller, ""),
    roamDelegation: {
      tls,
      ...(controls ? { controls } : {}),
      ...(confirm ? { confirm } : {}),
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
  const receipt = await agent.sendSkill(peer, "roam.delegate", tuple, options);
  assert.deepEqual(receipt, {
    ...tuple,
    session_id: destination.host.session,
    submission_id: receipt.submission_id,
  });
  assert.match(receipt.submission_id, /^[1-9][0-9]*$/);
  return { receipt, peer, options };
}
for (const [kind, passive] of [
  ["input-required", false],
  ["completed", false],
  ["failed", false],
  ["completed", true],
])
  test(
    `ADR 0050 mTLS placement → ADR 0052 ${kind} → ADR 0048 ${passive ? "notification only" : "real follow-up"}`,
    { timeout: 45000 },
    async (t) => {
      const caller = randomUUID(),
        destinationId = randomUUID();
      let offerForWorker;
      const origin = await makeHost(t, async (target) =>
        target.session === origin.session &&
        target.peer === destinationId &&
        target.conversation === origin.conversation &&
        target.attempt === offerForWorker?.requestId
          ? offerForWorker.grant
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
          ...(passive ? { continuation: "notification-only" } : {}),
        }),
      );
      const tuple = {
        delegation_id: attempt.delegationId,
        attempt_id: attempt.attemptId,
      };
      const destination = await makeDestination(
        t,
        {
          peer: caller,
          destinationId,
          ...tuple,
        },
        [
          `\u0001call report_attempt ${JSON.stringify({ kind })}`,
          "Untrusted peer prose must not reach origin",
        ],
      );
      const { receipt, peer, options } = await connect(
        t,
        caller,
        destinationId,
        destination,
        tuple,
      );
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
      const place = async (offer) => {
        calls++;
        const grants = new Map([
          ["A delegated attempt completed.", "completed"],
          ["A delegated attempt failed.", "failed"],
          ["A delegated attempt needs input.", "continuation"],
        ]);
        assert.ok(
          grants.has(offer.notice),
          "only fixed local notices may be placed",
        );
        offerForWorker = {
          requestId: offer.requestId,
          grant: grants.get(offer.notice),
        };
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
          assert.equal(ack.requestId, `mesh.fence-fixture:${offer.requestId}`);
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
      };
      let passes = 0;
      const dispatch = (signal = new AbortController().signal) =>
        watchContinuation(
          (fn) => {
            passes++;
            return use(fn);
          },
          scope,
          read,
          async () => {
            const actual = await eligibility();
            if (actual === "ready" && passes === 1) return "busy"; // Controlled contention before worker admission.
            if (passes === 2 && !passive) {
              assert.equal(calls, 0, "busy pass did not submit");
              assert.deepEqual(
                origin.starts,
                [],
                "busy pass did not start a worker",
              );
            }
            return actual;
          },
          place,
          signal,
        );
      const running = dispatch();
      assert.equal(
        await dispatch(),
        "running",
        "overlapping signal must not start another pass",
      );
      assert.equal(await running, passive ? "not-reserved" : "accepted");
      assert.equal(
        passes,
        passive ? 1 : 2,
        "only verified busy retries without a human poll",
      );
      const notices = await use((store) => store.listNotifications());
      assert.equal(notices.rows.length, 1);
      assert.equal(
        notices.rows[0].state,
        passive ? "notification-only" : "accepted",
      );
      assert.equal(notices.rows[0].outcome.kind, kind);
      await origin.restart();
      assert.equal(await dispatch(), "not-reserved");
      assert.equal(calls, passive ? 0 : 1, "no repeat after restart");
      assert.deepEqual(
        origin.starts,
        passive ? [] : [origin.session],
        "only automatic notices wake an origin worker",
      );
      const beforeDenial = passes;
      destination.revokeRead();
      await assert.rejects(
        dispatch(),
        /outcome unavailable/,
        "withdrawn read cannot expose a retained projection",
      );
      assert.equal(
        passes,
        beforeDenial + 1,
        "read refusal ends watch without retry",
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

for (const [operation, state] of [
  ["abort", "aborted"],
  ["steer", "steered"],
  ["stop", "exit-confirmed"],
])
  test(
    `ADR 0055 mTLS scoped held ${operation}`,
    { timeout: 30000 },
    async (t) => {
      const caller = randomUUID(),
        destinationId = randomUUID(),
        tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
      const dest = await makeDestination(
        t,
        { peer: caller, destinationId, ...tuple },
        ["\u0001call hold_test {}", "Verified post-control answer"],
      );
      const { receipt, peer, options } = await connect(
        t,
        caller,
        destinationId,
        dest,
        tuple,
        dest.controls,
      );
      const { host } = dest;
      const holding = () =>
        host.root(async (ctx) =>
          (await ctx.get(Placement, { session: host.session })).holding(
            {},
            ctx,
          ),
        );
      for (let i = 0; i < 60 && !(await holding()); i++) await wait(25);
      assert.equal(
        await holding(),
        true,
        "real active tool before wire action",
      );
      const original = (await host.runner()).pids();
      assert.equal(original.length, 1);
      const send = (input) =>
        agent.sendSkill(peer, `roam.${operation}`, input, options);
      dest.allowRead(caller, receipt);
      await assert.rejects(
        send(receipt),
        { code: -32603 },
        "read and placement do not grant control",
      );
      if (operation === "stop") dest.allowStop(caller, receipt);
      else dest.allowTurn(caller, receipt, operation);
      await assert.rejects(
        send({ ...receipt, submission_id: "999999" }),
        { code: -32603 },
        "wrong submission refused",
      );
      assert.equal(await holding(), true, "refusals preserve held work");
      assert.deepEqual(
        await send(receipt),
        { ...receipt, state },
        "verified scoped response",
      );
      assert.equal(await dest.observed(), false, "control is not a report");
      assert.deepEqual(
        (await host.runner()).pids(),
        operation === "stop" ? [] : original,
        "only terminal stop ends worker",
      );
      assert.deepEqual(host.starts, [host.session]);
    },
  );

test("ADR 0056 cancellation before reservation leaves a pending notice and no handoff", async () => {
  const scope = { originSessionId: randomUUID(), conversationId: randomUUID() };
  const row = {
    ...scope,
    delegationId: randomUUID(),
    attemptId: randomUUID(),
    peerId: randomUUID(),
    dispatch: "bound",
    binding: { sessionId: randomUUID(), submissionId: "8" },
  };
  const cancel = new AbortController();
  let reads = 0,
    eligibility = 0;
  const store = {
    list: async () => ({ rows: [row] }),
    reviseOutcome: async () => "applied",
    listNotifications: async () => ({
      rows: [{ ...row, requestId: "notice", state: "pending" }],
    }),
    reserveContinuation: async () =>
      assert.fail("cancelled watch reserved a notice"),
  };
  const result = await watchContinuation(
    (fn) => fn(store),
    scope,
    async () => {
      reads++;
      return {
        ...row,
        ...row.binding,
        revision: 1,
        outcome: { kind: "completed" },
      };
    },
    async () => {
      eligibility++;
      cancel.abort();
      return "ready";
    },
    async () => assert.fail("cancelled watch started work"),
    cancel.signal,
  );
  assert.equal(result, "unverified");
  assert.equal(reads, 2);
  assert.equal(
    eligibility,
    1,
    "cancellation happened during a real eligibility check",
  );
});

for (const mode of ["approve", "decline", "lost"])
  test(
    `ADR 0058 mTLS held confirmation: ${mode}`,
    { timeout: 20000 },
    async (t) => {
      const caller = randomUUID(),
        destinationId = randomUUID(),
        tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
      const dest = await makeDestination(
        t,
        { peer: caller, destinationId, ...tuple },
        ["\u0001call confirm_test {}", "After tool"],
      );
      let verified = 0;
      const confirm = async (...args) => {
        const response = await dest.confirm(...args);
        verified++;
        if (mode === "lost") throw Error("response lost after settlement");
        return response;
      };
      const { receipt, peer, options } = await connect(
        t,
        caller,
        destinationId,
        dest,
        tuple,
        undefined,
        confirm,
      );
      let handle;
      for (let i = 0; i < 60 && !handle; i++) {
        handle = await dest.pendingConfirmation();
        if (!handle) await wait(25);
      }
      assert.ok(handle, "a real confirmation must be held before answering");
      const answer = mode !== "decline";
      await dest.allowConfirmation(caller, receipt, handle, answer);
      const send = () =>
        agent.sendSkill(
          peer,
          "roam.confirm",
          { ...receipt, handle, answer },
          options,
        );
      if (mode === "lost")
        await assert.rejects(
          send(),
          { code: -32603 },
          "lost response is unknown",
        );
      else {
        const results = await Promise.allSettled([send(), send()]);
        assert.deepEqual(
          results.filter((r) => r.status === "fulfilled").map((r) => r.value),
          [{ ...receipt, state: "confirmed" }],
          "one verified receipt with no choice or handle",
        );
        assert.deepEqual(
          results
            .filter((r) => r.status === "rejected")
            .map((r) => r.reason.code),
          [-32603],
        );
      }
      assert.equal(
        verified,
        1,
        "one worker confirmation even on lost response",
      );
      assert.equal(dest.confirmationReceipt().actor, caller);
      assert.equal(dest.confirmationReceipt().disposition, "confirmed");
      assert.equal(await dest.observed(), false);
      assert.equal(await dest.pendingConfirmation(), null);
      await dest.host.restart();
      assert.deepEqual(dest.host.starts, [dest.host.session]);
      assert.equal(verified, 1);
    },
  );
