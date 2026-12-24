// SPDX-License-Identifier: GPL-3.0-or-later

// M1.3 slice 2 (ADR 0024): the daemon-side session.presence lease table.
//
// These tests pin the accepted registration contract: a volatile in-memory
// lease per session id, 45 s monotonic expiry, bounded registrations (never
// evicting a live session), clean unregister, stale-instance protection and
// daemon restart. The wire boundary is exercised through the REAL signed A2A
// path: only an actual loopback connection authenticated as the agent's own
// local swarm identity may call the skill; paired control credentials,
// non-loopback callers, other swarm peer ids and an absent transport are
// refused. The skill is local-only and must never be advertised in the card
// or mDNS caps (servedSkills). No filtering of intercom/jobs is implemented
// by this slice.

import { mkdtemp, rm } from "node:fs/promises";
import { request } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createAgentServer,
  createSkillRegistry,
  isLoopbackRemoteAddress,
  servedSkills,
  SessionPresence,
  signedHeaders,
  SKILL_CLASSIFICATION,
} from "../src/index.js";

const KEY = Buffer.from("pi-mesh-vector-key-0123456789abc");
const WRONG_KEY = Buffer.from("pi-mesh-vector-key-9876543210abcd");
const CONTROL_KEY = Buffer.alloc(32, 7);

const LOCAL_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const CONTROL_ID = "33333333-3333-4333-8333-333333333333";
const S1 = "123e4567-e89b-42d3-a456-426614174001";
const S2 = "123e4567-e89b-42d3-a456-426614174002";
const S3 = "123e4567-e89b-42d3-a456-426614174003";

const serverIdentity = { peerId: LOCAL_ID, name: "presence-server" };
const localSigner = { key: KEY, identity: serverIdentity };
const otherSwarmSigner = {
  key: KEY,
  identity: { peerId: OTHER_ID, name: "other-swarm" },
};
const controlSigner = {
  key: CONTROL_KEY,
  identity: { peerId: CONTROL_ID, name: "paired-control" },
};
const wrongKeySigner = {
  key: WRONG_KEY,
  identity: serverIdentity,
};

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

type RpcResult = {
  result?: {
    message?: { parts?: { data?: { result?: unknown } }[] };
  };
  error?: { code?: number; message?: string };
};

function messageFor(skill: string, input: Record<string, unknown>) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "message/send",
    params: {
      message: {
        messageId: "presence-message",
        role: "ROLE_USER",
        parts: [{ data: { skill, input } }],
      },
    },
  };
}

type Signer = {
  key: Uint8Array;
  identity: { peerId: string; name: string };
};

async function rpc(
  port: number,
  signer: Signer,
  skill: string,
  input: Record<string, unknown>,
  options: {
    host?: string;
    headers?: Record<string, string>;
    unsigned?: boolean;
  } = {},
): Promise<RpcResult> {
  const text = JSON.stringify(messageFor(skill, input));
  const authHeaders = options.unsigned
    ? {}
    : signedHeaders(signer.key, signer.identity, {
        method: "POST",
        path: "/",
        body: text,
        recipientPeerId: LOCAL_ID,
      });
  const response = await new Promise<{ status: number; body: string }>(
    (resolve, reject) => {
      const client = request(
        {
          host: options.host ?? "127.0.0.1",
          port,
          method: "POST",
          path: "/",
          headers: {
            "A2A-Version": "1.0",
            "content-type": "application/json",
            ...authHeaders,
            ...options.headers,
          },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (body += chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
        },
      );
      client.on("error", reject);
      client.end(text);
    },
  );
  if (response.status !== 200) {
    throw new Error(`HTTP ${response.status}: ${response.body}`);
  }
  return JSON.parse(response.body) as RpcResult;
}

function presenceResult(response: RpcResult): unknown {
  return response.result?.message?.parts?.[0]?.data?.result;
}

function presenceInput(
  action: string,
  sessionId: string,
  instanceId: string,
): Record<string, unknown> {
  return { action, session_id: sessionId, instance_id: instanceId };
}

async function startServer(
  options: {
    presence?: SessionPresence;
    host?: string;
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "pi-mesh-presence-"));
  temporaryDirectories.push(root);
  const server = createAgentServer({
    host: options.host ?? "127.0.0.1",
    port: 0,
    swarmKey: KEY,
    identity: serverIdentity,
    sessionsRoot: root,
    runsTmp: root,
    ...(options.presence === undefined ? {} : { presence: options.presence }),
    controlCredentials: [
      {
        controlId: CONTROL_ID,
        credential: CONTROL_KEY.toString("base64"),
        pairedAt: new Date().toISOString(),
      },
    ],
  });
  const address = await server.start();
  return {
    port: address.port,
    root,
    stop: () => server.stop(),
  };
}

