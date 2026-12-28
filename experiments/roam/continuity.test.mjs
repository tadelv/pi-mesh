// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import {
  AssistantEntry,
  BACKGROUND_CONTEXT,
  CompactionEntry,
  idOf,
  sessionOf,
  ThingsList,
  until,
  withAbortSignal,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import {
  AgentConversation,
  AgentKind,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
  ids,
  owner,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";

const packaged = new URL("./packaged/", import.meta.url);
const context = (ms = 8_000) =>
  withAbortSignal(AbortSignal.timeout(ms), BACKGROUND_CONTEXT);
const textOf = (entry) =>
  (entry.model ?? [])
    .flatMap(({ content }) =>
      typeof content === "string"
        ? [content]
        : content
            .filter((part) => part.type === "text")
            .map(({ text }) => text),
    )
    .join("");

async function observed(clause, probe) {
  for (let i = 0; i < 80; i++) {
    const result = await probe();
    if (result) return result;
    await delay(50);
  }
  assert.fail(clause);
}

test(
  "M7.1: same-main outstanding binding survives model switch, manual compaction and restart",
  { timeout: 90_000 },
  proveContinuity,
);

async function proveContinuity(t) {
  const version = JSON.parse(
    await readFile("node_modules/@earendil-works/pi-roam/package.json", "utf8"),
  ).version;
  assert.equal(version, "1.12.0", "stock Roam version under test");
  const { MeshOverseer } = await import(new URL("own.ts", packaged));
  const { attemptsForOrigin } = await import(new URL("attempts.ts", packaged));
  let server = await testServer(
    {
      plugins: [TEST_MODEL_PROVIDER, fileURLToPath(packaged)],
      idleMs: 120_000,
    },
    context(30_000),
  );
  t.after(() => server.close(context(20_000)));
  assert.deepEqual(server.errors, [], "stock loads the packaged Mesh plugin");
  const admin = await owner(server, context());
  const by = { kind: "person", person: admin.person };
  const make = async (kind, fields) =>
    server.host.root(async (ctx) => {
      const things = await ctx.get(Things, {});
      return (
        await makeWorkspace(
          things,
          kind,
          {
            workspace: await things.pi({}, ctx),
            by,
            ...fields,
          },
          ctx,
        )
      ).workspace;
    }, context());
  const project = await make(Project, {
    name: "Disposable continuity project",
    input: { folder: ids.folder(server.home) },
  });
  // Only short user inputs; the scripted assistant builds history through ordinary turns.
  const script = Array.from(
    { length: 10 },
    (_, n) =>
      `Scripted reply ${n + 1}: ` +
      "A separate test turn adds ordinary text to the context. ".repeat(75),
  );
  const provider = await testModelProvider(
    server,
    { by: admin, workspace: project, script },
    context(),
  );
  const choice = (model) => ({
    provider,
    model: ids.model(model),
    thinking: "off",
  });
  const newSession = async () =>
    sessionOf(
      await make(SessionWorkspace, {
        workspace: project,
        name: "Disposable test conversation",
        input: { shared: false, model: choice("faux-1") },
      }),
    );
  const session = await newSession();
  const unrelated = await newSession();
  let client = await server.client(admin, context());
  const snapshot = (target = session) =>
    client.root(
      async (ctx) =>
        (await ctx.get(MeshOverseer, { session: target })).snapshot({}, ctx),
      context(),
    );
  const initial = await snapshot();
  const conversation = initial.main;
  assert.ok(conversation, "owner resolves an original main");
  assert.deepEqual(
    initial.attempts,
    [],
    "fresh main has no binding before fixture setup",
  );

  const peerId = randomUUID();
  const assignment = `Private assignment ${randomUUID()}`;
  // Seed the plugin via its supported trusted-server API; no dispatch, fake remote service or transcript writes.
  const binding = {
    sessionId: randomUUID(),
    jobId: randomUUID(),
    submissionId: "17",
  };
  const { delegationId, attemptId } = await server.host.root(async (ctx) => {
    const store = attemptsForOrigin(ctx, async () => ({
      originSessionId: session,
      conversationId: conversation,
    }));
    const { created, attempt } = await store.create({
      requestId: randomUUID(),
      peerId,
      assignment,
      continuation: "notification-only",
    });
    assert.equal(
      created,
      true,
      "fixture creates exactly one delegation attempt",
    );
    assert.equal(
      await store.bind({
        ...binding,
        peerId,
        delegationId: attempt.delegationId,
        attemptId: attempt.attemptId,
      }),
      "bound",
      "fixture commits a supported acceptance binding",
    );
    return attempt;
  }, context());
  const expected = {
    delegation: delegationId,
    attempt: attemptId,
    peer: peerId,
    assignment,
    dispatch: "bound",
    session: binding.sessionId,
    job: binding.jobId,
    submission: binding.submissionId,
  };
  async function checkBinding(stage) {
    const report = await snapshot();
    assert.equal(report.main, conversation, `${stage}: exact originating main`);
    assert.equal(
      report.attempts.length,
      1,
      `${stage}: one original outstanding attempt`,
    );
    const [{ continuation, ...row }] = report.attempts;
    assert.deepEqual(
      row,
      expected,
      `${stage}: exact outstanding acceptance binding`,
    );
    assert.equal(
      continuation,
      "notification-only",
      `${stage}: notification-only choice`,
    );
    assert.deepEqual(
      report.notifications,
      [],
      `${stage}: no outcome or notification invented`,
    );
  }
  await checkBinding("baseline");
  const other = await snapshot(unrelated);
  assert.notEqual(
    unrelated,
    session,
    "isolation control is a second real session",
  );
  assert.equal(other.main, conversation, "main keys are local to each session");
  assert.deepEqual(
    other.attempts,
    [],
    "unrelated main cannot inherit the binding",
  );
  assert.deepEqual(
    await server.workers(context()),
    {},
    "owner snapshots do not start a worker",
  );

  const agent = (use) =>
    client.root(async (ctx) => {
      const things = await ctx.get(ThingsList, {
        workspace: session,
        kind: AgentKind.name,
        from: "",
      });
      const [row] = (
        await until(things.list, ({ rows }) => rows.length > 0, ctx)
      ).rows;
      return use(
        await ctx.get(AgentKind.contract, {
          workspace: session,
          thing: idOf(AgentKind, row),
        }),
        ctx,
      );
    }, context());
  const feed = (use) =>
    client.root(
      async (ctx) =>
        use(await ctx.get(AgentConversation, { session, conversation }), ctx),
      context(15_000),
    );
  const entries = () =>
    feed(async (ref, ctx) => {
      const page = await withTicks(ref, "read").entries(
        { order: "ascending", limit: 50 },
        ctx,
      );
      assert.equal(
        page.more,
        false,
        "full fixture transcript fits in one page",
      );
      return page.items;
    });
  async function turn(input, model) {
    await feed((ref, ctx) =>
      withTicks(ref, "send").submit(
        {
          parts: [input],
          requestId: randomUUID(),
          whenBusy: "followUp",
        },
        ctx,
      ),
    );
    const answer = await observed(
      `new provider answer to ${input} in original main`,
      async () => {
        const log = await entries();
        const at = log.findIndex(
          (entry) =>
            inputAuthor(entry)?.kind === "person" &&
            saidParts(entry.model[0].content, entry).some(
              (part) => part.type === "text" && part.text === input,
            ),
        );
        if (at >= 0)
          return log.slice(at + 1).find((entry) => AssistantEntry.is(entry));
      },
    );
    assert.equal(
      answer.model[0].stopReason,
      "stop",
      `${input}: provider completed normally`,
    );
    assert.equal(
      answer.model[0].provider,
      "faux",
      `${input}: answer came from stock scripted provider`,
    );
    assert.equal(
      answer.model[0].model,
      model,
      `${input}: committed assistant model identity`,
    );
    assert.match(
      textOf(answer),
      /^Scripted reply \d+:/,
      `${input}: scripted assistant text`,
    );
    return answer;
  }

  await agent((ref, ctx) =>
    withTicks(ref, "configure").setCompaction(
      {
        conversation,
        compaction: { enabled: false, keepRecentTokens: 200 },
      },
      ctx,
    ),
  );
  const first = await turn("History 1", "faux-1");
  for (let n = 2; n <= 5; n++) await turn(`History ${n}`, "faux-1");
  await agent((ref, ctx) =>
    withTicks(ref, "configure").setModel(
      {
        conversation,
        model: choice("faux-thinking"),
      },
      ctx,
    ),
  );
  const switched = await turn("After model switch", "faux-thinking");
  await checkBinding("after model switch");
  await agent((ref, ctx) =>
    until(
      ref.conversations,
      ({ rows }) =>
        rows.some(
          (row) =>
            row.conversation === conversation &&
            row.run.kind === "idle" &&
            row.model?.model === "faux-thinking",
        ),
      ctx,
    ),
  );

  const before = await entries();
  assert.equal(
    before.filter(AssistantEntry.is).length,
    6,
    "six real answered turns precede compaction",
  );
  assert.equal(
    before.some(CompactionEntry.is),
    false,
    "no prior compaction can satisfy the test",
  );
  await feed((ref, ctx) => withTicks(ref, "configure").compact({}, ctx));
  const after = await entries();
  const cuts = after.filter(CompactionEntry.is);
  assert.equal(
    cuts.length,
    1,
    "manual compaction committed exactly one new summary",
  );
  const [cut] = cuts;
  assert.equal(cut.data.reason, "manual", "summary records manual compaction");
  assert.ok(
    cut.id > before.at(-1).id,
    "summary was appended after the six answered turns",
  );
  assert.ok(
    cut.head > first.id && before.some(({ id }) => id === cut.head),
    "compaction advances the active-context boundary past a real old answer to a retained entry",
  );
  assert.match(
    textOf(cut),
    /Scripted reply \d+:/,
    "compaction stores the scripted provider's summary",
  );
  assert.deepEqual(
    after.filter(({ id }) => id <= before.at(-1).id),
    before,
    "compaction keeps the original durable transcript intact",
  );
  await checkBinding("after compaction");
  // The stock provider indexes the script by the number of assistant messages it receives.
  const retained = before.filter(
    (entry) => AssistantEntry.is(entry) && entry.id >= cut.head,
  ).length;
  const next = await turn("After compaction", "faux-thinking");
  assert.ok(
    textOf(next).startsWith(`Scripted reply ${retained + 1}:`),
    "post-compaction provider context excludes the cut assistant messages",
  );
  t.diagnostic(
    `model ${first.model[0].model} → ${switched.model[0].model}; manual summary entry ${cut.id} kept from ${cut.head} (old answer ${first.id}); provider saw ${retained} of 6 prior assistant messages`,
  );

  assert.deepEqual(server.errors, [], "no background errors before restart");
  server = await server.restart(context(35_000));
  client = await server.client(admin, context());
  await checkBinding("after restart before worker demand");
  assert.deepEqual(
    await server.workers(context()),
    {},
    "restart snapshot reads the binding with no worker",
  );
  assert.deepEqual(
    (await snapshot(unrelated)).attempts,
    [],
    "unrelated main stays isolated after restart",
  );
  await turn("After restart", "faux-thinking");
  const restored = await entries();
  assert.deepEqual(
    restored.filter(CompactionEntry.is),
    [cut],
    "the exact compaction entry survives restart",
  );
  await checkBinding("after restarted model turn");
  // Audit the entire untruncated log independently of the notification list.
  // The compaction marker is not a user turn or a delegated input.
  const expectedInputs = [
    "History 1",
    "History 2",
    "History 3",
    "History 4",
    "History 5",
    "After model switch",
    "After compaction",
    "After restart",
  ];
  const turns = restored.flatMap((entry) => {
    const author = inputAuthor(entry);
    if (author)
      return [
        {
          kind: author.kind,
          text: saidParts(entry.model[0].content, entry).map((part) =>
            part.type === "text" ? part.text : null,
          ),
        },
      ];
    return AssistantEntry.is(entry)
      ? [{ kind: "assistant", model: entry.model[0].model }]
      : [];
  });
  assert.deepEqual(
    turns,
    expectedInputs.flatMap((input, index) => [
      { kind: "person", text: [input] },
      { kind: "assistant", model: index < 5 ? "faux-1" : "faux-thinking" },
    ]),
    "exactly eight owner inputs and their answers; no additional committed turn across compaction or restart",
  );
  const history = JSON.stringify(restored);
  for (const value of [
    assignment,
    peerId,
    delegationId,
    attemptId,
    binding.sessionId,
    binding.jobId,
    "notification-only",
  ])
    assert.ok(
      !history.includes(value),
      "private delegation evidence must not appear in the model transcript",
    );
  assert.deepEqual(server.errors, [], "no background errors after restart");

  // A late synthetic projection exercises the persisted choice, not just
  // its label. Retire the worker first so that reads cannot hide a wake.
  server = await server.restart(context(35_000));
  client = await server.client(admin, context());
  await checkBinding("before late outcome");
  assert.deepEqual(
    await server.workers(context()),
    {},
    "no worker before late completion",
  );
  const projection = {
    ...binding,
    peerId,
    delegationId,
    attemptId,
    revision: 1,
    outcome: { kind: "completed" },
  };
  const requestId = await server.host.root(async (ctx) => {
    const store = attemptsForOrigin(ctx, async () => ({
      originSessionId: session,
      conversationId: conversation,
    }));
    assert.equal(await store.reviseOutcome(projection), "applied");
    const notice = await store.currentNotification({ delegationId, attemptId });
    assert.equal(
      notice?.state,
      "notification-only",
      "late completion preserves opt-out after compaction",
    );
    assert.equal(
      await store.reserveContinuation(notice.requestId, projection, "ready"),
      null,
      "even a ready origin cannot reserve an opted-out completion",
    );
    return notice.requestId;
  }, context());
  assert.ok(requestId);
  const completed = await snapshot();
  assert.deepEqual(completed.attempts, [
    {
      ...expected,
      continuation: "notification-only",
      outcome: "completed",
      revision: 1,
    },
  ]);
  assert.deepEqual(
    completed.notifications,
    [
      {
        delegation: delegationId,
        attempt: attemptId,
        revision: 1,
        outcome: "completed",
        delivery: "notification-only",
      },
    ],
    "owner sees exactly one passive completion",
  );
  assert.deepEqual(
    (await snapshot(unrelated)).notifications,
    [],
    "passive completion belongs only to its origin",
  );
  assert.deepEqual(
    await server.workers(context()),
    {},
    "late projection and owner reads leave the origin asleep",
  );
  assert.deepEqual(
    server.errors,
    [],
    "no background errors during late result",
  );
}
