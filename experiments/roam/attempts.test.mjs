// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { URL } from "node:url";
import {
  BACKGROUND_CONTEXT as context,
  uuidv7,
} from "@earendil-works/pi-roam/v1";
import { testServer } from "@earendil-works/pi-roam/v1/testing";
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";

async function start(t) {
  const dir = await mkdtemp(join(tmpdir(), "m71-plugin-"));
  const fixture = {};
  t.after(async () => {
    try {
      await fixture.server?.close(context);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  // Minimal fixture wiring; stock Roam loads/builds it as a plugin, not as a core facet.
  await Promise.all([
    ...["attempts.ts", "plugin.ts"].map((name) =>
      copyFile(
        new URL(`./mesh-plugin/${name}`, import.meta.url),
        join(dir, name),
      ),
    ),
    writeFile(
      join(dir, "plugin.json"),
      JSON.stringify({
        name: "mesh.federation",
        version: "0.1.0",
        title: "Disposable M7 attempt store probe",
        description:
          "Exercises the server-only attempt and continuation store.",
      }),
    ),
    writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "mesh-attempt-store-fixture",
        version: "0.1.0",
        type: "module",
        peerDependencies: { "@earendil-works/pi-roam": "1.12.0" },
      }),
    ),
    writeFile(
      join(dir, "server.ts"),
      `
      import { defineFacet } from "@earendil-works/pi-roam/v1";
      import { serveAttemptStore } from "./attempts.ts";
      export default defineFacet(serveAttemptStore);
    `,
    ),
  ]);
  fixture.server = await testServer({ plugins: [dir] }, context);
  assert.deepEqual(
    fixture.server.errors,
    [],
    "stock plugin starts without errors",
  );
  fixture.at = (origin, fn) =>
    fixture.server.host.root(
      (ctx) => fn(attemptsForOrigin(ctx, async () => origin)),
      context,
    );
  return fixture;
}

const scope = (originSessionId = uuidv7(), conversationId = "1") => ({
  originSessionId,
  conversationId,
});
const intent = (overrides = {}) => ({
  requestId: uuidv7(),
  peerId: "fixture-peer-a",
  assignment: "  Verify the disposable task exactly.\n",
  ...overrides,
});
const ref = ({ delegationId, attemptId }) => ({ delegationId, attemptId });
const receipt = (attempt, overrides = {}) => ({
  ...ref(attempt),
  peerId: attempt.peerId,
  sessionId: uuidv7(),
  submissionId: uuidv7(),
  ...overrides,
});

test(
  "durable partition: reopen keeps exact rows, continuation choice and authorization",
  { timeout: 45_000 },
  async (t) => {
    const fixture = await start(t);
    const origin = scope();
    const sameSession = scope(origin.originSessionId, "2");
    const sameConversation = scope();
    const input = intent({ continuation: "notification-only" });
    const first = await fixture.at(origin, (api) => api.create(input));
    assert.equal(first.created, true);
    assert.equal(
      first.attempt.assignment,
      input.assignment,
      "assignment is not trimmed or reconstructed",
    );
    assert.equal(
      first.attempt.continuation,
      "notification-only",
      "explicit opt-out is pinned",
    );

    const sibling = await fixture.at(sameSession, (api) =>
      api.create(intent({ requestId: input.requestId })),
    );
    const other = await fixture.at(sameConversation, (api) =>
      api.create(intent({ requestId: input.requestId })),
    );
    assert.ok(
      sibling.created && other.created,
      "one request ID is independent in both other partitions",
    );
    assert.equal(
      sibling.attempt.continuation,
      "automatic",
      "only new work defaults to automatic",
    );
    const unconfirmed = await fixture.at(origin, (api) => api.create(intent()));
    assert.equal(
      await fixture.at(origin, (api) =>
        api.markDispatchUncertain(ref(unconfirmed.attempt)),
      ),
      "marked",
    );
    const accepted = receipt(first.attempt, { jobId: uuidv7() });
    const completed = {
      ...accepted,
      revision: 3,
      outcome: { kind: "completed" },
    };
    assert.equal(
      await fixture.at(origin, (api) => api.bind(accepted)),
      "bound",
    );
    assert.equal(
      await fixture.at(origin, (api) => api.reviseOutcome(completed)),
      "applied",
    );

    const dir = fixture.server.dataDir;
    const previous = fixture.server;
    fixture.server = await previous.restart(context);
    assert.notEqual(
      fixture.server.host,
      previous.host,
      "reopen creates a new Roam host",
    );
    assert.equal(
      fixture.server.dataDir,
      dir,
      "reopen uses the original isolated data directory",
    );
    assert.deepEqual(
      fixture.server.errors,
      [],
      "plugin reloads without errors",
    );
    const db = new DatabaseSync(join(dir, "server", "store.sqlite"), {
      readOnly: true,
    });
    try {
      const versions = db
        .prepare("SELECT definition FROM chord_tables WHERE name LIKE ?")
        .all("%:mesh.federation.attempts")
        .map(({ definition }) => JSON.parse(definition).version);
      assert.deepEqual(
        versions,
        [1],
        "one version-1 plugin table exists in the owning server SQLite catalog",
      );
    } finally {
      db.close();
    }
    await fixture.at(origin, async (api) => {
      const { rows } = await api.list();
      assert.equal(
        rows.length,
        2,
        "list filters on origin session AND conversation",
      );
      const exact = await api.get(ref(first.attempt));
      assert.deepEqual(
        exact,
        {
          ...first.attempt,
          dispatch: "bound",
          binding: {
            sessionId: accepted.sessionId,
            submissionId: accepted.submissionId,
            jobId: accepted.jobId,
          },
          outcome: { revision: 3, outcome: { kind: "completed" } },
        },
        "exact assignment, opt-out, verified binding and explicit outcome survive reopen",
      );
      const replay = await api.create(input);
      assert.deepEqual(
        replay,
        { created: false, attempt: exact },
        "reopen does not recreate an existing intent",
      );
      assert.equal(
        await api.reviseOutcome(completed),
        "duplicate",
        "outcome deduplication survives reopen",
      );
      assert.equal(
        (await api.get(ref(unconfirmed.attempt))).dispatch,
        "uncertain",
        "uncertainty survives reopen",
      );
      assert.equal(
        await api.get(ref(sibling.attempt)),
        null,
        "known reference from another conversation is not visible",
      );
      assert.equal(
        await api.get(ref(other.attempt)),
        null,
        "known reference from another session is not visible",
      );
    });
    for (const [partition, own] of [
      [sameSession, sibling],
      [sameConversation, other],
    ]) {
      const page = await fixture.at(partition, (api) => api.list());
      assert.deepEqual(
        page.rows,
        [own.attempt],
        "each other partition retains its own nonempty list",
      );
    }
    await fixture.server.host.root(async (ctx) => {
      let authorized = true;
      const api = attemptsForOrigin(ctx, async () =>
        authorized ? origin : null,
      );
      assert.ok(
        await api.get(ref(first.attempt)),
        "positive control: currently authorized origin sees the attempt",
      );
      authorized = false;
      await assert.rejects(
        api.get(ref(first.attempt)),
        /Current attempt origin access is required/,
        "revoked origin cannot read a known reference via a retained facade",
      );
      await assert.rejects(
        api.list(),
        /Current attempt origin access is required/,
        "revoked origin cannot list via a retained facade",
      );
    }, context);
    assert.deepEqual(
      await fixture.server.workers(context),
      {},
      "store operations did not start workers",
    );
  },
);

