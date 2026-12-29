// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
async function evidence(agent, job, finished, callRpc) {
  const { entries } = await callRpc("session.read", { id: job.session_id });
  const rows = entries.map((e) => {
    assert.equal(e.entryId, e.data.id);
    return e.data;
  });
  const ids = new Set();
  let parent = null;
  for (const row of rows) {
    assert.ok(row.id && !ids.has(row.id));
    assert.equal(row.parentId, parent, "linear private Pi history");
    ids.add(row.id);
    parent = row.id;
  }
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
  assert.equal(text(input), `Run codec suite 5425334 · ${nonce}`);
  assert.ok(input.id);
  assert.equal(tool.message.stopReason, "toolUse");
  assert.equal(tool.message.content.length, 1);
  const [call] = tool.message.content;
  assert.equal(call.type, "toolCall");
  assert.equal(call.name, "run_codec");
  assert.ok(call.id);
  if (finished) {
    assert.equal(result.message.toolCallId, call.id);
    assert.equal(result.message.isError, false);
    assert.equal(
      text(result),
      `Codec 5425334: 27 passed, 0 skipped · ${nonce}`,
    );
    assert.equal(text(steer), `Include pass and skip counts · ${nonce}`);
    assert.equal(last.message.stopReason, "stop");
    assert.equal(
      text(last),
      `27 passed, 0 skipped · ${nonce}`,
      "correction reached the original Pi run",
    );
  }
  return input.id;
}
export async function codecFlow({
  origin,
  agent,
  signal,
  continuation,
  view,
  phone,
  askChoice,
  use,
  gate,
  continueOnce,
  observe,
  authorize,
}) {
  const { session, conversation } = origin;
  const { nonce, peerId } = agent;
  const scope = { originSessionId: session, conversationId: conversation };
  let authorizedAction;
  async function call(skill, args) {
    if (authorize) await authorize();
    assert.ok(active());
    if (
      [
        "process.spawn",
        "session.enqueue",
        "session.abort",
        "process.stop",
        "session.decision.respond",
      ].includes(skill)
    )
      assert.ok(authorizedAction?.(), "owner action expired before send");
    return agent.call(skill, args);
  }
  const { attempt } = await use((store) =>
    store.create({
      peerId,
      continuation,
      assignment: `Run codec suite 5425334 · ${nonce}`,
      requestId: randomUUID(),
    }),
  );
  const { attemptId, delegationId } = attempt,
    ref = { attemptId, delegationId };

  let phase = "new",
    job,
    question,
    binding;
  const active = () =>
    !signal.aborted &&
    (!phone || phone.live()) &&
    (!origin.planGate || origin.planGate.current());
  phone?.pin({
    attempt: attemptId,
    delegation: delegationId,
    session,
    main: conversation,
    project: origin.project,
    peer: peerId,
  });
  async function live() {
    const { jobs } = await call("process.list", {});
    assert.equal(jobs.length, 1, "no adoption of another job");
    const [row] = jobs;
    assert.equal(row.state, "running");
    assert.equal(row.cwd, agent.project);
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
    assert.equal(await evidence(agent, job, false, call), submissionId);
  }
  const ask = (expected, next, prompt, yes, act) => {
    if (phase !== expected || !active()) throw Error("Offer spent or closed");
    phase = "offered";
    const offer = phone ? phone.offer(expected, job, question) : askChoice;
    return offer(
      origin,
      signal,
      authorize ? 105000 : 30000,
      `${prompt} Origin ${session}, main ${conversation}, peer ${peerId}, delegation ${delegationId}, attempt ${attemptId}. ${job ? `Job ${job.job_id}, session ${job.session_id}, decision ${question.handle}.` : ""}`,
      Array.isArray(yes) ? yes : [yes],
      "Do not authorize",
      async (current, selected) => {
        if (phase !== "offered" || !current() || !active()) return "closed";
        phase = "spent";
        authorizedAction = () => current() && active();
        let result;
        try {
          result = await act(authorizedAction, selected);
        } finally {
          authorizedAction = undefined;
        }

        phase = next ?? result;
        return phase === "verified" ? follow() : phase;
      },
    );
  };
  const start = () =>
    ask(
      "new",
      "held",
      `Run codec suite 5425334 · ${nonce} in one fresh offline Pi process. Completion: ${authorize ? "return to this tool call only" : continuation}.`,
      "Start once",
      async (current) => {
        if (origin.planGate)
          assert.ok(
            await origin.planGate.unchanged(),
            "original plan changed before dispatch",
          );
        assert.equal(await use((store) => store.claimDispatch(ref)), true);
        assert.ok(current());
        if (agent.start) {
          await authorize();
          assert.ok(current() && active());
          await agent.start();
          assert.ok(current() && active());
        }
        job = await call("process.spawn", {
          cwd: agent.project,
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
        assert.equal(question.title, "Run pinned codec suite?");
        assert.equal(question.message, nonce);
        assert.equal(question.authority, "owner");
        assert.equal(question.answerable, true);
        binding = {
          ...ref,
          peerId,
          jobId: job.job_id,
          sessionId: job.session_id,
          submissionId: await evidence(agent, job, false, call),
        };
        assert.equal(await use((store) => store.bind(binding)), "bound");
      },
    );
  const control = () =>
    ask(
      "held",
      undefined,
      `Pi is waiting to run the offline suite ${nonce}. Steer queues “Include pass and skip counts · ${nonce}” without answering. Abort ends this run. Stop exits the job.`,
      ["Steer once", "Abort run", "Stop job"],
      async (current, selected) => {
        await pending();
        const { job_id, pid } = job;
        const queue = await call("session.queue", { job_id });
        assert.equal(queue.busy, true);
        assert.deepEqual(queue.steering, []);
        assert.deepEqual(queue.followUp, []);
        assert.ok(current());
        switch (selected) {
          case "Stop job":
            assert.deepEqual(await call("process.stop", { job_id }), {
              job_id,
              pid,
              state: "exited",
            });
            return "stopped";
          case "Abort run": {
            const response = await call("session.abort", { job_id });
            assert.equal(response.command, "abort");
            assert.equal(response.success, true);
            await observe(
              async () => !(await call("session.queue", { job_id })).busy,
              "aborted run must settle",
            );
            await live();
            return "aborted";
          }
          case "Steer once": {
            const { disposition } = await call("session.enqueue", {
              job_id,
              mode: "steer",
              message: `Include pass and skip counts · ${nonce}`,
            });
            assert.equal(disposition, "queued", "not a new turn");
            return "queued";
          }
          default:
            throw Error("Unexpected control");
        }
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
    assert.equal(await evidence(agent, job, true, call), binding.submissionId);
    assert.ok(active());
    return { ...binding, revision: 1, outcome: { kind: "completed" } };
  }
  const confirm = () =>
    ask(
      "queued",
      "verified",
      `Run the pinned codec suite offline and save report.json in this disposable job? ${nonce}`,
      "Run tests once",
      async (current) => {
        await pending();
        const { job_id } = job;
        const queue = await call("session.queue", { job_id });
        assert.equal(queue.busy, true);
        assert.deepEqual(queue.steering, [
          `Include pass and skip counts · ${nonce}`,
        ]);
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
          async () => !(await call("session.queue", { job_id })).busy,
          "Pi did not become idle",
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
      if (continuation === "notification-only") {
        assert.equal(notice.state, continuation);
        return continuation;
      }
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
  let started = false;
  async function run(published = () => {}) {
    if (started) return "spent";
    started = true;
    const report = (status) =>
      view?.publish({ session, attempt: attemptId, status });
    try {
      for (const [offer, advance] of [
        [start, "held"],
        [control, "queued"],
        [confirm, undefined],
      ]) {
        const { request, done } = await offer();
        if (offer !== start) report(offer === control ? "held" : "queued");
        published(request);
        const result = await done;
        if (!advance || result !== advance) {
          report(
            [
              "denied",
              "aborted",
              "stopped",
              "accepted",
              "notification-only",
            ].includes(result)
              ? result
              : "unknown",
          );
          return result;
        }
      }
    } catch (error) {
      report("unknown");
      throw error;
    }
  }
  return {
    run,
    authority: gate.authority,
    attemptId,
    job: () => job && { ...job },
    notice: () => use((store) => store.currentNotification(ref)),
  };
}