function nonLoopbackIPv4(): string | undefined {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === "IPv4" && !entry.internal) return entry.address;
    }
  }
  return undefined;
}

describe("session presence lease store (deterministic clock)", () => {
  it("registers, renews, withdraws cleanly and permits a fresh registration", () => {
    let now = 10;
    const presence = new SessionPresence({ now: () => now });

    expect(presence.register(S1, "instance-a")).toEqual({ active: true });
    expect(presence.renew(S1, "instance-a")).toEqual({ active: true });
    expect(presence.withdraw(S1, "instance-a")).toEqual({ active: false });
    // Clean unregister removes the lease: renew is inactive, register works.
    expect(presence.renew(S1, "instance-a")).toEqual({ active: false });
    expect(presence.register(S1, "instance-a")).toEqual({ active: true });
    now = 20;
    expect(presence.renew(S1, "instance-a")).toEqual({ active: true });
  });

  it("expires at exactly 45 seconds on the injected monotonic clock, not wall time", () => {
    let now = 0;
    const presence = new SessionPresence({ now: () => now });

    expect(presence.register(S1, "instance-a")).toEqual({ active: true });
    now = 44_999;
    expect(presence.renew(S1, "instance-a")).toEqual({ active: true });
    // Renewal moved expiry to 44_999 + 45_000 = 89_999.
    now = 89_998;
    expect(presence.renew(S1, "instance-a")).toEqual({ active: true });
    // Last renewal was at 89_998, so expiry is 134_998.
    now = 134_997;
    expect(presence.renew(S1, "instance-a")).toEqual({ active: true });
    now = 179_997;
    // Exactly 45_000 ms after the renewal at 134_997: expired, not active.
    expect(presence.renew(S1, "instance-a")).toEqual({ active: false });
    // Registering again after expiry succeeds with the new expiry.
    expect(presence.register(S1, "instance-a")).toEqual({ active: true });
    now = 224_997;
    expect(presence.renew(S1, "instance-a")).toEqual({ active: false });
  });

  it("a missing renew is inactive and a client may register again", () => {
    const presence = new SessionPresence({ now: () => 0 });
    expect(presence.renew(S1, "instance-a")).toEqual({ active: false });
    expect(presence.register(S1, "instance-a")).toEqual({ active: true });
    expect(presence.renew(S1, "instance-a")).toEqual({ active: true });
  });

  it("refuses excess registrations at the bound without evicting live sessions", () => {
    let now = 0;
    const presence = new SessionPresence({
      now: () => now,
      maxLeases: 2,
    });

    expect(presence.register(S1, "instance-a")).toEqual({ active: true });
    expect(presence.register(S2, "instance-b")).toEqual({ active: true });
    expect(presence.register(S3, "instance-c")).toEqual({ active: false });
    // Neither live lease was displaced by the refused registration.
    expect(presence.renew(S1, "instance-a")).toEqual({ active: true });
    expect(presence.renew(S2, "instance-b")).toEqual({ active: true });
    // Withdrawing one frees capacity for a new registration.
    expect(presence.withdraw(S1, "instance-a")).toEqual({ active: false });
    expect(presence.register(S3, "instance-c")).toEqual({ active: true });
    // An expired entry is pruned before the bound is applied.
    now = 45_000;
    expect(presence.register(S1, "instance-d")).toEqual({ active: true });
  });

  it("different active instance cannot be displaced; stale renew/withdraw leave replacement untouched", () => {
    let now = 0;
    const presence = new SessionPresence({ now: () => now });

    expect(presence.register(S1, "instance-a")).toEqual({ active: true });
    expect(presence.register(S1, "instance-b")).toEqual({ active: false });
    expect(presence.renew(S1, "instance-b")).toEqual({ active: false });
    expect(presence.withdraw(S1, "instance-b")).toEqual({ active: false });
    expect(presence.renew(S1, "instance-a")).toEqual({ active: true });

    // Replace through clean withdrawal and expiry.
    expect(presence.withdraw(S1, "instance-a")).toEqual({ active: false });
    expect(presence.register(S1, "instance-b")).toEqual({ active: true });
    expect(presence.renew(S1, "instance-a")).toEqual({ active: false });
    expect(presence.withdraw(S1, "instance-a")).toEqual({ active: false });
    expect(presence.renew(S1, "instance-b")).toEqual({ active: true });

    now = 45_000;
    expect(presence.renew(S1, "instance-b")).toEqual({ active: false });
    expect(presence.register(S1, "instance-c")).toEqual({ active: true });
    expect(presence.renew(S1, "instance-b")).toEqual({ active: false });
    expect(presence.withdraw(S1, "instance-b")).toEqual({ active: false });
    expect(presence.renew(S1, "instance-c")).toEqual({ active: true });
  });

  it("a new store (daemon restart) is empty and renews inactive", () => {
    const first = new SessionPresence({ now: () => 0 });
    expect(first.register(S1, "instance-a")).toEqual({ active: true });
    const restarted = new SessionPresence({ now: () => 0 });
    expect(restarted.renew(S1, "instance-a")).toEqual({ active: false });
    expect(restarted.register(S1, "instance-a")).toEqual({ active: true });
  });
});