test(
  "transactional identity: concurrent duplicates, bind collision, and explicit new attempt",
  { timeout: 45_000 },
  async (t) => {
    const fixture = await start(t);
    const origin = scope();
    const otherOrigin = scope(origin.originSessionId, "2");
    const create = (input) => fixture.at(origin, (api) => api.create(input));
    const bind = (value) => fixture.at(origin, (api) => api.bind(value));
    const input = intent();
    const duplicates = await Promise.all(
      Array.from({ length: 12 }, () => create(input)),
    );
    const attempt = duplicates[0].attempt;
    assert.equal(
      duplicates.filter((result) => result.created).length,
      1,
      "concurrent duplicates create exactly one row",
    );
    assert.ok(
      duplicates.every(
        (result) => result.attempt.attemptId === attempt.attemptId,
      ),
      "concurrent duplicates return one exact attempt",
    );
    assert.notEqual(
      attempt.delegationId,
      attempt.attemptId,
      "delegation and attempt have distinct store-issued IDs",
    );
    await assert.rejects(
      create({ ...input, assignment: "Changed task" }),
      /conflicts with its recorded intent/,
      "a duplicate request cannot retarget the assignment",
    );
    await assert.rejects(
      create({ ...input, continuation: "notification-only" }),
      /conflicts with its recorded intent/,
      "a duplicate request cannot change effective continuation",
    );
    const { attempt: other } = await fixture.at(otherOrigin, (api) =>
      api.create(intent()),
    );
    const accepted = receipt(attempt, { jobId: uuidv7() });
    await fixture.at(origin, async (api) => {
      assert.equal(await api.markDispatchUncertain(ref(attempt)), "marked");
      assert.equal(await api.markDispatchUncertain(ref(attempt)), "duplicate");
      assert.deepEqual(
        await api.create(input),
        { created: false, attempt: await api.get(ref(attempt)) },
        "duplicate create cannot reset or replay an uncertain dispatch",
      );
      await assert.rejects(
        api.bind({ ...accepted, peerId: "fixture-peer-b" }),
        /pinned peer mismatch/,
        "a receipt from another peer cannot reconcile uncertainty",
      );
    });
    // Same verified destination submission races across two origin partitions.
    const contender = { ...accepted, ...ref(other), jobId: uuidv7() };
    const results = await Promise.allSettled([
      bind(accepted),
      fixture.at(otherOrigin, (api) => api.bind(contender)),
    ]);
    const won = results.findIndex((result) => result.status === "fulfilled");
    assert.deepEqual(
      results
        .filter((result) => result.status === "fulfilled")
        .map(({ value }) => value),
      ["bound"],
      "binding collision permits exactly one winner across origins even with a different job claim",
    );
    assert.match(
      results[1 - won].reason.message,
      /Destination submission is already bound/,
      "the losing receipt is refused as a submission collision",
    );
    const winnerOrigin = won === 0 ? origin : otherOrigin;
    const winner = won === 0 ? accepted : contender;
    const loserOrigin = won === 0 ? otherOrigin : origin;
    const loser = won === 0 ? contender : accepted;
    const bindAgain = (value) =>
      fixture.at(winnerOrigin, (api) => api.bind(value));
    assert.deepEqual(
      await Promise.all([bindAgain(winner), bindAgain(winner)]),
      ["duplicate", "duplicate"],
      "concurrent equal bind receipts do not rebind",
    );
    await assert.rejects(
      bindAgain({ ...winner, submissionId: uuidv7() }),
      /already has a different binding/,
      "a second submission cannot overwrite an accepted attempt",
    );
    assert.equal(
      await fixture.at(winnerOrigin, (api) =>
        api.markDispatchUncertain(ref(winner)),
      ),
      "bound",
      "a late uncertain marker cannot downgrade a bound attempt",
    );
    await fixture.at(loserOrigin, async (api) => {
      assert.equal(
        (await api.get(ref(loser))).binding,
        undefined,
        "losing attempt remains unbound",
      );
      assert.equal(
        await api.bind({ ...loser, submissionId: uuidv7() }),
        "bound",
        "two distinct submissions may bind to the same session, including after uncertainty",
      );
    });

    const retry = { requestId: uuidv7(), retryOf: ref(attempt) };
    await assert.rejects(
      create(retry),
      /requires explicit authorization/,
      "ordinary origin access does not authorize another attempt",
    );
    await assert.rejects(
      fixture.at(origin, (api) => api.create(retry, async () => false)),
      /requires explicit authorization/,
      "a denied authorization cannot create another attempt",
    );
    await assert.rejects(
      fixture.at(otherOrigin, (api) => api.create(retry, async () => true)),
      /not found in authorized origin/,
      "explicit new attempt cannot adopt a prior attempt from a different conversation",
    );
    const retryApproved = () =>
      fixture.at(origin, (api) =>
        api.create(retry, async (scope, previous) => {
          assert.deepEqual(scope, origin);
          assert.deepEqual(previous, ref(attempt));
          return true;
        }),
      );
    const next = await retryApproved();
    assert.equal(next.created, true);
    assert.notEqual(next.attempt.attemptId, attempt.attemptId);
    assert.deepEqual(
      next.attempt,
      {
        ...attempt,
        attemptId: next.attempt.attemptId,
        retryOfAttemptId: attempt.attemptId,
      },
      "explicit new attempt retains pinned intent but does not inherit acceptance or outcome",
    );
    assert.deepEqual(
      await retryApproved(),
      { created: false, attempt: next.attempt },
      "the explicit new attempt also deduplicates",
    );
  },
);

