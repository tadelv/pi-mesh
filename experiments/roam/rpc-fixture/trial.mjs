// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { attemptsForOrigin } from "../mesh-plugin/attempts.ts";
import { noticeFence } from "../fence-fixture/intent.mjs";
import { askOnce } from "../fence-fixture/inbox.mjs";
import { verifyPrivateTarget } from "../fence-fixture/destination.mjs";
import { continueOnce } from "../fence-fixture/continue.ts";
import { observe } from "./agent.mjs";

// Only this fixture owns the sessions directory. No production log lookup.
async function evidence(agent, job, finished) {
  const paths = (await readdir(agent.sessionsRoot, { recursive: true })).filter(
    (p) => p.endsWith(".jsonl"),
  );
  assert.equal(paths.length, 1, "one private RPC log");
  const rows = (await readFile(join(agent.sessionsRoot, paths[0]), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(rows[0].type, "session");
  assert.equal(rows[0].id, job.session_id, "RPC session header");
  const messages = rows.filter(
    (r) => r.type === "message" && r.message.role !== "system",
  );
  const [input, tool, result, steer, last] = messages;
  assert.deepEqual(
    messages.map((r) => r.message.role),
    finished
      ? ["user", "assistant", "toolResult", "user", "assistant"]
      : ["user", "assistant"],
    "one original tool round, no unrelated turns",
  );
  const text = (row) => {
    assert.equal(row.message.content.length, 1);
    const [block] = row.message.content;
    assert.equal(block.type, "text");
    return block.text;
  };
  const { nonce } = agent;
  assert.equal(text(input), `Check ${nonce}`);
  assert.ok(input.id);
  assert.equal(tool.message.stopReason, "toolUse");
  assert.equal(tool.message.content.length, 1);
  const [call] = tool.message.content;
  assert.equal(call.type, "toolCall");
  assert.equal(call.name, "check_marker");
  assert.ok(call.id);
  if (finished) {
    assert.equal(result.message.toolCallId, call.id);
    assert.equal(result.message.isError, false);
    assert.equal(text(result), `Recorded ${nonce}`);
    assert.equal(text(steer), `Use green ${nonce}`);
    assert.equal(last.message.stopReason, "stop");
    assert.equal(
      text(last),
      `Green ${nonce}`,
      "correction reached the original Pi run",
    );
    assert.equal(
      await readFile(join(agent.project, "approved.txt"), "utf8"),
      nonce,
      "independent tool artifact",
    );
    for (const event of [
      "agent_start",
      "agent_end",
      "agent_settled",
      "tool_execution_start",
      "tool_execution_end",
    ])
      assert.equal(
        agent.events.filter((e) => e === event).length,
        1,
        `exactly one ${event}`,
      );
  }
  return input.id;
}
export async function stage(origin, agent, signal) {
  const { session, conversation } = origin;
  const { nonce, call, peerId, project } = agent;
  const scope = { originSessionId: session, conversationId: conversation };
  const use = (fn) =>
    origin.root((ctx) =>
      fn(
        attemptsForOrigin(ctx, async () => {
          await verifyPrivateTarget(origin);
          return scope;
        }),
      ),
    );
  const { attempt } = await use((store) =>
    store.create({
      peerId,
      assignment: `Check ${nonce}`,
      requestId: randomUUID(),
    }),
  );
  const { attemptId, delegationId } = attempt,
    ref = { attemptId, delegationId };
  const gate = noticeFence(origin, peerId);
  let phase = "new",
    job,
    question,
    binding;
  const active = () => !signal.aborted;
  async function live() {
    const { jobs } = await call("process.list", {});
    assert.equal(jobs.length, 1, "no adoption of another job");
    const [row] = jobs;
    assert.equal(row.state, "running");
    assert.equal(row.cwd, project);
    for (const key of ["job_id", "session_id", "pid"])
      assert.equal(row[key], job[key], `pinned live ${key}`);
    assert.ok(active());
  }
  async function pending() {
    await live();
    const { decisions } = await call("session.decisions", {
      job_id: job.job_id,
    });
    assert.equal(decisions.length, 1);
    assert.deepEqual(decisions[0], question, "same pending Pi question");
    const row = await use((store) => store.get(ref));
    assert.equal(row.dispatch, "bound");
    assert.equal(row.outcome, undefined);
    assert.equal(row.peerId, peerId);
    const { jobId, sessionId, submissionId } = binding;
    assert.deepEqual(row.binding, { jobId, sessionId, submissionId });
    assert.equal(await evidence(agent, job, false), submissionId);
  }
  const ask = (expected, next, prompt, yes, act) => {
    if (phase !== expected || !active()) throw Error("Offer spent or closed");
    phase = "offered";
    return askOnce(
      origin,
      signal,
      30000,
      `${prompt} Origin ${session}, main ${conversation}, peer ${peerId}, delegation ${delegationId}, attempt ${attemptId}. ${job ? `Job ${job.job_id}, session ${job.session_id}, decision ${question.handle}.` : ""}`,
      yes,
      "Do not authorize",
      async (current) => {
        if (phase !== "offered" || !current()) return "closed";
        phase = "spent";
        await act(current);
        phase = next;
        return next === "verified" ? follow() : phase;
      },
    );
  };
  const start = () =>
    ask(
      "new",
      "held",
      `Check ${nonce} in one fresh offline Pi process. One completion notice.`,
      "Start once",
      async (current) => {
        assert.equal(await use((store) => store.claimDispatch(ref)), true);
        assert.ok(current());
        job = await call("process.spawn", {
          cwd: project,
          project: "trial",
          prompt: attempt.assignment,
          interactive: true,
        });
        assert.ok(job.job_id && job.session_id && Number.isInteger(job.pid));
        await live();
        question = await observe(
          async () =>
            (await call("session.decisions", { job_id: job.job_id }))
              .decisions[0],
          "real Pi confirmation missing",
        );
        assert.equal(question.job_id, job.job_id);
        assert.equal(question.method, "confirm");
        assert.equal(question.title, "Record marker?");
        assert.equal(question.message, nonce);
        assert.equal(question.authority, "owner");
        assert.equal(question.answerable, true);
        binding = {
          ...ref,
          peerId,
          jobId: job.job_id,
          sessionId: job.session_id,
          submissionId: await evidence(agent, job, false),
        };
        assert.equal(await use((store) => store.bind(binding)), "bound");
      },
    );
  const interrupt = (stop) =>
    ask(
      "held",
      stop ? "stopped" : "aborted",
      stop
        ? "Stop this exact isolated Pi job permanently."
        : "Abort this pending run only.",
      stop ? "Stop job" : "Abort run",
      async (current) => {
        await pending();
        assert.ok(current());
        const { job_id, pid } = job;
        if (stop) {
          assert.deepEqual(await call("process.stop", { job_id }), {
            job_id,
            pid,
            state: "exited",
          });
        } else {
          const response = await call("session.abort", { job_id });
          assert.equal(response.command, "abort");
          assert.equal(response.success, true);
          await observe(
            () => agent.events.includes("agent_settled"),
            "aborted run must settle",
          );
          await live();
        }
      },
    );
  const steer = () =>
    ask(
      "held",
      "queued",
      `Queue only “Use green ${nonce}” while held.`,
      "Steer once",
      async (current) => {
        await pending();
        assert.ok(current());
        const { disposition } = await call("session.enqueue", {
          job_id: job.job_id,
          mode: "steer",
          message: `Use green ${nonce}`,
        });
        assert.equal(disposition, "queued", "not a new turn");
      },
    );
  async function verified() {
    await live();
    const { job_id } = job;
    const { decisions, receipts } = await call("session.decisions", { job_id });
    assert.equal(decisions.length, 0);
    assert.equal(receipts.length, 1);
    const [r] = receipts;
    assert.equal(r.job_id, job_id);
    assert.equal(r.handle, question.handle);
    assert.equal(r.authority, "owner");
    assert.equal(r.outcome, "answered");
    assert.equal(r.actor.id, agent.id);
    assert.equal(r.actor.kind, "control");
    assert.equal(r.pi_acknowledged, false);
    const queue = await call("session.queue", { job_id });
    assert.equal(queue.busy, false);
    assert.deepEqual(queue.steering, []);
    assert.deepEqual(queue.followUp, []);
    assert.equal(await evidence(agent, job, true), binding.submissionId);
    assert.ok(active());
    return { ...binding, revision: 1, outcome: { kind: "completed" } };
  }
  const confirm = () =>
    ask(
      "queued",
      "verified",
      `Allow the fixed check to write approved.txt with marker ${nonce}?`,
      "Approve marker once",
      async (current) => {
        await pending();
        const { job_id } = job;
        const queue = await call("session.queue", { job_id });
        assert.equal(queue.busy, true);
        assert.deepEqual(queue.steering, [`Use green ${nonce}`]);
        assert.deepEqual(queue.followUp, []);
        assert.ok(current());
        const { receipt } = await call("session.decision.respond", {
          job_id,
          handle: question.handle,
          answer: { kind: "confirm", value: true },
        });
        assert.equal(receipt.handle, question.handle);
        assert.equal(receipt.outcome, "answered");
        await observe(
          () => agent.events.includes("agent_settled"),
          "Pi did not settle",
        );
        const projection = await verified();
        await use((store) => store.reviseOutcome(projection));
      },
    );
  const follow = async () => {
    if (phase !== "verified" || !active()) return "closed";
    phase = "spent";
    const { eligible, place } = gate.delivery(active);
    return use(async (store) => {
      const notice = await store.currentNotification(ref);
      assert.equal(notice.state, "pending");
      return continueOnce(
        store,
        scope,
        notice.requestId,
        async () => ({
          projection: await verified(),
          eligibility: await eligible(),
        }),
        place,
      );
    });
  };
  return {
    start,
    abort: () => interrupt(false),
    stop: () => interrupt(true),
    steer,
    confirm,
    follow,
    authority: gate.authority,
    attemptId,
    job: () => job && { ...job },
    notice: () => use((store) => store.currentNotification(ref)),
  };
}
