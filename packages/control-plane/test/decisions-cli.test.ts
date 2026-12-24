// SPDX-License-Identifier: GPL-3.0-or-later

import { createServer } from "node:http";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { PI_MESH_HEADERS, verifyRequestSignature } from "@pi-mesh/protocol";
import { ControlStore, run, type CliIO } from "../src/index.js";

const agentId = "22222222-2222-4222-8222-222222222222";
const otherAgentId = "44444444-4444-4444-8444-444444444444";
const controlId = "33333333-3333-4333-8333-333333333333";
const credential = Buffer.alloc(32, 7).toString("base64");
const otherCredential = Buffer.alloc(32, 9).toString("base64");

function pending(overrides: Record<string, unknown> = {}) {
  return {
    handle: "handle-1",
    job_id: "job-1",
    method: "confirm",
    title: "Approve the action?",
    created_at: "2026-01-01T00:00:00.000Z",
    expires_at: "2026-01-01T00:05:00.000Z",
    authority: "delegate",
    answerable: true,
    ...overrides,
  };
}

function receipt(overrides: Record<string, unknown> = {}) {
  return {
    handle: "handle-1",
    job_id: "job-1",
    outcome: "answered",
    actor: { kind: "control", id: controlId },
    authority: "owner",
    grant_id: null,
    at: "2026-01-01T00:00:01.000Z",
    pi_acknowledged: false,
    ...overrides,
  };
}

function storeWith(
  options: {
    host?: string;
    port?: number;
    credential?: string;
    extraAgent?: boolean;
  } = {},
): ControlStore {
  const store = new ControlStore(":memory:");
  store.setMeta("control_id", controlId);
  if (options.extraAgent === true) {
    store.upsertAgent({
      peer_id: otherAgentId,
      name: "other",
      host: "127.0.0.1",
      port: 1111,
      credential: otherCredential,
      paired_at: "now",
    });
  }
  store.upsertAgent({
    peer_id: agentId,
    name: "agent",
    host: options.host ?? "127.0.0.1",
    port: options.port ?? 7330,
    credential: options.credential ?? credential,
    paired_at: "now",
  });
  return store;
}

function captured(
  store: ControlStore,
  options: {
    fetch?: typeof globalThis.fetch;
    stdin?: string;
  } = {},
) {
  let stdout = "";
  let stderr = "";
  const io: CliIO = {
    stdout: {
      write: (chunk: string) => {
        stdout += chunk;
        return true;
      },
    },
    stderr: {
      write: (chunk: string) => {
        stderr += chunk;
        return true;
      },
    },
    store,
    ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
  };
  return { io, read: () => ({ stdout, stderr }) };
}

interface RecordedCall {
  url: string;
  init: RequestInit;
  skill: string;
  input: Record<string, unknown>;
}

interface StubOptions {
  peerId?: string;
  credential?: string;
  controlId?: string;
  handler?: (call: RecordedCall) => unknown;
}

