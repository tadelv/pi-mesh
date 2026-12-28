// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtemp, writeFile, mkdir } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createAgentServer,
  EXECUTION_SKILLS,
  parseSpawnPolicy,
  servedSkills,
  signedHeaders,
  SkillRegistry,
  type ControlCredential,
  type SpawnPolicy,
} from "../src/index.js";

const testIdentity = {
  peerId: "22222222-2222-4222-8222-222222222222",
  name: "test",
};
const testKey = Buffer.from("pi-mesh-vector-key-0123456789abc");
const callerIdentity = {
  // A lettered UUID, so its spellings differ by case (ADR 0034).
  peerId: "ABCDEF03-2345-4678-9ABC-DEF012345678",
  name: "caller",
};
/**
 * A UUID with hex letters in every position that has a case, so its uppercase
 * and lowercase spellings differ. A digits-only UUID (like testIdentity above)
 * spells the same either way and cannot show a case-sensitivity bug at all.
 */
const letteredId = "ABCDEF01-2345-4678-9ABC-DEF012345678";
const letteredLower = letteredId.toLowerCase();

type Signer = { key: Uint8Array; identity: { peerId: string; name: string } };

type HttpResult = {
  status: number;
  body: string;
};

function post(
  port: number,
  body: unknown,
  signer: Signer = { key: testKey, identity: callerIdentity },
): Promise<HttpResult> {
  const text = JSON.stringify(body);
  const headers = signedHeaders(signer.key, signer.identity, {
    method: "POST",
    path: "/",
    body: text,
    recipientPeerId: testIdentity.peerId,
  });
  return new Promise((resolve, reject) => {
    const client = request(
      {
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(text),
          "A2A-Version": "1.0",
          ...headers,
        },
      },
      (response) => {
        let received = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (received += chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, body: received }),
        );
      },
    );
    client.on("error", reject);
    client.end(text);
  });
}

function sendMessage(skill: string, input: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "message/send",
    params: {
      message: {
        messageId: "message-1",
        role: "ROLE_USER",
        parts: [{ data: { skill, input } }],
      },
    },
  };
}