test(
  "outcome revisions: only explicit, newer projections of the exact bound attempt",
  { timeout: 45_000 },
  async (t) => {
    const fixture = await start(t);
    const origin = scope();
    await fixture.at(origin, async (api) => {
      const { attempt } = await api.create(intent());
      const accepted = receipt(attempt, { jobId: uuidv7() });
      const needsInput = {
        ...accepted,
        revision: 4,
        outcome: { kind: "input-required", requestId: "decision-fixture" },
      };
      await assert.rejects(
        api.reviseOutcome(needsInput),
        /requires the exact bound destination/,
        "an explicit outcome before binding is not evidence",
      );
      assert.equal(await api.bind(accepted), "bound");
      for (const mismatch of [
        { peerId: "wrong-peer" },
        { sessionId: uuidv7() },
        { jobId: uuidv7() },
        { submissionId: uuidv7() },
      ]) {
        await assert.rejects(
          api.reviseOutcome({ ...needsInput, ...mismatch }),
          /requires the exact bound destination/,
          `outcome refuses mismatched ${Object.keys(mismatch)[0]}`,
        );
      }
      const { jobId, ...missingJob } = needsInput;
      assert.ok(jobId, "the positive control names a job");
      await assert.rejects(
        api.reviseOutcome(missingJob),
        /requires the exact bound destination/,
        "a missing job does not match a receipt that named one",
      );
      await assert.rejects(
        api.reviseOutcome({ ...needsInput, outcome: { kind: "settled" } }),
        { code: "invalid" },
        "settlement is not an explicit outcome",
      );
      await assert.rejects(
        api.reviseOutcome({ ...needsInput, transcript: "fixture chat" }),
        { code: "invalid" },
        "arbitrary chat must not enter the outcome projection",
      );
      assert.equal(
        (await api.get(ref(attempt))).outcome,
        undefined,
        "refused claims leave no outcome",
      );
      const versions = await Promise.all([
        api.reviseOutcome(needsInput),
        api.reviseOutcome(needsInput),
      ]);
      assert.deepEqual(
        versions.sort(),
        ["applied", "duplicate"],
        "concurrent identical projections write one revision",
      );
      await assert.rejects(
        api.reviseOutcome({
          ...needsInput,
          outcome: { kind: "input-required", requestId: "another" },
        }),
        /revision conflicts/,
        "a changed decision reference at the same revision is not a duplicate",
      );
      const complete = {
        ...accepted,
        revision: 6,
        outcome: { kind: "completed" },
      };
      assert.equal(
        await api.reviseOutcome(complete),
        "applied",
        "a newer explicit completion replaces a request for input",
      );
      assert.equal(
        await api.reviseOutcome({ ...needsInput, revision: 5 }),
        "stale",
        "stale revision must not replace a newer outcome",
      );
      assert.deepEqual(
        (await api.get(ref(attempt))).outcome,
        { revision: 6, outcome: { kind: "completed" } },
        "stale projection leaves the committed outcome unchanged",
      );
      const { attempt: next } = await api.create(
        {
          requestId: uuidv7(),
          retryOf: ref(attempt),
        },
        async () => true,
      );
      const nextReceipt = receipt(next);
      assert.equal(await api.bind(nextReceipt), "bound");
      assert.equal(
        await api.reviseOutcome({
          ...nextReceipt,
          revision: 1,
          outcome: { kind: "failed" },
        }),
        "applied",
        "a bound destination without a job accepts its explicit projection at its own revision",
      );
      assert.equal(
        await api.reviseOutcome({ ...complete, revision: 7 }),
        "applied",
      );
      assert.deepEqual(
        (await api.get(ref(next))).outcome,
        { revision: 1, outcome: { kind: "failed" } },
        "a newer revision for the previous attempt cannot update its successor",
      );
    });
  },
);

