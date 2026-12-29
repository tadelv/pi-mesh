// SPDX-License-Identifier: GPL-3.0-or-later

// One trial process beside each Roam. Operator supplies a fresh, private
// working directory. No CLI switch, live Pi installation or listener reuse.
import { createServer } from "node:net";
import { hrtime } from "node:process";
import { once } from "node:events";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { writeFile, readFile, stat } from "node:fs/promises";
import { channel, requireTrial as check, uuid } from "./channel.ts";

export async function connectLocal(dir, signal, after) {
  const info = await stat(dir);
  check(info.isDirectory() && (info.mode & 0o077) === 0);
  const cfg = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
  uuid(cfg.id);
  uuid(cfg.peer);
  uuid(cfg.run);
  check(
    cfg.id !== cfg.peer &&
      ["origin", "destination"].includes(cfg.role) &&
      cfg.client !== cfg.server &&
      [cfg.client, cfg.server].every((t) => /^[a-f0-9]{64}$/.test(t)),
  );
  await writeFile(join(dir, "operator"), cfg.run, { flag: "wx", mode: 0o600 });
  const server = createServer();
  server.maxConnections = 1;
  after(() => server.close());
  server.listen(join(dir, "trial.sock"));
  const [socket] = await once(server, "connection", { signal });
  server.close();
  const link = channel(socket, signal);
  after(() => link.close());
  link.send(cfg.server, cfg.run);
  await link.expect(6000, cfg.client, cfg.run);
  return {
    link,
    phase: cfg.phase,
    id: cfg.id,
    other: cfg.peer,
    source: cfg.role === "origin",
  };
}
export async function originate(link, stage, call, record, park = false) {
  const [delegation_id, attempt_id, session] = await link.receive(3);
  uuid(delegation_id);
  uuid(attempt_id);
  uuid(session);
  const tuple = { delegation_id, attempt_id };
  const remote = await stage(tuple, session);
  uuid(remote);
  link.send(attempt_id, remote);
  const [event, same, request] = await link.receive(3, 1210000);
  uuid(request);
  check(event === "dispatch" && same === attempt_id && link.live());
  await record("start", { request, session, attempt_id });
  check(link.live());
  const receipt = await call("roam.delegate", tuple);
  check(
    receipt.session_id === remote &&
      receipt.attempt_id === attempt_id &&
      receipt.delegation_id === delegation_id,
  );
  link.send(remote, receipt.submission_id);
  await link.expect(8000, "bound", attempt_id);
  const due = performance.now() + 240000;
  await record("bound", receipt);
  if (park) {
    link.send("park", attempt_id);
    await delay(400);
    return;
  }
  await finish(link, session, receipt, call, record, due);
}
export async function recover(link, call, record) {
  const [
    mode,
    delegation_id,
    attempt_id,
    session,
    session_id,
    submission_id,
    time,
  ] = await link.receive(7);
  for (const id of [delegation_id, attempt_id, session, session_id]) uuid(id);
  const elapsed = Number(hrtime.bigint() / 1000000n) - Number(time);
  check(
    mode === "readOnly" &&
      /^([1-9][0-9]*)$/.test(submission_id) &&
      Number.isSafeInteger(elapsed) &&
      elapsed >= 0 &&
      elapsed < 240000,
  );
  const due = performance.now() + 240000 - elapsed + 5;
  await record("reopened", { attempt_id, session, elapsed });
  await finish(
    link,
    session,
    { delegation_id, attempt_id, session_id, submission_id },
    call,
    record,
    due,
  );
}
async function finish(link, session, receipt, call, record, due) {
  const { attempt_id } = receipt;
  while (performance.now() < due)
    await delay(Math.ceil(due - performance.now()), undefined, {
      signal: link.signal,
    });
  link.send("sample", attempt_id);
  let decision;
  for (let i = 1; i <= 3; i++) {
    await link.expect(8000, "read", attempt_id, String(i));
    const report = await call("roam.outcome", receipt);
    check(report.revision === 1 && report.outcome.kind === "input-required");
    const current = report.outcome.request_id;
    uuid(current);
    check(!decision || decision === current);
    decision = current;
    link.send(attempt_id, current);
  }
  await link.expect(15000, "accepted", attempt_id);
  await record("accepted", { attempt_id, session, decision });
  link.send("done", attempt_id);
  await delay(400);
}
export function destinationGate(link, dest, peer, tuple, record) {
  const { delegation_id, attempt_id } = tuple;
  uuid(delegation_id);
  uuid(attempt_id);
  uuid(peer);
  let spent = false,
    granted = false,
    reads = 0,
    limit = 0,
    decision;
  const done = Promise.withResolvers();
  const valid = () => link.live() && performance.now() < limit;
  const adapters = {
    async place(id, request, recheck) {
      check(
        !spent &&
          link.live() &&
          peer === id &&
          request.delegation_id === delegation_id &&
          request.attempt_id === attempt_id,
      );
      spent = true;
      limit = performance.now() + 295000;
      const live = () => {
        check(valid());
        return recheck();
      };
      live();
      const receipt = await dest.place(id, request, live);
      done.resolve(receipt);
      return receipt;
    },
    async readOutcome(id, receipt, recheck) {
      check(granted && valid() && id === peer && reads < 3);
      const count = ++reads;
      const result = await dest.readOutcome(id, receipt, recheck);
      check(
        result.projection.revision === 1 &&
          result.projection.outcome.kind === "input-required" &&
          result.projection.outcome.request_id === decision,
      );
      return {
        projection: result.projection,
        authorizeRelease: () =>
          valid() &&
          granted &&
          reads === count &&
          result.authorizeRelease() === true,
      };
    },
  };
  async function supervise(audit) {
    const session = dest.host.session;
    link.send(delegation_id, attempt_id, session);
    await link.expect(6000, "ready", attempt_id);
    const receipt = await Promise.race([
      done.promise,
      once(link.signal, "abort").then(() => {
        throw Error("Closed");
      }),
    ]);
    await record("placed", receipt);
    check((await dest.observed()) === true);
    const evidence = audit();
    check(
      evidence.modelSettled === true &&
        evidence.plugin === "mesh.fence-fixture" &&
        evidence.inputs === "1" &&
        evidence.answers === "2" &&
        evidence.queued === "0" &&
        evidence.outcome === "input-required" &&
        evidence.submissionId === receipt.submission_id &&
        dest.host.starts.length === 1 &&
        dest.host.starts[0] === session,
    );
    const report = await dest.read(peer, tuple, receipt.submission_id, () =>
      check(valid()),
    );
    check(
      report.revision === 1 &&
        report.outcome.kind === "input-required" &&
        report.sessionId === session,
    );
    decision = report.outcome.requestId;
    uuid(decision);
    await record("settled", { attempt_id, decision });
    const { submission_id } = receipt;
    link.send(attempt_id, submission_id, decision);
    const [action, attempt, sub, choice, request] = await link.receive(
      5,
      155000,
    );
    uuid(request);
    check(
      valid() &&
        action === "release" &&
        attempt === attempt_id &&
        sub === submission_id &&
        choice === decision,
    );
    await record("approved", { attempt_id, decision, request });
    check(valid());
    dest.allowRead(peer, receipt);
    granted = true;
    // Passive wait for the operator window to close. Never probe or re-execute.
    await delay(Math.max(0, limit - performance.now()), undefined, {
      signal: link.signal,
    });
    granted = false;
    dest.revokeRead();
    await record("closed", { reads });
    link.send("finished", attempt_id);
    await delay(400);
  }
  return { adapters, supervise };
}