/** A server whose registry serves `session.steer`, an execution skill. */
async function executionServer(
  policy: SpawnPolicy,
  includeSpawn = true,
  controlCredentials?: readonly ControlCredential[],
): Promise<{ port: number; calls: unknown[]; stop: () => Promise<void> }> {
  const sessionsRoot = await mkdtemp(join(tmpdir(), "pi-mesh-gate-"));
  // M8-8 run-layout fact: the gate test must prove -32102 (gate closed),
  // not -32004 (layout missing). A layout-less machine would still give
  // -32102 here because the gate fires before any requirement - but the
  // fact makes the fixture honest about what the harness proves, and keeps
  // the run-skill stubs served for the same reason the other stubs exist.
  const runsTmp = await mkdtemp(join(tmpdir(), "pi-mesh-gate-runs-"));
  await mkdir(join(runsTmp, "pi-subagents-gate", "async-subagent-runs"), {
    recursive: true,
  });
  const calls: unknown[] = [];
  const skills = new SkillRegistry();
  // Registered precisely because it is an execution skill: the gate can only
  // be exercised through a skill this agent actually serves.
  // Registered via registerExecution precisely because it is an execution
  // skill: `register` now refuses those, so an executing handler cannot be
  // served without meeting the gate.
  skills.registerExecution("session.steer", async (input) => {
    calls.push(input);
    return { accepted: true };
  });
  // Registered for the same reason, and load-bearing: this test iterates
  // EXECUTION_SKILLS, so a skill the harness forgets would answer -32004 "not
  // served" instead of -32102 "denied" and fail as a harness gap dressed up as
  // a gate failure.
  skills.registerExecution("session.set_model", async (input) => {
    calls.push(input);
    return { accepted: true };
  });
  // intercom.send is execution (ADR 0023, ADR 0008:60-62) and therefore in
  // EXECUTION_SKILLS, so the gate test covers it here with the same stub.
  // The stub returns without touching a broker: the gate fires first, and
  // this harness proves exactly that - no call may reach the handler.
  skills.registerExecution("intercom.send", async (input) => {
    calls.push(input);
    return { accepted: true };
  });
  skills.registerExecution("session.resume", async (input) => {
    calls.push(input);
    return { accepted: true };
  });
  // M8-8 run control (folded grant, run-layout fact): the one-gate test
  // iterates EXECUTION_SKILLS, so both run skills need stubs here - and the
  // run-layout fact below, or a windowed harness gap would answer -32004
  // where the test claims to prove -32102. The stubs return without
  // touching an inbox: the gate fires first, and no call may reach them.
  skills.registerExecution("run.stop", async (input) => {
    calls.push(input);
    return { accepted: true };
  });
  skills.registerExecution("run.steer", async (input) => {
    calls.push(input);
    return { accepted: true };
  });
  // ADR 0026 (M2): the decision skills are gated execution and need stubs here
  // for the same reason as every other execution skill - the gate must answer
  // -32102 before the handler runs.
  for (const skill of [
    "session.decisions",
    "session.decision.respond",
    "session.decisions.configure",
    "session.queue",
    "session.enqueue",
    "workspace.list",
    "workspace.create",
  ] as const) {
    skills.registerExecution(skill, async (input) => {
      calls.push(input);
      return { accepted: true };
    });
  }
  if (includeSpawn) {
    skills.registerExecution("process.spawn", async (input) => {
      calls.push(input);
      return { accepted: true };
    });
    skills.registerExecution("mesh.handoff", async (input) => {
      calls.push(input);
      return { accepted: true };
    });
  }
  const server = createAgentServer({
    host: "127.0.0.1",
    port: 0,
    swarmKey: testKey,
    identity: testIdentity,
    sessionsRoot,
    runsTmp,
    skillRegistry: skills,
    spawnPolicy: policy,
    ...(controlCredentials === undefined ? {} : { controlCredentials }),
  });
  const listening = await server.start();
  return { port: listening.port, calls, stop: () => server.stop() };
}