const decision = (requestId) => ({ kind: "input-required", requestId });
const terminal = { kind: "completed" };
const observe = (binding, outcome = terminal, revision = 1) => ({
  ...binding,
  revision,
  outcome,
});
async function bound(api, options) {
  const { attempt } = await api.create(intent(options));
  const binding = receipt(attempt, { jobId: uuidv7() });
  await api.bind(binding);
  return binding;
}
async function notification(api, projection) {
  assert.equal(await api.reviseOutcome(projection), "applied");
  const { rows } = await api.listNotifications();
  const row = rows.find((item) => item.attemptId === projection.attemptId);
  assert.ok(
    row,
    "an explicit actionable projection creates a visible notification",
  );
  return row.requestId;
}
async function restart(fixture) {
  const previous = fixture.server;
  fixture.server = await previous.restart(context);
  assert.notEqual(fixture.server.host, previous.host);
  assert.equal(fixture.server.dataDir, previous.dataDir);
  assert.deepEqual(
    fixture.server.errors,
    [],
    "stock store reopens without errors",
  );
}

test(
  "outbox atomicity: SQLite insertion failure rolls back projection and suppression",
  { timeout: 45_000 },
  async (t) => {
    const fixture = await start(t);
    const origin = scope();
    const binding = await fixture.at(origin, (api) => bound(api));
    const prior = observe(binding, decision("first-decision"));
    await fixture.at(origin, (api) => notification(api, prior));
    const current = observe(binding, terminal, 2);
    const db = new DatabaseSync(
      join(fixture.server.dataDir, "server", "store.sqlite"),
    );
    try {
      const { name, definition } = db
        .prepare("SELECT name, definition FROM chord_tables WHERE name LIKE ?")
        .get("%:mesh.federation.continuation-outbox");
      assert.equal(
        JSON.parse(definition).version,
        1,
        "outbox is a separate v1 Chord table",
      );
      db.exec(`CREATE TRIGGER outbox_probe BEFORE INSERT ON "${name.replaceAll('"', '""')}"
      BEGIN SELECT RAISE(ABORT, 'outbox fixture blocked insertion'); END`);
      await fixture.at(origin, async (api) => {
        await assert.rejects(
          api.reviseOutcome(current),
          /outbox fixture blocked insertion/,
          "an actionable update must attempt the outbox insert",
        );
      });
      db.exec("DROP TRIGGER outbox_probe");
    } finally {
      db.close();
    }
    await restart(fixture);
    await fixture.at(origin, async (api) => {
      assert.deepEqual(
        (await api.get(ref(binding))).outcome,
        { revision: 1, outcome: prior.outcome },
        "failed notification insert must roll back the attempt revision",
      );
      assert.deepEqual(
        (await api.listNotifications()).rows.map((row) => row.state),
        ["pending"],
        "failed notification insert must roll back suppression of the previous decision",
      );
      assert.equal(await api.reviseOutcome(current), "applied");
      assert.deepEqual(
        (await api.listNotifications()).rows.map((row) => row.state).sort(),
        ["pending", "suppressed"],
        "replaying a verified projection after rollback commits both changes",
      );
    });
  },
);

test(
  "outbox transitions: count decisions and a stable terminal, not revisions",
  { timeout: 45_000 },
  async (t) => {
    const fixture = await start(t);
    const origin = scope();
    await fixture.at(origin, async (api) => {
      const binding = await bound(api);
      const a = observe(binding, decision("decision-a"), 4);
      const b = observe(binding, decision("decision-b"), 7);
      assert.deepEqual(
        (await api.listNotifications()).rows,
        [],
        "a receipt alone is not actionable",
      );
      await assert.rejects(
        api.reviseOutcome({ ...a, outcome: { kind: "settled" } }),
        { code: "invalid" },
      );
      assert.deepEqual(
        (await api.listNotifications()).rows,
        [],
        "settlement does not create an action",
      );
      const concurrent = await Promise.all([
        api.reviseOutcome(a),
        api.reviseOutcome(a),
      ]);
      assert.deepEqual(concurrent.sort(), ["applied", "duplicate"]);
      const initial = (await api.listNotifications()).rows;
      assert.equal(
        initial.length,
        1,
        "concurrent duplicate decision creates one notification",
      );
      assert.equal(await api.reviseOutcome({ ...a, revision: 6 }), "applied");
      assert.deepEqual(
        (await api.listNotifications()).rows,
        initial,
        "a higher revision of the same decision is not a new notification",
      );
      const reserve = (row, projection) =>
        api.reserveContinuation(row.requestId, projection, "ready");
      assert.equal(
        await reserve(initial[0], a),
        null,
        "reservation requires the latest verified revision",
      );
      assert.equal(
        await reserve(initial[0], { ...a, revision: 6, jobId: uuidv7() }),
        null,
        "reservation requires the exact bound destination",
      );
      assert.equal(await api.reviseOutcome(b), "applied");
      assert.equal(await api.reviseOutcome({ ...a, revision: 5 }), "stale");
      await assert.rejects(
        api.reviseOutcome({ ...a, revision: 8 }),
        /reopens a recorded decision/,
        "a reopened decision must conflict even at a newer revision",
      );
      const done = observe(binding, terminal, 9);
      assert.equal(await api.reviseOutcome(done), "applied");
      assert.equal(
        await api.reviseOutcome({ ...done, revision: 10 }),
        "applied",
      );
      await assert.rejects(
        api.reviseOutcome(observe(binding, { kind: "failed" }, 11)),
        /conflicts with the recorded terminal outcome/,
        "changed terminal outcome must be rejected",
      );
      await assert.rejects(
        api.reviseOutcome({ ...b, revision: 11 }),
        /conflicts with the recorded terminal outcome/,
      );
      assert.deepEqual(
        (await api.get(ref(binding))).outcome,
        { revision: 10, outcome: terminal },
        "a terminal conflict leaves accepted history unchanged",
      );
      const items = (await api.listNotifications()).rows;
      assert.deepEqual(
        items.map((row) => row.revision).sort((a, b) => a - b),
        [4, 7, 9],
        "two decisions and one terminal transition keep their first revisions",
      );
      assert.equal(
        items.filter((row) => row.state === "suppressed").length,
        2,
        "new actionable evidence suppresses earlier unsent decisions",
      );
      assert.equal(
        await reserve(initial[0], { ...done, revision: 10 }),
        null,
        "a current projection cannot reserve a previously actionable decision",
      );
      assert.ok(
        await reserve(
          items.find((row) => row.outcome.kind === "completed"),
          { ...done, revision: 10 },
        ),
        "positive control: latest verified terminal can be reserved",
      );
    });
  },
);