describe("session.presence real signed local boundary", () => {
  it("accepts the local swarm identity over loopback and is not advertised", async () => {
    const server = await startServer();
    try {
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("register", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: true });
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("renew", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: true });
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("withdraw", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: false });
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("renew", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: false });

      // Local-only classification: never in servedSkills (card and mDNS caps).
      expect(SKILL_CLASSIFICATION["session.presence"].localOnly).toBe(true);
      expect(servedSkills(true, true, true, true, true)).not.toContain(
        "session.presence",
      );
      const card = (await (
        await fetch(
          `http://127.0.0.1:${server.port}/.well-known/agent-card.json`,
        )
      ).json()) as { skills: { id: string }[] };
      expect(card.skills.map((skill) => skill.id)).not.toContain(
        "session.presence",
      );
    } finally {
      await server.stop();
    }
  });

  it("refuses a paired control credential over loopback with -32100 and changes nothing", async () => {
    const presence = new SessionPresence({ now: () => 0 });
    const server = await startServer({ presence });
    try {
      const denied = await rpc(
        server.port,
        controlSigner,
        "session.presence",
        presenceInput("register", S1, "instance-a"),
      );
      expect(denied.error?.code).toBe(-32100);
      expect(denied.error?.message).toMatch(
        /local swarm identity over loopback/,
      );
      expect(presence.renew(S1, "instance-a")).toEqual({ active: false });
    } finally {
      await server.stop();
    }
  });

  it("refuses another swarm peer id over loopback, a wrong key and an unsigned request", async () => {
    const presence = new SessionPresence({ now: () => 0 });
    const server = await startServer({ presence });
    try {
      const otherPeer = await rpc(
        server.port,
        otherSwarmSigner,
        "session.presence",
        presenceInput("register", S1, "instance-a"),
      );
      expect(otherPeer.error?.code).toBe(-32100);

      const wrongKey = await rpc(
        server.port,
        wrongKeySigner,
        "session.presence",
        presenceInput("register", S1, "instance-a"),
      );
      expect(wrongKey.error?.code).toBe(-32100);

      const unsigned = await rpc(
        server.port,
        localSigner,
        "session.presence",
        presenceInput("register", S1, "instance-a"),
        { unsigned: true },
      );
      expect(unsigned.error?.code).toBe(-32100);

      expect(presence.renew(S1, "instance-a")).toEqual({ active: false });
    } finally {
      await server.stop();
    }
  });

  it("refuses an absent transport (direct registry call) with -32100", async () => {
    const presence = new SessionPresence({ now: () => 0 });
    const registry = createSkillRegistry({ presence });
    await expect(
      registry.invoke("session.presence", presenceInput("register", S1, "a")),
    ).rejects.toMatchObject({ code: -32100 });
    expect(presence.renew(S1, "a")).toEqual({ active: false });
  });

  it("refuses a non-loopback connection even when signed as the local swarm identity", async () => {
    const remoteAddress = nonLoopbackIPv4();
    // The predicate always refuses non-loopback and absent addresses; this is
    // the same check the server applies to the actual socket remote address.
    expect(isLoopbackRemoteAddress("192.0.2.10")).toBe(false);
    expect(isLoopbackRemoteAddress("::ffff:192.0.2.10")).toBe(false);
    expect(isLoopbackRemoteAddress(undefined)).toBe(false);
    expect(isLoopbackRemoteAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackRemoteAddress("::1")).toBe(true);

    const presence = new SessionPresence({ now: () => 0 });
    const server = await startServer({ presence, host: "0.0.0.0" });
    try {
      if (remoteAddress !== undefined) {
        const denied = await rpc(
          server.port,
          localSigner,
          "session.presence",
          presenceInput("register", S1, "instance-a"),
          {
            host: remoteAddress,
            // A forged forwarding header must not make a remote request local.
            headers: { "x-forwarded-for": "127.0.0.1" },
          },
        );
        expect(denied.error?.code).toBe(-32100);
        expect(presence.renew(S1, "instance-a")).toEqual({ active: false });
      }
    } finally {
      await server.stop();
    }
  });

  it("the local loopback request is still accepted on a 0.0.0.0 listener", async () => {
    const presence = new SessionPresence({ now: () => 0 });
    const server = await startServer({ presence, host: "0.0.0.0" });
    try {
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("register", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: true });
    } finally {
      await server.stop();
    }
  });

  it("refuses malformed input with -32602 before creating a lease", async () => {
    const presence = new SessionPresence({ now: () => 0 });
    const server = await startServer({ presence });
    try {
      const cases: Record<string, unknown>[] = [
        { action: "bogus", session_id: S1, instance_id: "a" },
        { action: "register", session_id: "", instance_id: "a" },
        { action: "register", session_id: S1, instance_id: "   " },
        { action: "register", session_id: S1 },
        {
          action: "register",
          session_id: S1,
          instance_id: "a",
          extra: true,
        },
        // Underscore-prefixed wire extras are refused before trusted metadata
        // is injected; only the server may add its own markers.
        {
          action: "register",
          session_id: S1,
          instance_id: "a",
          _unexpected: true,
        },
        {
          action: "register",
          session_id: S1,
          instance_id: "a",
          _presenceLocal: true,
        },
        {
          action: "register",
          session_id: S1,
          instance_id: "a",
          _peerId: "11111111-1111-4111-8111-111111111111",
        },
        {
          action: "register",
          session_id: "x".repeat(257),
          instance_id: "a",
        },
      ];
      for (const input of cases) {
        const response = await rpc(
          server.port,
          localSigner,
          "session.presence",
          input,
        );
        expect(response.error?.code, JSON.stringify(input)).toBe(-32602);
      }
      expect(presence.renew(S1, "a")).toEqual({ active: false });
    } finally {
      await server.stop();
    }
  });
});

