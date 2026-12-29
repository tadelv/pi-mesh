// SPDX-License-Identifier: GPL-3.0-or-later
import { isDeepStrictEqual } from "node:util";
import { isAbsolute } from "node:path";
import { PiMeshError } from "@pi-mesh/shared";
import { isPlainUuid } from "./sessions.js";
import { SkillRegistry, type SkillInput } from "./skills.js";

function check(ok: unknown): asserts ok {
  if (!ok) throw new PiMeshError(-32102, "Outside the single codec grant");
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function uuid(value: unknown): value is string {
  return typeof value === "string" && isPlainUuid(value);
}

/** ADR 0108: one dedicated registry and fresh job root, never the personal agent. */
export function codecGrant(
  inner: SkillRegistry,
  {
    control,
    local,
    nonce,
    cwd,
    signal,
  }: {
    control: string;
    local: string;
    nonce: string;
    cwd: string;
    signal: AbortSignal;
  },
) {
  check(
    uuid(control) &&
      uuid(local) &&
      local !== control &&
      uuid(nonce) &&
      isAbsolute(cwd),
  );
  const result = new SkillRegistry(inner.workspaceAvailable);
  let closed = false;
  let pid: number | undefined;
  let stop: Promise<unknown> | undefined;
  let used = false,
    job: string | undefined,
    session: string | undefined,
    handle: string | undefined;
  let state:
    "waiting" | "steering" | "queued" | "answered" | "aborted" | "stopped" =
    "waiting";
  const active = () => check(!closed && !signal.aborted);
  function exact(input: SkillInput, expected: SkillInput) {
    active();
    check(
      isDeepStrictEqual(input, {
        ...expected,
        _peerId: control,
        _principalKind: "control",
        _localPeerId: local,
      }),
    );
  }
  function bound(input: SkillInput, extra: SkillInput = {}) {
    check(job && session);
    exact(input, { job_id: job, ...extra });
  }
  async function invoke(skill: string, input: SkillInput) {
    const data = await inner.invoke(skill, input);
    active();
    return data;
  }
  result.onClose(() => {
    closed = true;
    return inner.close();
  });
  result.registerExecution("process.spawn", async (input) => {
    exact(input, {
      cwd,
      project: "trial",
      interactive: true,
      prompt: `Run codec suite 5425334 · ${nonce}`,
    });
    check(!used);
    used = true;
    const data = await invoke("process.spawn", input);
    check(
      record(data) &&
        uuid(data.job_id) &&
        uuid(data.session_id) &&
        typeof data.pid === "number" &&
        Number.isSafeInteger(data.pid) &&
        data.pid > 0,
    );
    pid = data.pid;
    job = data.job_id;
    session = data.session_id;
    return data;
  });
  result.register("process.list", async (input) => {
    exact(input, {});
    const data = await invoke("process.list", input);
    check(
      record(data) &&
        Array.isArray(data.jobs) &&
        data.jobs.length <= 1 &&
        data.jobs.every(
          (row) =>
            record(row) &&
            !!job &&
            row.job_id === job &&
            row.session_id === session &&
            row.cwd === cwd &&
            row.pid === pid,
        ),
    );
    return data;
  });
  result.register("session.read", async (input) => {
    check(session);
    exact(input, { id: session });
    return invoke("session.read", input);
  });
  result.registerExecution("session.queue", async (input) => {
    bound(input);
    return invoke("session.queue", input);
  });
  result.registerExecution("session.decisions", async (input) => {
    bound(input);
    const data = await invoke("session.decisions", input);
    check(
      record(data) &&
        Array.isArray(data.decisions) &&
        data.decisions.length <= 1,
    );
    for (const row of data.decisions) {
      check(
        record(row) &&
          row.job_id === job &&
          row.method === "confirm" &&
          row.title === "Run pinned codec suite?" &&
          row.message === nonce &&
          row.authority === "owner" &&
          row.answerable === true &&
          typeof row.handle === "string" &&
          row.handle.length > 0 &&
          (!handle || handle === row.handle),
      );
      handle = row.handle;
    }
    return data;
  });
  result.registerExecution("session.enqueue", async (input) => {
    bound(input, {
      mode: "steer",
      message: `Include pass and skip counts · ${nonce}`,
    });
    check(handle && state === "waiting");
    state = "steering";
    const data = await invoke("session.enqueue", input);
    check(
      record(data) && data.disposition === "queued" && state === "steering",
    );
    state = "queued";
    return data;
  });
  result.registerExecution("session.decision.respond", async (input) => {
    bound(input, { handle, answer: { kind: "confirm", value: true } });
    check(handle && state === "queued");
    state = "answered";
    return invoke("session.decision.respond", input);
  });
  result.register("session.abort", async (input) => {
    bound(input);
    check(handle && state === "waiting");
    state = "aborted";
    return invoke("session.abort", input);
  });
  result.register("process.stop", async (input) => {
    bound(input);
    state = "stopped";
    // Share even an uncertain result. Never submit the stop twice.
    stop ??= invoke("process.stop", input);
    const receipt = await stop;
    active();
    return receipt;
  });
  return result;
}