test(
  "outbox reservation: exclusive across restart, reconcile only exact acceptance",
  { timeout: 45_000 },
  async (t) => {
    const fixture = await start(t);
    const origin = scope();
    const booking = await fixture.at(origin, async (api) => {
      const projection = observe(await bound(api));
      const requestId = await notification(api, projection);
      const reserve = () =>
        api.reserveContinuation(requestId, projection, "ready");
      const wins = (
        await Promise.all(Array.from({ length: 12 }, reserve))
      ).filter(Boolean);
      assert.equal(
        wins.length,
        1,
        "concurrent dispatchers get exactly one reservation",
      );
      const reservation = wins[0];
      assert.deepEqual(
        Object.keys((await api.listNotifications()).rows[0]).sort(),
        [
          "attemptId",
          "delegationId",
          "outcome",
          "requestId",
          "revision",
          "state",
        ],
        "passive view shows no reservation token or private attempt data",
      );
      assert.equal(
        await api.recheckContinuation(
          { ...reservation, reservationId: uuidv7() },
          projection,
          "ready",
        ),
        null,
        "recheck refuses a changed reservation token",
      );
      assert.equal(
        await api.recheckContinuation(
          { ...reservation, attemptId: uuidv7() },
          projection,
          "ready",
        ),
        null,
        "recheck refuses a changed attempt reference",
      );
      assert.equal(
        await api.recheckContinuation(
          reservation,
          { ...projection, revision: 2 },
          "ready",
        ),
        null,
        "recheck refuses a projection not yet reconciled",
      );
      assert.equal(
        await api.recheckContinuation(reservation, projection, "busy"),
        null,
        "busy recheck does not provide a notice",
      );
      assert.equal(
        await reserve(),
        null,
        "busy after reservation does not reopen dispatch",
      );
      // Leave this one unchecked to exercise the owner-lifetime fence after restart.
      const outgoing = observe(await bound(api));
      const outgoingId = await notification(api, outgoing);
      const claim = await api.reserveContinuation(
        outgoingId,
        outgoing,
        "ready",
      );
      assert.ok(claim);
      assert.deepEqual(
        await api.recheckContinuation(claim, outgoing, "ready"),
        {
          ...origin,
          requestId: outgoingId,
          notice: "A delegated attempt completed.",
        },
      );
      const proof = {
        ...origin,
        ...ref(outgoing),
        requestId: outgoingId,
        submissionId: uuidv7(),
      };
      return { reservation, projection, proof };
    });
    const { reservation, projection, proof } = booking;
    await restart(fixture);
    const uncertain = await fixture.at(origin, async (api) => {
      assert.equal(
        (await api.listNotifications()).rows[0].state,
        "reserved",
        "reservation survives a new stock host",
      );
      assert.equal(
        await api.reserveContinuation(
          reservation.requestId,
          projection,
          "ready",
        ),
        null,
        "a restarted dispatcher must not reserve an already reserved notification",
      );
      assert.equal(
        await api.recheckContinuation(reservation, projection, "ready"),
        null,
        "a pre-restart reservation cannot issue a notice on a new host",
      );
      assert.equal(
        await api.recordContinuationAccepted({ ...proof, attemptId: uuidv7() }),
        false,
        "acceptance must name the exact attempt",
      );
      assert.equal(
        await api.recordContinuationAccepted({ ...proof, conversationId: "2" }),
        false,
        "acceptance must name the exact origin conversation",
      );
      assert.equal(
        (await api.listNotifications()).rows.find(
          (item) => item.requestId === proof.requestId,
        ).state,
        "reserved",
        "wrong proof cannot settle the reservation",
      );
      assert.equal(
        await api.recordContinuationAccepted({
          ...proof,
          ...ref(projection),
          requestId: reservation.requestId,
        }),
        false,
        "an unchecked reservation cannot claim acceptance",
      );
      assert.equal(
        await api.recordContinuationAccepted(proof),
        true,
        "exact proof reconciles a checked reservation after restart",
      );
      assert.equal(
        await api.recordContinuationAccepted(proof),
        true,
        "an identical receipt is idempotent",
      );
      await assert.rejects(
        api.recordContinuationAccepted({ ...proof, submissionId: uuidv7() }),
        /conflicts with the recorded submission/,
      );

      const pending = observe(
        await bound(api),
        decision("fixture-untrusted-decision-id"),
      );
      const requestId = await notification(api, pending);
      const pendingProof = {
        ...origin,
        ...ref(pending),
        requestId,
        submissionId: uuidv7(),
      };
      assert.equal(
        await api.recordContinuationAccepted(pendingProof),
        false,
        "a pending record cannot claim acceptance",
      );
      const claimed = await api.reserveContinuation(
        requestId,
        pending,
        "ready",
      );
      assert.ok(claimed);
      const recheck = () => api.recheckContinuation(claimed, pending, "ready");
      assert.deepEqual(
        (await Promise.all([recheck(), recheck()])).filter(Boolean),
        [{ ...origin, requestId, notice: "A delegated attempt needs input." }],
        "one pre-submit recheck returns fixed text and the exact local address",
      );
      assert.equal(
        await api.recordContinuationUnknown({
          ...claimed,
          reservationId: uuidv7(),
        }),
        false,
      );
      assert.equal(await api.recordContinuationUnknown(claimed), true);
      return { claimed, pending, pendingProof };
    });
    await restart(fixture);
    await fixture.at(origin, async (api) => {
      const states = (await api.listNotifications()).rows
        .map((row) => row.state)
        .sort();
      assert.deepEqual(
        states,
        ["accepted", "reserved", "unknown"],
        "acceptance and uncertainty survive reopen",
      );
      assert.equal(
        await api.reserveContinuation(
          uncertain.claimed.requestId,
          uncertain.pending,
          "ready",
        ),
        null,
        "an unknown delivery is never resent after reopening",
      );
      assert.equal(
        await api.recordContinuationAccepted(uncertain.pendingProof),
        true,
        "exact acceptance is the only reconciliation from unknown",
      );
      assert.equal(
        await api.recordContinuationUnknown(uncertain.claimed),
        false,
        "late uncertainty cannot overwrite accepted delivery",
      );
      assert.equal(
        await api.reserveContinuation(
          uncertain.claimed.requestId,
          uncertain.pending,
          "ready",
        ),
        null,
        "an accepted delivery is never resent",
      );
    });
  },
);