describe("session.presence over the signed HTTP path (determinism, limits, races, restart)", () => {
  it("expires deterministically through the server's injected monotonic clock", async () => {
    let now = 0;
    const presence = new SessionPresence({ now: () => now });
    const server = await startServer({ presence });
    try {
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("register", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: true });
      now = 44_999;
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("renew", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: true });
      // Renewal at 44_999 extends to 89_999.
      now = 89_999;
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("renew", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: false });
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("register", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: true });
    } finally {
      await server.stop();
    }
  });

  it("stale instance protection and bounds hold over the signed path", async () => {
    let now = 0;
    const presence = new SessionPresence({ now: () => now, maxLeases: 2 });
    const server = await startServer({ presence });
    try {
      const call = async (action: string, session: string, instance: string) =>
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput(action, session, instance),
          ),
        );

      expect(await call("register", S1, "instance-a")).toEqual({
        active: true,
      });
      expect(await call("register", S1, "instance-b")).toEqual({
        active: false,
      });
      expect(await call("renew", S1, "instance-b")).toEqual({ active: false });
      expect(await call("withdraw", S1, "instance-b")).toEqual({
        active: false,
      });
      expect(await call("renew", S1, "instance-a")).toEqual({ active: true });

      expect(await call("register", S2, "instance-a")).toEqual({
        active: true,
      });
      expect(await call("register", S3, "instance-c")).toEqual({
        active: false,
      });
      expect(await call("renew", S1, "instance-a")).toEqual({ active: true });
      expect(await call("renew", S2, "instance-a")).toEqual({ active: true });

      expect(await call("withdraw", S1, "instance-a")).toEqual({
        active: false,
      });
      expect(await call("register", S3, "instance-c")).toEqual({
        active: true,
      });

      // Expire S2's lease and replace the instance without stale interference.
      now = 45_000;
      expect(await call("renew", S2, "instance-a")).toEqual({ active: false });
      expect(await call("register", S2, "instance-d")).toEqual({
        active: true,
      });
      expect(await call("withdraw", S2, "instance-a")).toEqual({
        active: false,
      });
      expect(await call("renew", S2, "instance-d")).toEqual({ active: true });
    } finally {
      await server.stop();
    }
  });

  it("concurrent registrations for one session yield exactly one active instance", async () => {
    const presence = new SessionPresence({ now: () => 0, maxLeases: 16 });
    const server = await startServer({ presence });
    try {
      const responses = await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("register", S1, `instance-${index}`),
          ),
        ),
      );
      const results = responses.map((response) => presenceResult(response)) as {
        active: boolean;
      }[];
      const active = results.filter((result) => result.active);
      expect(active).toHaveLength(1);
      expect(results.filter((result) => !result.active)).toHaveLength(11);
      const winnerIndex = results.findIndex((result) => result.active);
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("renew", S1, `instance-${winnerIndex}`),
          ),
        ),
      ).toEqual({ active: true });
      const loserIndex = winnerIndex === 0 ? 1 : 0;
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("withdraw", S1, `instance-${loserIndex}`),
          ),
        ),
      ).toEqual({ active: false });
      expect(
        presenceResult(
          await rpc(
            server.port,
            localSigner,
            "session.presence",
            presenceInput("renew", S1, `instance-${winnerIndex}`),
          ),
        ),
      ).toEqual({ active: true });
    } finally {
      await server.stop();
    }
  });

  it("daemon restart empties volatile leases: renew inactive, register again succeeds", async () => {
    const first = await startServer();
    try {
      expect(
        presenceResult(
          await rpc(
            first.port,
            localSigner,
            "session.presence",
            presenceInput("register", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: true });
    } finally {
      await first.stop();
    }

    const restarted = await startServer();
    try {
      expect(
        presenceResult(
          await rpc(
            restarted.port,
            localSigner,
            "session.presence",
            presenceInput("renew", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: false });
      expect(
        presenceResult(
          await rpc(
            restarted.port,
            localSigner,
            "session.presence",
            presenceInput("register", S1, "instance-a"),
          ),
        ),
      ).toEqual({ active: true });
    } finally {
      await restarted.stop();
    }
  });
});
