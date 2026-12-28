// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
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
        title: "Disposable M7.1 probe",
        description: "Exercises the server-only attempt store.",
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
      const { jobId: _jobId, ...missingJob } = needsInput;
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