test(
  "outbox suppression: busy, opt-out, stop, revoke and predecessor fencing",
  { timeout: 45_000 },
  async (t) => {
    const fixture = await start(t);
    const origin = scope();
    const busy = await fixture.at(origin, async (api) => {
      const projection = observe(await bound(api));
      const requestId = await notification(api, projection);
      assert.equal(
        await api.reserveContinuation(requestId, projection, "busy"),
        null,
        "busy defers without reserving or submitting",
      );
      assert.equal(
        (await api.listNotifications()).rows[0].state,
        "pending",
        "busy keeps durable pending work",
      );
      return { projection, requestId };
    });
    await restart(fixture);
    await fixture.at(origin, async (api) => {
      const state = async (id) =>
        (await api.listNotifications()).rows.find(
          (item) => item.requestId === id,
        ).state;
      const { projection, requestId } = busy;
      assert.equal(
        await state(requestId),
        "pending",
        "busy item is retained outside the worker inbox after reopening",
      );
      const held = await api.reserveContinuation(
        requestId,
        projection,
        "ready",
      );
      assert.ok(held, "idle origin can reserve the formerly busy item");
      assert.equal(
        await api.recheckContinuation(held, projection, "stopped"),
        null,
        "stop observed after reservation blocks handoff",
      );
      assert.equal(
        await state(requestId),
        "suppressed",
        "stop suppression is durable rather than a new pending item",
      );
      assert.equal(
        await api.recheckContinuation(held, projection, "ready"),
        null,
        "a stopped reservation does not reopen",
      );

      const revoked = observe(await bound(api));
      const revokedId = await notification(api, revoked);
      assert.equal(
        await api.reserveContinuation(revokedId, revoked, "revoked"),
        null,
        "revoked delivery policy blocks reservation",
      );
      assert.equal(
        await state(revokedId),
        "suppressed",
        "revocation suppresses the notification",
      );
      assert.equal(
        await api.reserveContinuation(revokedId, revoked, "ready"),
        null,
        "a revoked notification does not reopen",
      );

      const optedOut = observe(
        await bound(api, { continuation: "notification-only" }),
      );
      const optedOutId = await notification(api, optedOut);
      assert.equal(
        await state(optedOutId),
        "notification-only",
        "opt-out is visible in the passive view",
      );
      assert.equal(
        await api.reserveContinuation(optedOutId, optedOut, "ready"),
        null,
        "opt-out never reserves even when ready",
      );

      const previous = await bound(api);
      const waiting = observe(previous, decision("old-decision"));
      const waitingId = await notification(api, waiting);
      const old = await api.reserveContinuation(waitingId, waiting, "ready");
      assert.ok(
        old,
        "positive control: predecessor was reserved while current",
      );
      const retry = () =>
        api.create(
          { requestId: uuidv7(), retryOf: ref(previous) },
          async () => true,
        );
      const results = await Promise.allSettled([retry(), retry()]);
      const winners = results.filter(({ status }) => status === "fulfilled");
      assert.equal(
        winners.length,
        1,
        "a superseded attempt cannot branch into another retry",
      );
      assert.match(
        results.find(({ status }) => status === "rejected").reason.message,
        /Cannot retry a superseded/,
      );
      assert.equal(
        await state(waitingId),
        "suppressed",
        "retry suppresses the predecessor reservation in the same transaction",
      );
      assert.equal(
        await api.recheckContinuation(old, waiting, "ready"),
        null,
        "superseded reservation cannot hand off",
      );
      const late = observe(previous, terminal, 9);
      assert.equal(
        await api.reviseOutcome(late),
        "applied",
        "explicit late history still reconciles for a predecessor",
      );
      const oldDone = (await api.listNotifications()).rows.find(
        (item) =>
          item.attemptId === previous.attemptId &&
          item.outcome.kind === "completed",
      );
      assert.equal(
        oldDone.state,
        "suppressed",
        "a later actionable projection cannot revive a superseded attempt",
      );
      assert.equal(
        await api.reserveContinuation(oldDone.requestId, late, "ready"),
        null,
      );
      const { attempt } = winners[0].value;
      const binding = receipt(attempt, { sessionId: previous.sessionId });
      await api.bind(binding);
      const latest = observe(binding);
      const latestId = await notification(api, latest);
      assert.ok(
        await api.reserveContinuation(latestId, latest, "ready"),
        "current attempt stays eligible in the same destination session",
      );
    });
    assert.deepEqual(
      await fixture.server.workers(context),
      {},
      "store never opens a worker",
    );
  },
);