function agentStub(options: StubOptions = {}) {
  const peerId = options.peerId ?? agentId;
  const key = options.credential ?? credential;
  const expectedControlId = options.controlId ?? controlId;
  const calls: RecordedCall[] = [];
  const failures: string[] = [];
  const allowedKeys: Record<string, Set<string>> = {
    "process.spawn": new Set([
      "project",
      "prompt",
      "interactive",
      "cwd",
      "model",
    ]),
    "session.decisions": new Set(["job_id"]),
    "session.decision.respond": new Set(["handle", "answer", "job_id"]),
    "session.decisions.configure": new Set([
      "action",
      "grant",
      "grant_id",
      "job_id",
      "override",
      "handle",
      "action_id",
    ]),
  };
  const respondError = (id: string, code: number, message: string) =>
    new Response(
      JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  const fetchImpl: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const body = String(init?.body ?? "");
    let rpc: {
      id?: string;
      jsonrpc?: string;
      method?: string;
      params?: {
        message?: {
          role?: string;
          parts?: Array<{ data?: { skill?: string; input?: unknown } }>;
        };
      };
    };
    try {
      rpc = JSON.parse(body) as typeof rpc;
    } catch {
      failures.push("request body is not JSON");
      return respondError("unknown", -32700, "parse error");
    }
    const id = rpc.id ?? "missing";
    if (
      rpc.jsonrpc !== "2.0" ||
      rpc.method !== "message/send" ||
      rpc.params?.message?.role !== "ROLE_USER"
    ) {
      failures.push("request is not an A2A message/send");
      return respondError(id, -32600, "invalid request");
    }
    const data = rpc.params.message.parts?.[0]?.data;
    const skill = data?.skill;
    if (typeof skill !== "string" || allowedKeys[skill] === undefined) {
      failures.push(`unexpected skill: ${String(skill)}`);
      return respondError(id, -32004, `unexpected skill: ${String(skill)}`);
    }
    if (
      typeof data?.input !== "object" ||
      data.input === null ||
      Array.isArray(data.input)
    ) {
      failures.push(`${skill} input is not an object`);
      return respondError(id, -32602, "invalid input");
    }
    const skillInput = data.input as Record<string, unknown>;
    for (const field of Object.keys(skillInput)) {
      if (!allowedKeys[skill].has(field)) {
        failures.push(`${skill} received unexpected field ${field}`);
        return respondError(id, -32602, `unexpected field ${field}`);
      }
    }
    const headers = new Headers(init?.headers);
    const nonce = headers.get(PI_MESH_HEADERS.nonce);
    const timestamp = headers.get(PI_MESH_HEADERS.timestamp);
    const signature = headers.get(PI_MESH_HEADERS.signature);
    const peer = headers.get(PI_MESH_HEADERS.peer);
    if (
      peer !== expectedControlId ||
      nonce === null ||
      timestamp === null ||
      signature === null ||
      !verifyRequestSignature(
        Buffer.from(key, "base64"),
        {
          method: "POST",
          path: "/",
          body,
          peerId: peer,
          recipientPeerId: peerId,
          nonce,
          timestamp,
        },
        signature,
      )
    ) {
      failures.push("request signature did not match the paired credential");
      return respondError(id, -32100, "invalid signature");
    }
    if (init?.redirect !== "error") {
      failures.push("redirect policy is not error");
    }
    // Faithful policy fixture: the real daemon rejects a handle-less grant with
    // no owner-attested action_id (-32602). A stub that accepts it certifies a
    // request the agent would refuse.
    if (skill === "session.decisions.configure") {
      const action = skillInput.action;
      const rawGrant = action === "set_standing" ? skillInput.grant : undefined;
      const override = skillInput.override;
      const overrideGrant =
        action === "set_override" &&
        typeof override === "object" &&
        override !== null &&
        !Array.isArray(override)
          ? (override as Record<string, unknown>).grant
          : undefined;
      const grant =
        typeof rawGrant === "object" && rawGrant !== null
          ? (rawGrant as Record<string, unknown>)
          : typeof overrideGrant === "object" && overrideGrant !== null
            ? (overrideGrant as Record<string, unknown>)
            : undefined;
      if (
        grant !== undefined &&
        grant.handle === undefined &&
        grant.action_id === undefined
      ) {
        return respondError(
          id,
          -32602,
          "a grant without a handle requires grant.action_id from an owner-attested per-handle classification",
        );
      }
    }
    const call: RecordedCall = {
      url,
      init: init ?? {},
      skill,
      input: skillInput,
    };
    calls.push(call);
    const result =
      options.handler?.(call) ??
      (skill === "session.decisions"
        ? { decisions: [], receipts: [] }
        : skill === "session.decision.respond"
          ? { receipt: receipt() }
          : skill === "session.decisions.configure"
            ? { standing: [], overrides: [] }
            : { job_id: "job-1", session_id: "session-1", pid: 123 });
    if (typeof result === "object" && result !== null && "rpcError" in result) {
      const error = result as { rpcError: { code: number; message: string } };
      return respondError(id, error.rpcError.code, error.rpcError.message);
    }
    if (
      typeof result === "object" &&
      result !== null &&
      "dropReply" in result
    ) {
      // Simulates a connection dropped AFTER the agent committed the request.
      throw new Error("simulated dropped HTTP reply");
    }
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: { message: { parts: [{ data: { result } }] } },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  return { fetch: fetchImpl, calls, failures };
}

function parseOut(stdout: string): Record<string, unknown> {
  return JSON.parse(stdout) as Record<string, unknown>;
}

describe("M2 decisions CLI: exact targeting and transport boundary", () => {
  it("uses the exactly named paired agent, signs with its stored credential, and never prints the credential", async () => {
    const store = storeWith({ extraAgent: true });
    try {
      const stub = agentStub({
        handler: () => ({
          decisions: [pending()],
          receipts: [receipt()],
        }),
      });
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(["decisions", "pending", "--agent", agentId], out.io),
      ).resolves.toBe(0);
      expect(stub.calls).toHaveLength(1);
      expect(stub.calls[0]?.url).toBe("http://127.0.0.1:7330/");
      expect(stub.calls[0]?.skill).toBe("session.decisions");
      expect(stub.calls[0]?.input).toEqual({});
      expect(stub.failures).toEqual([]);
      const output = parseOut(out.read().stdout);
      expect(output).toMatchObject({
        status: "pending",
        agent_id: agentId,
        decisions: [pending()],
        receipts: [receipt()],
      });
      expect(out.read().stdout + out.read().stderr).not.toContain(credential);
      expect(out.read().stdout + out.read().stderr).not.toContain(
        otherCredential,
      );
    } finally {
      store.close();
    }
  });

  it("requires an explicit configured agent id and never falls back to another agent", async () => {
    const store = storeWith({ extraAgent: true });
    try {
      const stub = agentStub();
      const missing = captured(store, { fetch: stub.fetch });
      await expect(run(["decisions", "pending"], missing.io)).resolves.toBe(2);
      expect(stub.calls).toHaveLength(0);

      const unknown = captured(store, { fetch: stub.fetch });
      await expect(
        run(["decisions", "pending", "--agent", "not-paired"], unknown.io),
      ).resolves.toBe(1);
      expect(unknown.read().stderr).toContain("unknown paired agent id");
      expect(stub.calls).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("refuses a non-loopback or hostname target without --tls before any request", async () => {
    for (const host of ["192.0.2.10", "localhost"]) {
      const store = storeWith({ host });
      try {
        const stub = agentStub();
        const out = captured(store, { fetch: stub.fetch });
        await expect(
          run(["decisions", "pending", "--agent", agentId], out.io),
        ).resolves.toBe(1);
        expect(stub.calls).toHaveLength(0);
        expect(stub.failures).toEqual([]);
        expect(out.read().stderr).toMatch(/confidential|loopback/);
        expect(out.read().stdout + out.read().stderr).not.toContain(credential);
      } finally {
        store.close();
      }
    }
  });

  it("uses https only when --tls is explicit for a non-loopback target", async () => {
    const store = storeWith({ host: "192.0.2.10", port: 7443 });
    try {
      const stub = agentStub();
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(["decisions", "pending", "--agent", agentId, "--tls"], out.io),
      ).resolves.toBe(0);
      expect(stub.calls).toHaveLength(1);
      expect(stub.calls[0]?.url).toBe("https://192.0.2.10:7443/");
      expect(stub.failures).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("rejects redirects without following them", async () => {
    let requests = 0;
    const server = createServer((request, response) => {
      requests += 1;
      request.resume();
      if (request.url === "/followed") {
        response.setHeader("content-type", "application/json");
        const body = JSON.stringify({
          jsonrpc: "2.0",
          id: "ignored",
          result: {
            message: {
              parts: [{ data: { result: { decisions: [], receipts: [] } } }],
            },
          },
        });
        response.end(body);
        return;
      }
      response.statusCode = 302;
      response.setHeader("location", "/followed");
      response.end();
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const port = (server.address() as import("node:net").AddressInfo).port;
    const store = storeWith({ port });
    try {
      const out = captured(store);
      await expect(
        run(["decisions", "pending", "--agent", agentId], out.io),
      ).resolves.toBe(1);
      expect(requests).toBe(1);
      expect(out.read().stderr).toContain("agent_unreachable");
    } finally {
      store.close();
      server.close();
      await once(server, "close");
    }
  });
});

describe("M2 decisions CLI: operator commands and wire shapes", () => {
  it("spawns explicitly interactive with only the documented spawn fields", async () => {
    const store = storeWith();
    try {
      const stub = agentStub({
        handler: () => ({
          job_id: "job-9",
          session_id: "session-9",
          pid: 4321,
        }),
      });
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(
          [
            "decisions",
            "spawn",
            "--agent",
            agentId,
            "--project",
            "project-a",
            "--prompt",
            "Say hello",
            "--cwd",
            "/work/project-a",
            "--model-provider",
            "provider-x",
            "--model-id",
            "model-y",
          ],
          out.io,
        ),
      ).resolves.toBe(0);
      expect(stub.calls).toHaveLength(1);
      expect(stub.calls[0]?.skill).toBe("process.spawn");
      expect(stub.calls[0]?.input).toEqual({
        project: "project-a",
        prompt: "Say hello",
        interactive: true,
        cwd: "/work/project-a",
        model: { provider: "provider-x", model_id: "model-y" },
      });
      expect(parseOut(out.read().stdout)).toMatchObject({
        status: "spawned",
        job_id: "job-9",
        session_id: "session-9",
        pid: 4321,
      });
      expect(stub.failures).toEqual([]);
    } finally {
      store.close();
    }
  });

  it("answers with the supplied typed answer, surfaces an unknown write once, and never retries a duplicate", async () => {
    const store = storeWith();
    try {
      const uncertain = agentStub({
        handler: () => ({
          receipt: receipt({ outcome: "write_uncertain" }),
        }),
      });
      const first = captured(store, { fetch: uncertain.fetch });
      await expect(
        run(
          [
            "decisions",
            "answer",
            "--agent",
            agentId,
            "--handle",
            "handle-1",
            "--job",
            "job-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          first.io,
        ),
      ).resolves.toBe(4);
      expect(uncertain.calls).toHaveLength(1);
      expect(uncertain.calls[0]?.input).toEqual({
        handle: "handle-1",
        answer: { kind: "confirm", value: true },
        job_id: "job-1",
      });
      expect(parseOut(first.read().stdout)).toMatchObject({
        status: "unknown_write",
        receipt: { outcome: "write_uncertain" },
      });

      const duplicate = agentStub({
        handler: () => ({
          rpcError: {
            code: -32112,
            message: "this decision handle was already resolved",
          },
        }),
      });
      const second = captured(store, { fetch: duplicate.fetch });
      await expect(
        run(
          [
            "decisions",
            "answer",
            "--agent",
            agentId,
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"cancel"}',
          ],
          second.io,
        ),
      ).resolves.toBe(1);
      expect(duplicate.calls).toHaveLength(1);
      expect(second.read().stderr).toContain("-32112");
    } finally {
      store.close();
    }
  });

  it("rejects force-like answer fields before sending anything", async () => {
    const store = storeWith();
    try {
      const stub = agentStub();
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(
          [
            "decisions",
            "answer",
            "--agent",
            agentId,
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true,"force":true}',
          ],
          out.io,
        ),
      ).resolves.toBe(2);
      expect(stub.calls).toHaveLength(0);
      expect(out.read().stderr).toContain("unexpected field");
    } finally {
      store.close();
    }
  });

  it("reads policy configuration only as JSON from stdin", async () => {
    const store = storeWith();
    try {
      const policy = {
        action: "set_standing",
        grant: {
          delegate_id: otherAgentId,
          projects: ["/work/project-a"],
          action_id: "confirm-harmless-action",
          decisions: ["confirm"],
          allowed_answers: { confirm: [true] },
          expires_at: "2030-01-01T00:00:00.000Z",
        },
      };
      const stub = agentStub({
        handler: () => ({
          standing: [{ ...policy.grant, id: "g-1" }],
          overrides: [],
        }),
      });
      const out = captured(store, {
        fetch: stub.fetch,
        stdin: JSON.stringify(policy),
      });
      await expect(
        run(["decisions", "policy", "--agent", agentId], out.io),
      ).resolves.toBe(0);
      expect(stub.calls).toHaveLength(1);
      expect(stub.calls[0]?.skill).toBe("session.decisions.configure");
      expect(stub.calls[0]?.input).toEqual(policy);
      expect(parseOut(out.read().stdout)).toMatchObject({
        status: "configured",
        standing: [{ id: "g-1" }],
        overrides: [],
      });

      const badStub = agentStub();
      const bad = captured(store, { fetch: badStub.fetch, stdin: "{}" });
      await expect(
        run(["decisions", "policy", "--agent", agentId], bad.io),
      ).resolves.toBe(2);
      expect(badStub.calls).toHaveLength(0);

      const classification = {
        action: "classify",
        handle: "handle-1",
        job_id: "job-1",
        action_id: "confirm-harmless-action",
      };
      const classifiedStub = agentStub({
        handler: () => ({
          standing: [],
          overrides: [],
          classified: {
            handle: "handle-1",
            job_id: "job-1",
            action_id: "confirm-harmless-action",
          },
        }),
      });
      const classified = captured(store, {
        fetch: classifiedStub.fetch,
        stdin: JSON.stringify(classification),
      });
      await expect(
        run(["decisions", "policy", "--agent", agentId], classified.io),
      ).resolves.toBe(0);
      expect(classifiedStub.calls).toHaveLength(1);
      expect(classifiedStub.calls[0]?.input).toEqual(classification);
      expect(parseOut(classified.read().stdout)).toMatchObject({
        status: "configured",
        classified: {
          handle: "handle-1",
          job_id: "job-1",
          action_id: "confirm-harmless-action",
        },
      });

      const missingActionId = agentStub();
      const missing = captured(store, {
        fetch: missingActionId.fetch,
        stdin: JSON.stringify({
          action: "classify",
          handle: "handle-1",
        }),
      });
      await expect(
        run(["decisions", "policy", "--agent", agentId], missing.io),
      ).resolves.toBe(2);
      expect(missingActionId.calls).toHaveLength(0);
    } finally {
      store.close();
    }
  });
});

describe("M2 decisions CLI: Overseer observes by default and delegates only once", () => {
  it("observer default lists and escalates unanswerable items without answering", async () => {
    const store = storeWith();
    try {
      const stub = agentStub({
        handler: () => ({
          decisions: [
            pending({ answerable: false, title: "Outside scope?" }),
            pending({
              handle: "handle-2",
              answerable: true,
              title: "Inside scope?",
            }),
          ],
          receipts: [],
        }),
      });
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(
          ["decisions", "overseer", "--agent", agentId, "--job", "job-1"],
          out.io,
        ),
      ).resolves.toBe(0);
      expect(stub.calls).toHaveLength(1);
      expect(stub.calls[0]?.skill).toBe("session.decisions");
      expect(stub.calls[0]?.input).toEqual({ job_id: "job-1" });
      const output = parseOut(out.read().stdout);
      expect(output).toMatchObject({
        status: "observing",
        delegation: "observer",
        escalations: [pending({ answerable: false, title: "Outside scope?" })],
      });
      expect(stub.failures).toEqual([]);

      const implicit = captured(store, { fetch: stub.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          implicit.io,
        ),
      ).resolves.toBe(2);
      expect(stub.calls).toHaveLength(1);
      expect(implicit.read().stderr).toContain("observes by default");
    } finally {
      store.close();
    }
  });

  it("delegated answer calls pending then exactly one respond for an answerable item", async () => {
    const store = storeWith();
    try {
      const decision = pending({
        method: "select",
        options: ["alpha", "beta"],
        answerable: true,
      });
      const delegatedReceipt = receipt({
        authority: "delegate",
        grant_id: "grant-1",
      });
      const stub = agentStub({
        handler: (call) =>
          call.skill === "session.decisions"
            ? { decisions: [decision], receipts: [] }
            : { receipt: delegatedReceipt },
      });
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"choice","value":"alpha"}',
          ],
          out.io,
        ),
      ).resolves.toBe(0);
      expect(stub.calls.map((call) => call.skill)).toEqual([
        "session.decisions",
        "session.decision.respond",
      ]);
      expect(stub.calls[0]?.input).toEqual({ job_id: "job-1" });
      expect(stub.calls[1]?.input).toEqual({
        handle: "handle-1",
        answer: { kind: "choice", value: "alpha" },
        job_id: "job-1",
      });
      expect(stub.failures).toEqual([]);
      expect(parseOut(out.read().stdout)).toMatchObject({
        status: "resolved",
        receipt: { authority: "delegate", grant_id: "grant-1" },
      });
    } finally {
      store.close();
    }
  });

  it("escalates owner or authority-less decisions in --delegate before any write while answer still works", async () => {
    const store = storeWith();
    try {
      const ownerDecision = agentStub({
        handler: () => ({
          decisions: [pending({ authority: "owner", answerable: true })],
          receipts: [],
        }),
      });
      const owned = captured(store, { fetch: ownerDecision.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          owned.io,
        ),
      ).resolves.toBe(3);
      expect(ownerDecision.calls.map((call) => call.skill)).toEqual([
        "session.decisions",
      ]);
      expect(parseOut(owned.read().stdout)).toMatchObject({
        status: "escalated",
        decision: { authority: "owner" },
      });
      expect(owned.read().stdout).not.toContain("resolved");

      const withoutAuthority = pending({ answerable: true });
      delete (withoutAuthority as { authority?: unknown }).authority;
      const missingDecision = agentStub({
        handler: () => ({ decisions: [withoutAuthority], receipts: [] }),
      });
      const missing = captured(store, { fetch: missingDecision.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          missing.io,
        ),
      ).resolves.toBe(3);
      expect(missingDecision.calls.map((call) => call.skill)).toEqual([
        "session.decisions",
      ]);
      expect(parseOut(missing.read().stdout)).toMatchObject({
        status: "escalated",
      });

      const ownerAnswer = agentStub({
        handler: () => ({ receipt: receipt({ authority: "owner" }) }),
      });
      const answered = captured(store, { fetch: ownerAnswer.fetch });
      await expect(
        run(
          [
            "decisions",
            "answer",
            "--agent",
            agentId,
            "--handle",
            "handle-1",
            "--job",
            "job-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          answered.io,
        ),
      ).resolves.toBe(0);
      expect(ownerAnswer.calls.map((call) => call.skill)).toEqual([
        "session.decision.respond",
      ]);
      expect(parseOut(answered.read().stdout)).toMatchObject({
        status: "resolved",
        receipt: { authority: "owner" },
      });
    } finally {
      store.close();
    }
  });

  it("escalates unanswerable or mismatched answers with zero respond calls", async () => {
    const store = storeWith();
    try {
      const outOfScope = agentStub({
        handler: () => ({
          decisions: [pending({ answerable: false })],
          receipts: [],
        }),
      });
      const out = captured(store, { fetch: outOfScope.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          out.io,
        ),
      ).resolves.toBe(3);
      expect(outOfScope.calls.map((call) => call.skill)).toEqual([
        "session.decisions",
      ]);
      expect(parseOut(out.read().stdout)).toMatchObject({
        status: "escalated",
        decision: { answerable: false },
      });

      const mismatch = agentStub({
        handler: () => ({
          decisions: [
            pending({
              method: "select",
              options: ["alpha"],
              answerable: true,
            }),
          ],
          receipts: [],
        }),
      });
      const wrong = captured(store, { fetch: mismatch.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"choice","value":"beta"}',
          ],
          wrong.io,
        ),
      ).resolves.toBe(3);
      expect(mismatch.calls.map((call) => call.skill)).toEqual([
        "session.decisions",
      ]);
      expect(parseOut(wrong.read().stdout)).toMatchObject({
        status: "escalated",
      });
    } finally {
      store.close();
    }
  });

  it("surfaces an agent denial of a delegated answer without a second write", async () => {
    const store = storeWith();
    try {
      const stub = agentStub({
        handler: (call) =>
          call.skill === "session.decisions"
            ? { decisions: [pending()], receipts: [] }
            : {
                rpcError: {
                  code: -32100,
                  message: "no applicable owner grant delegates this answer",
                },
              },
      });
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          out.io,
        ),
      ).resolves.toBe(3);
      expect(stub.calls.map((call) => call.skill)).toEqual([
        "session.decisions",
        "session.decision.respond",
      ]);
      expect(parseOut(out.read().stdout)).toMatchObject({
        status: "escalated",
        code: -32100,
      });
    } finally {
      store.close();
    }
  });

  it("surfaces write_uncertain once and exposes no grant management or force flag in overseer", async () => {
    const store = storeWith();
    try {
      const stub = agentStub({
        handler: (call) =>
          call.skill === "session.decisions"
            ? { decisions: [pending()], receipts: [] }
            : { receipt: receipt({ outcome: "write_uncertain" }) },
      });
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          out.io,
        ),
      ).resolves.toBe(4);
      expect(stub.calls.map((call) => call.skill)).toEqual([
        "session.decisions",
        "session.decision.respond",
      ]);
      expect(parseOut(out.read().stdout)).toMatchObject({
        status: "unknown_write",
        receipt: { outcome: "write_uncertain" },
      });

      const forcedStub = agentStub();
      const forced = captured(store, { fetch: forcedStub.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--force",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          forced.io,
        ),
      ).resolves.toBe(2);
      expect(forcedStub.calls).toHaveLength(0);

      const policyStub = agentStub();
      const denied = captured(store, { fetch: policyStub.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--grant",
            '{"delegate_id":"x"}',
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          denied.io,
        ),
      ).resolves.toBe(2);
      expect(policyStub.calls).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it("escalates a listing authorization refusal during delegated answering with zero respond calls", async () => {
    const store = storeWith();
    try {
      const stub = agentStub({
        handler: (call) =>
          call.skill === "session.decisions"
            ? {
                rpcError: {
                  code: -32100,
                  message:
                    "session.decisions refused: the caller is neither the paired owner nor an explicitly configured observer for this job",
                },
              }
            : { receipt: receipt() },
      });
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          out.io,
        ),
      ).resolves.toBe(3);
      expect(stub.calls.map((call) => call.skill)).toEqual([
        "session.decisions",
      ]);
      expect(parseOut(out.read().stdout)).toMatchObject({
        status: "escalated",
        code: -32100,
      });
    } finally {
      store.close();
    }
  });

  it("reconciles a lost acknowledgement with one read-only receipt lookup and no second submission", async () => {
    const store = storeWith();
    try {
      let committed = false;
      const stub = agentStub({
        handler: (call) => {
          if (call.skill === "session.decision.respond") {
            committed = true;
            return { dropReply: true };
          }
          return {
            decisions: [],
            receipts: committed
              ? [receipt({ handle: "handle-1", outcome: "answered" })]
              : [],
          };
        },
      });
      const out = captured(store, { fetch: stub.fetch });
      await expect(
        run(
          [
            "decisions",
            "answer",
            "--agent",
            agentId,
            "--handle",
            "handle-1",
            "--job",
            "job-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          out.io,
        ),
      ).resolves.toBe(0);
      expect(stub.calls.map((call) => call.skill)).toEqual([
        "session.decision.respond",
        "session.decisions",
      ]);
      expect(
        stub.calls.filter((call) => call.skill === "session.decision.respond"),
      ).toHaveLength(1);
      expect(stub.calls[1]?.input).toEqual({ job_id: "job-1" });
      expect(parseOut(out.read().stdout)).toMatchObject({
        status: "resolved",
        reconciled: true,
        receipt: { handle: "handle-1", outcome: "answered" },
      });

      // A committed write whose reply is lost in delegated answering also
      // reconciles from one receipt read, never a second submission.
      let delegateCommitted = false;
      const delegated = agentStub({
        handler: (call) => {
          if (call.skill === "session.decisions") {
            return {
              decisions: delegateCommitted ? [] : [pending()],
              receipts: delegateCommitted
                ? [receipt({ authority: "delegate", grant_id: "grant-1" })]
                : [],
            };
          }
          delegateCommitted = true;
          return { dropReply: true };
        },
      });
      const second = captured(store, { fetch: delegated.fetch });
      await expect(
        run(
          [
            "decisions",
            "overseer",
            "--agent",
            agentId,
            "--delegate",
            "--job",
            "job-1",
            "--handle",
            "handle-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          second.io,
        ),
      ).resolves.toBe(0);
      expect(delegated.calls.map((call) => call.skill)).toEqual([
        "session.decisions",
        "session.decision.respond",
        "session.decisions",
      ]);
      expect(
        delegated.calls.filter(
          (call) => call.skill === "session.decision.respond",
        ),
      ).toHaveLength(1);
      expect(parseOut(second.read().stdout)).toMatchObject({
        status: "resolved",
        reconciled: true,
        receipt: { outcome: "answered" },
      });

      // No receipt: never infer that the write lost or won; report unknown.
      const missing = agentStub({
        handler: (call) =>
          call.skill === "session.decision.respond"
            ? { dropReply: true }
            : { decisions: [pending()], receipts: [] },
      });
      const third = captured(store, { fetch: missing.fetch });
      await expect(
        run(
          [
            "decisions",
            "answer",
            "--agent",
            agentId,
            "--handle",
            "handle-1",
            "--job",
            "job-1",
            "--answer",
            '{"kind":"confirm","value":true}',
          ],
          third.io,
        ),
      ).resolves.toBe(4);
      expect(missing.calls.map((call) => call.skill)).toEqual([
        "session.decision.respond",
        "session.decisions",
      ]);
      expect(parseOut(third.read().stdout)).toMatchObject({
        status: "unknown_write",
      });
    } finally {
      store.close();
    }
  });
});