describe("spawn policy parsing", () => {
  it("denies everything when unset, empty, or only separators", () => {
    // Both arguments are passed explicitly: defaulting to the real
    // process.env would make this depend on the ambient environment, and
    // PI_MESH_ALLOW_SPAWN is exactly the variable an operator may have set.
    for (const value of [undefined, "", "   ", ",", " , "]) {
      const policy = parseSpawnPolicy(value, "");
      expect(policy.enabled).toBe(false);
      expect(policy.allows(callerIdentity.peerId)).toBe(false);
      expect(policy.allows("")).toBe(false);
    }
  });

  it("allows any identified peer for the wildcard", () => {
    const policy = parseSpawnPolicy("*", "");
    expect(policy.enabled).toBe(true);
    expect(policy.allows(callerIdentity.peerId)).toBe(true);
    expect(policy.allows("00000000-0000-4000-8000-000000000000")).toBe(true);
    // An empty identity is never a peer, so it is never authorised.
    expect(policy.allows("")).toBe(false);
  });

  it("allows exactly the listed peer ids", () => {
    const policy = parseSpawnPolicy(
      ` ${callerIdentity.peerId} , 11111111-1111-4111-8111-111111111111 `,
      "",
    );
    expect(policy.enabled).toBe(true);
    expect(policy.allows(callerIdentity.peerId)).toBe(true);
    expect(policy.allows("11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(policy.allows("44444444-4444-4444-8444-444444444444")).toBe(false);
  });

  it("ignores empty entries rather than widening the grant", () => {
    const policy = parseSpawnPolicy(`,${callerIdentity.peerId},,`, "");
    expect(policy.enabled).toBe(true);
    expect(policy.allows(callerIdentity.peerId)).toBe(true);
    expect(policy.allows("")).toBe(false);
    expect(policy.allows("44444444-4444-4444-8444-444444444444")).toBe(false);
  });

  it("treats a wildcard mixed with IDs as malformed, not as a wildcard", () => {
    // The operator who had "*" and appended a peer ID meant to narrow the
    // grant. Reading any "*" entry as a wildcard would widen it to every member
    // instead - the one direction a security control must never fail.
    for (const value of [
      `*,${callerIdentity.peerId}`,
      `${callerIdentity.peerId},*`,
      ` *, ${callerIdentity.peerId} `,
    ]) {
      const policy = parseSpawnPolicy(value, "");
      expect(policy.enabled).toBe(false);
      expect(policy.allows(callerIdentity.peerId)).toBe(false);
      expect(policy.allows("99999999-9999-4999-8999-999999999999")).toBe(false);
      expect(policy.warning).toBeDefined();
    }
  });

  it("rejects entries that cannot name a peer, rather than misreporting capability", () => {
    // A token that is not a peer ID can never match a real peer. Accepting it
    // would set `enabled` while allowing nobody, which would misreport this
    // machine's capability once M2-8 filters advertising on the gate.
    for (const value of ["true", "yes", "peer-1", "not-a-uuid"]) {
      const policy = parseSpawnPolicy(value, "");
      expect(policy.enabled).toBe(false);
      expect(policy.allows(value)).toBe(false);
      expect(policy.warning).toBeDefined();
    }
  });

  it("matches listed peer ids case-insensitively, using an id that has letters", () => {
    expect(letteredId).not.toBe(letteredLower);
    expect(parseSpawnPolicy(letteredId, "").allows(letteredLower)).toBe(true);
    expect(parseSpawnPolicy(letteredLower, "").allows(letteredId)).toBe(true);
    // Positive control: a different lettered UUID is not admitted, so the
    // assertions above are not satisfied by a policy that allows everything.
    expect(
      parseSpawnPolicy(letteredId, "").allows(letteredLower.slice(0, -1) + "9"),
    ).toBe(false);
  });

  it("denies a value containing more than one wildcard", () => {
    for (const value of ["*,*", "*,,*", "* , *"]) {
      const policy = parseSpawnPolicy(value, "");
      expect(policy.enabled).toBe(false);
      expect(policy.allows(callerIdentity.peerId)).toBe(false);
      expect(policy.warning).toBeDefined();
    }
  });

  it("reads the environment when no explicit value is given", () => {
    expect(parseSpawnPolicy(undefined, "*").enabled).toBe(true);
    expect(parseSpawnPolicy(undefined, undefined).enabled).toBe(false);
    expect(parseSpawnPolicy(undefined, "").enabled).toBe(false);
    // An explicit value wins over the environment.
    expect(parseSpawnPolicy("", "*").enabled).toBe(false);
  });
});

describe("the execution gate", () => {
  it("refuses a served execution skill when nothing is opted in", async () => {
    const server = await executionServer(
      parseSpawnPolicy(undefined, undefined),
    );
    try {
      const response = await post(server.port, sendMessage("session.steer"));
      const body = JSON.parse(response.body) as {
        error?: {
          code: number;
          message: string;
          data?: { details?: { reason?: string }[] };
        };
      };
      expect(body.error?.code).toBe(-32102);
      // A2A's ErrorInfo, which is what a peer routes on.
      expect(body.error?.data?.details?.[0]?.reason).toBe(
        "PI_MESH_SPAWN_DENIED",
      );
      expect(body.error?.message).toContain("PI_MESH_ALLOW_SPAWN");
      // The proof that the gate ran before any side effect: the handler is the
      // only thing that could have done work, and it was never entered.
      expect(server.calls).toHaveLength(0);
    } finally {
      await server.stop();
    }
  });

  it("names the refused caller when the machine opts in for other peers", async () => {
    const server = await executionServer(
      parseSpawnPolicy("11111111-1111-4111-8111-111111111111", ""),
    );
    try {
      const response = await post(server.port, sendMessage("session.steer"));
      const body = JSON.parse(response.body) as {
        error?: { code: number; message: string };
      };
      expect(body.error?.code).toBe(-32102);
      // The refused caller's only debugging handle. The refusal deliberately
      // does not list what the machine does allow, so the caller must be
      // comparable with the unit's --allow-execution list by eye.
      expect(body.error?.message).toContain(callerIdentity.peerId);
      expect(server.calls).toHaveLength(0);
    } finally {
      await server.stop();
    }
  });

  it("serves the same skill once the machine opts in", async () => {
    const server = await executionServer(parseSpawnPolicy("*", ""));
    try {
      const response = await post(server.port, sendMessage("session.steer"));
      const body = JSON.parse(response.body) as {
        result?: unknown;
        error?: unknown;
      };
      expect(body.error).toBeUndefined();
      expect(body.result).toBeDefined();
      expect(server.calls).toHaveLength(1);
    } finally {
      await server.stop();
    }
  });

  it("admits a listed peer and refuses an unlisted one", async () => {
    // The list narrows which of your own agents may execute. It is not an
    // authorisation boundary against a malicious member, who can claim any
    // peer id (ADR 0007): only the machine-wide opt-in is.
    const listed = await executionServer(
      parseSpawnPolicy(callerIdentity.peerId, ""),
    );
    try {
      const response = await post(listed.port, sendMessage("session.steer"));
      expect(JSON.parse(response.body).error).toBeUndefined();
      expect(listed.calls).toHaveLength(1);
    } finally {
      await listed.stop();
    }
    const unlisted = await executionServer(
      parseSpawnPolicy("99999999-9999-4999-8999-999999999999", ""),
    );
    try {
      const response = await post(unlisted.port, sendMessage("session.steer"));
      expect(JSON.parse(response.body).error?.code).toBe(-32102);
      expect(unlisted.calls).toHaveLength(0);
    } finally {
      await unlisted.stop();
    }
  });

  it("binds an execution grant for a paired control id to the control credential, not to a casing of its id", async () => {
    // The grant is listed with a lettered UUID; the paired credential is
    // injected in the other casing. Credential lookup compared ids
    // case-sensitively while this gate compares them case-insensitively, so a
    // swarm member claiming the other spelling was authenticated as a peer and
    // inherited a grant that was meant for the paired control alone.
    const controlKey = Buffer.alloc(32, 11);
    const server = await executionServer(
      parseSpawnPolicy(letteredId, ""),
      true,
      [
        {
          controlId: letteredId,
          credential: controlKey.toString("base64"),
          pairedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    );
    try {
      // Positive control: the paired credential in the other casing executes,
      // so the refusals below are about which key was used, not about a
      // malformed request or a gate that never opens.
      const paired = await post(
        server.port,
        sendMessage("session.steer", { message: "paired" }),
        {
          key: controlKey,
          identity: { peerId: letteredLower, name: "control" },
        },
      );
      expect(JSON.parse(paired.body).error).toBeUndefined();
      expect(server.calls).toHaveLength(1);

      for (const claimed of [letteredLower, letteredId]) {
        const swarmClaim = await post(
          server.port,
          sendMessage("session.steer", { message: "swarm claim" }),
          { key: testKey, identity: { peerId: claimed, name: "swarm-claim" } },
        );
        expect(
          JSON.parse(swarmClaim.body).error?.code,
          `swarm key must not authenticate ${claimed}`,
        ).toBe(-32100);
      }
      expect(server.calls, "no swarm claim reached the handler").toHaveLength(
        1,
      );

      // Positive control: the gate itself still refuses an unlisted peer with
      // -32102, so the refusals above are at authentication and the gate is
      // not simply closed to everything.
      const unlisted = await post(
        server.port,
        sendMessage("session.steer", { message: "unlisted" }),
      );
      expect(JSON.parse(unlisted.body).error?.code).toBe(-32102);
      expect(server.calls).toHaveLength(1);
    } finally {
      await server.stop();
    }
  });

  it("refuses an injected control id held twice in different spellings", async () => {
    // A legacy file can hold one principal twice; injected credentials come
    // from a caller that can do the same. Picking the first match would accept
    // the entry the second one retired.
    const retiredKey = Buffer.alloc(32, 12);
    const rotatedKey = Buffer.alloc(32, 13);
    const otherKey = Buffer.alloc(32, 14);
    const otherId = "11111111-1111-4111-8111-111111111111";
    const pairedAt = "2026-01-01T00:00:00.000Z";
    const server = await executionServer(parseSpawnPolicy("*", ""), true, [
      {
        controlId: letteredId,
        credential: retiredKey.toString("base64"),
        pairedAt,
      },
      {
        controlId: letteredLower,
        credential: rotatedKey.toString("base64"),
        pairedAt,
      },
      {
        controlId: otherId,
        credential: otherKey.toString("base64"),
        pairedAt,
      },
    ]);
    try {
      // Positive control: a control paired once still executes, so the
      // refusals below are about the ambiguity and nothing else.
      const paired = await post(
        server.port,
        sendMessage("session.steer", { message: "paired" }),
        { key: otherKey, identity: { peerId: otherId, name: "other" } },
      );
      expect(JSON.parse(paired.body).error).toBeUndefined();
      expect(server.calls).toHaveLength(1);

      // Each key is refused under its own entry's spelling AND the other one:
      // neither entry is usable while the id is ambiguous.
      for (const [key, own, other] of [
        [retiredKey, letteredId, letteredLower],
        [rotatedKey, letteredLower, letteredId],
      ] as const) {
        for (const claimed of [own, other]) {
          const ambiguous = await post(
            server.port,
            sendMessage("session.steer", { message: "ambiguous" }),
            { key, identity: { peerId: claimed, name: "ambiguous" } },
          );
          expect(
            JSON.parse(ambiguous.body).error?.code,
            `ambiguous id must refuse ${claimed}`,
          ).toBe(-32100);
        }
      }
      // The swarm key cannot claim the ambiguous id either: an unreviewed
      // duplicate must not downgrade to swarm authentication.
      for (const claimed of [letteredId, letteredLower]) {
        const swarmClaim = await post(
          server.port,
          sendMessage("session.steer", { message: "ambiguous swarm" }),
          { key: testKey, identity: { peerId: claimed, name: "swarm" } },
        );
        expect(
          JSON.parse(swarmClaim.body).error?.code,
          `swarm key must not claim the ambiguous id ${claimed}`,
        ).toBe(-32100);
      }
      expect(server.calls).toHaveLength(1);
    } finally {
      await server.stop();
    }
  });

  it("gates ordinary execution skills on both dispatch paths", async () => {
    // message/send and message/stream are separate routes. Delegation is
    // refused outright here; its TLS-only execution gate is tested separately.
    const server = await executionServer(
      parseSpawnPolicy(undefined, undefined),
    );
    try {
      // The code must be asserted per path, not as a set of acceptable codes:
      // an assertion that accepts either code passes even when a path has no
      // gate at all, which is exactly the bypass this test exists to catch.
      for (const skill of EXECUTION_SKILLS) {
        const expected =
          skill === "roam.delegate" ||
          skill === "roam.confirm" ||
          skill === "roam.steer"
            ? -32100
            : -32102;
        for (const method of ["message/send", "message/stream"]) {
          const request = sendMessage(skill);
          request.method = method;
          const response = await post(server.port, request);
          const code = JSON.parse(response.body).error?.code;
          expect(`${method} ${skill}: ${String(code)}`).toBe(
            `${method} ${skill}: ${expected}`,
          );
        }
      }
      expect(server.calls).toHaveLength(0);
    } finally {
      await server.stop();
    }
  });

  it("does not gate a read skill", async () => {
    const sessionsRoot = await mkdtemp(join(tmpdir(), "pi-mesh-gate-read-"));
    const directory = join(sessionsRoot, "--read--");
    await mkdir(directory);
    const id = "123e4567-e89b-42d3-a456-426614174099";
    await writeFile(
      join(directory, `${id}.jsonl`),
      `${JSON.stringify({
        type: "session",
        version: 3,
        id,
        timestamp: "2025-01-01T00:00:00.000Z",
        cwd: "/read",
      })}\n`,
    );
    const server = createAgentServer({
      host: "127.0.0.1",
      port: 0,
      swarmKey: testKey,
      identity: testIdentity,
      sessionsRoot,
      // Gate fully closed: reading must still work, because membership grants
      // reading (ADR 0008 decision 1).
      spawnPolicy: parseSpawnPolicy(undefined, undefined),
    });
    const listening = await server.start();
    try {
      const response = await post(listening.port, sendMessage("session.list"));
      const body = JSON.parse(response.body) as {
        result?: unknown;
        error?: unknown;
      };
      expect(body.error).toBeUndefined();
      expect(body.result).toBeDefined();
    } finally {
      await server.stop();
    }
  });

  it("still reports an unserved execution skill as unsupported, not denied", async () => {
    // -32102 says "this agent does it, but not for you"; -32004 says "this
    // agent does not do it at all". Reporting a spawn denial for a skill that
    // was never implemented would be a lie, and a peer routes on the code.
    //
    // The policy DENIES, which is what makes this discriminate: with the
    // served-check absent, the gate fires first and yields -32102, so a test
    // run with an allowing policy would pass either way and catch nothing.
    const server = await executionServer(
      parseSpawnPolicy(undefined, ""),
      false,
    );
    try {
      const response = await post(server.port, sendMessage("process.spawn"));
      expect(JSON.parse(response.body).error?.code).toBe(-32004);
    } finally {
      await server.stop();
    }
  });
});

describe("capability honesty and the gate", () => {
  it("does not list an execution skill the agent does not serve", () => {
    // A tripwire on the module constant, not a test of advertising: the card
    // and the mDNS caps value both derive from servedSkills(), so asserting
    // that they agree would compare a value to itself. M2-8 carries the real
    // assertion (the gate's effect on the advertised set).
    const served = servedSkills(false);
    expect(served).toHaveLength(5);
    for (const skill of [
      ...EXECUTION_SKILLS,
      "process.list",
      "process.stop",
      "session.abort",
      "session.commands",
      "session.status",
    ] as const) {
      expect(served).not.toContain(skill);
    }
    expect(servedSkills(true, true)).toHaveLength(20);
    expect(servedSkills(true, true)).toContain("process.list");
  });

  it("refuses to register an executing skill without the gate, and only that", () => {
    // Both directions are startup errors, so the invariant is enforced by the
    // type-adjacent API rather than by memory: an executing skill cannot be
    // registered ungated, and a non-executing one cannot claim the gate.
    const skills = new SkillRegistry();
    expect(() => skills.register("session.steer", async () => ({}))).toThrow(
      /register it with registerExecution/,
    );
    // Deliberately ungated (ADR 0008 decision 5), so it is not an execution
    // skill and must not be registered as one.
    expect(() =>
      skills.registerExecution("process.stop", async () => ({})),
    ).toThrow(/must use register/);
    // And the sanctioned path actually serves the skill.
    skills.registerExecution("session.steer", async () => ({ accepted: true }));
    expect(skills.has("session.steer")).toBe(true);
    skills.register("session.list", async () => ({ sessions: [] }));
    expect(skills.has("session.list")).toBe(true);
  });
});