test(
  "outbox scope: returns both-key scoped pages and reauthorizes retained facades",
  { timeout: 45_000 },
  async (t) => {
    const fixture = await start(t);
    const origin = scope();
    const partitions = [scope(origin.originSessionId, "2"), scope()];
    const others = await Promise.all(
      partitions.map((partition) =>
        fixture.at(partition, async (api) => {
          const projection = observe(await bound(api));
          const requestId = await notification(api, projection);
          return { requestId, projection };
        }),
      ),
    );
    await fixture.server.host.root(async (ctx) => {
      let visible = true;
      const api = attemptsForOrigin(ctx, async () => (visible ? origin : null));
      const projection = observe(await bound(api), decision("own-1"));
      const requestId = await notification(api, projection);
      for (let revision = 2; revision <= 51; revision++) {
        await api.reviseOutcome({
          ...projection,
          revision,
          outcome: decision(`own-${revision}`),
        });
      }
      const first = await api.listNotifications();
      assert.equal(first.rows.length, 50);
      assert.ok(first.next);
      const last = await api.listNotifications(first.next);
      const ids = [...first.rows, ...last.rows].map((row) => row.requestId);
      assert.equal(last.next, undefined);
      assert.ok(
        others.every((other) => !ids.includes(other.requestId)),
        "notifications filter on origin session AND conversation",
      );
      assert.equal(
        new Set(ids).size,
        51,
        "both-key scoped pagination returns each own notification once",
      );
      assert.ok(ids.includes(requestId));
      assert.equal(
        await api.reserveContinuation(
          others[0].requestId,
          others[0].projection,
          "ready",
        ),
        null,
        "known notification and destination in another conversation cannot be reserved",
      );
      const latest = {
        ...projection,
        revision: 51,
        outcome: decision("own-51"),
      };
      const latestId = [...first.rows, ...last.rows].find(
        (item) => item.revision === 51,
      ).requestId;
      const reservation = await api.reserveContinuation(
        latestId,
        latest,
        "ready",
      );
      assert.ok(
        reservation,
        "positive control: same facade can reserve while authorized",
      );
      visible = false;
      await assert.rejects(
        api.listNotifications(),
        /Current attempt origin access is required/,
      );
      await assert.rejects(
        api.recheckContinuation(reservation, latest, "ready"),
        /Current attempt origin access is required/,
        "recheck denies access revoked after reservation",
      );
    }, context);
    for (const [index, partition] of partitions.entries()) {
      const page = await fixture.at(partition, (api) =>
        api.listNotifications(),
      );
      assert.deepEqual(
        page.rows.map((row) => row.requestId),
        [others[index].requestId],
        "other scope has a nonempty independent list",
      );
    }
  },
);

test(
  "ADR 0075 private review history survives restart, never becomes a transition and yields to outcomes",
  { timeout: 30000 },
  async (t) => {
    const fixture = await start(t),
      origin = scope();
    const review = (binding) => ({ ...binding, state: "needs-review" });
    const history = async (api) =>
      (await api.evidence()).rows
        .filter((row) => row.review)
        .map((row) => row.attempt.attemptId);
    const binding = await fixture.at(origin, async (api) => {
      const { attempt } = await api.create(intent());
      const first = receipt(attempt);
      await assert.rejects(
        api.recordReview(review(first)),
        /exact bound destination/,
      );
      await api.bind(first);
      for (const field of [
        "sessionId",
        "peerId",
        "submissionId",
        "attemptId",
        "delegationId",
      ])
        await assert.rejects(
          api.recordReview(review({ ...first, [field]: uuidv7() })),
          /exact bound destination/,
          `review refuses mismatched ${field}`,
        );
      const job = await bound(api);
      const { jobId, ...withoutJob } = job;
      assert.ok(jobId);
      await assert.rejects(
        api.recordReview(review(withoutJob)),
        /exact bound destination/,
      );
      assert.deepEqual(
        await history(api),
        [],
        "no history from unbound or mismatched evidence",
      );
      for (const invalid of [
        { ...first, state: "completed" },
        { ...review(first), text: "private" },
      ])
        await assert.rejects(
          api.recordReview(invalid),
          { code: "invalid" },
          "review history rejects other states and raw data",
        );
      assert.equal(await api.recordReview(review(first)), "recorded");
      assert.equal(await api.recordReview(review(first)), "duplicate");
      const retry = await api.create(
        { requestId: uuidv7(), retryOf: ref(first) },
        async () => true,
      );
      await api.bind(receipt(retry.attempt, { sessionId: first.sessionId }));
      assert.deepEqual(
        await history(api),
        [first.attemptId],
        "same-peer same-session retry cannot inherit review",
      );
      assert.equal((await api.listNotifications()).rows.length, 0);
      return first;
    });
    await restart(fixture);
    for (const other of [scope(origin.originSessionId, "other"), scope()])
      await fixture.at(other, async (api) => {
        assert.deepEqual(await history(api), []);
        await assert.rejects(
          api.recordReview(review(binding)),
          /exact bound destination/,
        );
      });
    await fixture.at(origin, async (api) => {
      assert.deepEqual(await history(api), [binding.attemptId]);
      assert.equal(await api.currentNotification(ref(binding)), null);
      await notification(api, observe(binding));
      assert.equal(await api.recordReview(review(binding)), "outcome");
      assert.deepEqual(
        await history(api),
        [],
        "an outcome supersedes the older review even after a later observation",
      );
      const raced = receipt((await api.create(intent())).attempt);
      await api.bind(raced);
      await Promise.all([
        api.recordReview(review(raced)),
        api.reviseOutcome(observe(raced)),
      ]);
      assert.deepEqual(await history(api), [], "a racing report always wins");
      assert.equal(
        (await api.listNotifications()).rows.length,
        2,
        "only actual outcomes entered the outbox",
      );
    });
  },
);

test(
  "ADR 0080 only newly recorded evidence stamps the exact attempt, even across clock rollback",
  { timeout: 30000 },
  async (t) => {
    const fixture = await start(t),
      origin = scope();
    const time = async (api) => (await api.evidence()).rows[0].recordedAt;
    const future = Date.UTC(2100, 0, 1);
    const binding = await fixture.at(origin, async (api) => {
      const { attempt } = await api.create(intent());
      const first = receipt(attempt);
      await api.bind(first);
      assert.equal(
        await time(api),
        undefined,
        "no observation time from binding alone",
      );
      const before = Date.now();
      await api.recordReview({ ...first, state: "needs-review" });
      const recorded = await time(api);
      assert.ok(
        recorded >= before && recorded <= Date.now(),
        "review time sampled during the local write",
      );
      return first;
    });
    // Model old databases and clock rollback by changing only the disposable
    // metadata table. Reopen before exercising the real server API each time.
    async function seed(sql) {
      const db = new DatabaseSync(
        join(fixture.server.dataDir, "server", "store.sqlite"),
      );
      try {
        const { name } = db
          .prepare("SELECT name FROM chord_tables WHERE name LIKE ?")
          .get("%:mesh.federation.evidence-times");
        assert.equal(
          db
            .prepare(sql.replace("TABLE", `"${name.replaceAll('"', '""')}"`))
            .run().changes,
          1,
          "seed exactly one existing local timestamp",
        );
      } finally {
        db.close();
      }
      await restart(fixture);
    }
    const one = observe(binding, decision("same"));
    await seed(`UPDATE TABLE SET recordedAt=${future}`);
    await fixture.at(origin, async (api) => {
      assert.equal(
        await api.recordReview({ ...binding, state: "needs-review" }),
        "duplicate",
      );
      assert.equal(
        await time(api),
        future,
        "duplicate review cannot refresh its own time",
      );
      const before = Date.now();
      await notification(api, one);
      const stamp = await time(api);
      assert.ok(
        stamp >= before && stamp <= Date.now() && stamp < future,
        "outcome replaces review time despite clock rollback",
      );
    });
    await seed("DELETE FROM TABLE");
    const two = { ...one, revision: 2 };
    await fixture.at(origin, async (api) => {
      assert.equal(await api.reviseOutcome(one), "duplicate");
      assert.equal(
        await time(api),
        undefined,
        "duplicate cannot backfill a legacy outcome",
      );
      const before = Date.now();
      assert.equal(await api.reviseOutcome(two), "applied");
      const stamp = await time(api);
      assert.ok(
        stamp >= before && stamp <= Date.now(),
        "a newer same-decision revision records its own time",
      );
      assert.equal((await api.listNotifications()).rows.length, 1);
    });
    await seed(`UPDATE TABLE SET recordedAt=${future}`);
    await fixture.at(origin, async (api) => {
      assert.equal(await api.reviseOutcome(one), "stale");
      assert.equal(await api.reviseOutcome(two), "duplicate");
      assert.equal(
        await time(api),
        future,
        "stale and duplicate outcomes leave the recording time alone",
      );
    });
    await seed("UPDATE TABLE SET revision=1");
    await fixture.at(origin, async (api) =>
      assert.equal(
        await time(api),
        undefined,
        "a stamp for another revision must never be shown",
      ),
    );
  },
);
