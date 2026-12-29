// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { RequestOptions } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkServerIdentity } from "node:tls";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  computeHandshakeHmac,
  createNonce,
  encodeTranscript,
  type RoamDelegationRequest,
} from "@pi-mesh/protocol";
import { signedHeaders } from "../src/auth.js";
import { saveControlCredential } from "../src/control-credentials.js";
import { loadRoamTlsConfig } from "../src/roam-tls.js";
import { createAgentServer, type AgentServerOptions } from "../src/server.js";
import {
  EXECUTION_SKILLS,
  servedSkills,
  SkillRegistry,
} from "../src/skills.js";
import { parseSpawnPolicy } from "../src/spawn-policy.js";
import {
  loopback,
  makeRoamPki,
  refusal,
  reserveLoopbackPort,
  tlsJson,
  writeRoamConfig,
} from "./roam-tls-fixture.js";

type Observe = NonNullable<
  NonNullable<AgentServerOptions["roamDelegation"]>["awaitOutcome"]
>;
type Place = NonNullable<AgentServerOptions["roamDelegation"]>["place"];
const identity = {
  peerId: "aaaaaaaa-1111-4111-8111-111111111111",
  name: "destination",
};
const peer = { peerId: "bbbbbbbb-1111-4111-8111-111111111111", name: "origin" };
const paired = {
  peerId: "cccccccc-1111-4111-8111-111111111111",
  name: "control",
};
const swarmKey = Buffer.alloc(32, 54);
const pairedKey = Buffer.alloc(32, 55);
const session_id = "dddddddd-1111-4111-8111-111111111111";
const newAttempt = () => ({
  delegation_id: randomUUID(),
  attempt_id: randomUUID(),
});
const accepted = (request: RoamDelegationRequest) => ({
  ...request,
  session_id,
  submission_id: "9007199254740991",
});
const unknown = {
  code: -32603,
  message: "Roam delegation acceptance is unknown; do not retry",
};
const options = {
  host: loopback,
  port: 0,
  swarmKey,
  identity,
  spawnPolicy: parseSpawnPolicy(peer.peerId, ""),
};
const controlCredential = {
  controlId: paired.peerId,
  credential: pairedKey.toString("base64"),
  pairedAt: "2026-01-01T00:00:00Z",
};

let dir: string;
let pki: Awaited<ReturnType<typeof makeRoamPki>>;
const servers = new Set<ReturnType<typeof createAgentServer>>();
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "m72-delegation-"));
  pki = await makeRoamPki(dir);
});
afterEach(async () => {
  await Promise.all([...servers].map((server) => server.stop()));
  servers.clear();
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

function credentials(
  leaf: "client" | "terminal" | "unmapped" = "client",
): RequestOptions {
  return {
    ca: pki.ca,
    cert: pki[leaf].cert,
    key: pki[leaf].key,
    checkServerIdentity: (host, certificate) =>
      checkServerIdentity(host, certificate) ??
      (certificate.fingerprint256 !== pki.agent.fingerprint256
        ? new Error("Wrong server pin")
        : undefined),
  };
}

async function start(
  place?: Place,
  settings: Pick<
    AgentServerOptions,
    "spawnPolicy" | "controlCredentialsPath"
  > = {},
  readOutcome?: NonNullable<
    AgentServerOptions["roamDelegation"]
  >["readOutcome"],
  controls?: NonNullable<AgentServerOptions["roamDelegation"]>["controls"],
  confirm?: NonNullable<AgentServerOptions["roamDelegation"]>["confirm"],
  readPending?: NonNullable<
    AgentServerOptions["roamDelegation"]
  >["readPending"],
  awaitOutcome?: Observe,
  readReview?: NonNullable<AgentServerOptions["roamDelegation"]>["readReview"],
) {
  // Hold all three ports concurrently so fixture configs cannot collide.
  const held = await Promise.all(
    Array.from({ length: 3 }, reserveLoopbackPort),
  );
  const [relay, observer, delegation] = held.map(({ port }) => port) as [
    number,
    number,
    number,
  ];
  const configs = await Promise.all(
    [relay, observer, delegation].map(async (port) =>
      loadRoamTlsConfig(
        await writeRoamConfig(
          dir,
          "agent",
          {
            listen: { host: loopback, port },
            peers: [
              {
                id: peer.peerId,
                host: loopback,
                port: relay,
                fingerprint256: pki.client.fingerprint256,
              },
              {
                id: paired.peerId,
                host: loopback,
                port: observer,
                fingerprint256: pki.terminal.fingerprint256,
              },
            ],
          },
          `listener-${port}.json`,
        ),
      ),
    ),
  ).finally(() => Promise.all(held.map(({ close }) => close())));
  const server = createAgentServer({
    ...options,
    ...(settings.controlCredentialsPath === undefined
      ? { controlCredentials: [controlCredential] }
      : {}),
    ...settings,
    sessionsRoot: dir,
    runsTmp: dir,
    roamTls: configs[0]!,
    roamObserverTls: configs[1]!,
    ...(place && {
      roamDelegation: {
        tls: configs[2]!,
        place,
        ...(readOutcome ? { readOutcome } : {}),
        ...(controls ? { controls } : {}),
        ...(confirm ? { confirm } : {}),
        ...(readPending ? { readPending } : {}),
        ...(awaitOutcome ? { awaitOutcome } : {}),
        ...(readReview ? { readReview } : {}),
      },
    }),
  });
  servers.add(server);
  const { port: ordinary } = await server.start();
  return { ordinary, relay, observer, delegation, server };
}

function wire(
  input: unknown,
  skill = "roam.delegate",
  method = "message/send",
) {
  return {
    jsonrpc: "2.0",
    id: randomUUID(),
    method,
    params: {
      message: {
        messageId: randomUUID(),
        role: "ROLE_USER",
        parts: [{ data: { skill, input } }],
      },
    },
  };
}

function headers(body: unknown, who = peer, key = swarmKey) {
  return {
    "A2A-Version": "1.0",
    ...signedHeaders(key, who, {
      method: "POST",
      path: "/",
      body: JSON.stringify(body),
      recipientPeerId: identity.peerId,
    }),
  };
}

async function plain(
  port: number,
  path: string,
  value: unknown,
  proof?: Record<string, string>,
) {
  const response = await fetch(`http://${loopback}:${port}${path}`, {
    method: "POST",
    body: JSON.stringify(value),
    signal: AbortSignal.timeout(1500),
    ...(proof && { headers: proof }),
  });
  return { status: response.status, body: (await response.json()) as unknown };
}

const unauthorized = { error: { code: -32100 } };
const receipt = (request: RoamDelegationRequest) => ({
  jsonrpc: "2.0",
  id: expect.any(String),
  result: {
    message: {
      messageId: expect.any(String),
      role: "ROLE_AGENT",
      parts: [{ data: { result: accepted(request) } }],
    },
  },
});

function rpc(
  port: number,
  body: unknown,
  proof: Record<string, string> = headers(body),
  tls = credentials(),
) {
  return tlsJson(port, tls, "/", body, proof);
}

async function hello(
  send: (
    path: string,
    body: unknown,
  ) => Promise<{ status: number; body: unknown }>,
) {
  const clientNonce = createNonce();
  const response = await send("/handshake", {
    peer_id: peer.peerId,
    nonce: clientNonce,
  });
  expect(response.status, "positive hello on an approved profile").toBe(200);
  const challenge = response.body as {
    peer_id: string;
    nonce: string;
    hmac: string;
  };
  expect(challenge.peer_id, "server identifies the intended agent").toBe(
    identity.peerId,
  );
  const hmac = computeHandshakeHmac(
    swarmKey,
    encodeTranscript({
      clientPeerId: peer.peerId,
      clientNonce,
      serverPeerId: identity.peerId,
      serverNonce: challenge.nonce,
    }),
  );
  expect(
    challenge.hmac,
    "server proves the swarm key at the pinned endpoint",
  ).toBe(hmac);
  return { peer_id: peer.peerId, nonce: challenge.nonce, hmac };
}

it("M72 default-off: ordinary, relay and observer stay restricted without an injected adapter", async () => {
  const ports = await start();
  const plainRead = wire({}, "session.list");
  expect(
    (await plain(ports.ordinary, "/", plainRead, headers(plainRead))).body,
    "ordinary positive control",
  ).toHaveProperty("result");
  for (const [label, port] of [
    ["relay", ports.relay],
    ["observer", ports.observer],
  ] as const) {
    const send = (path: string, body: unknown) =>
      tlsJson(port, credentials(), path, body);
    expect(
      await send("/handshake/verify", await hello(send)),
      `${label} TLS positive control`,
    ).toEqual({ status: 200, body: { ok: true } });
    expect(
      (await rpc(port, wire(newAttempt()))).body,
      `${label} has no default delegation`,
    ).toMatchObject(unauthorized);
  }
  const request = wire(newAttempt());
  expect(
    (await plain(ports.ordinary, "/", request, headers(request))).body,
    "loopback has no default delegation",
  ).toMatchObject(unauthorized);
  expect(
    await refusal(rpc(ports.delegation, request)),
    "absent delegation listener",
  ).toMatchObject({ code: "ECONNREFUSED" });
});

it("M72 exact-profile: real pinned mTLS, same-binding handshake and only delegation RPC", async () => {
  const place = vi.fn<Place>(async (_id, request, recheck) => {
    recheck();
    return accepted(request);
  });
  const ports = await start(place);
  expect(
    new Set([ports.ordinary, ports.relay, ports.observer, ports.delegation])
      .size,
    "distinct bound ports",
  ).toBe(4);
  const sendTls = (port: number) => (path: string, body: unknown) =>
    tlsJson(port, credentials(), path, body);
  const delegate = sendTls(ports.delegation);
  for (const [label, other] of [
    [
      "ordinary",
      (path: string, body: unknown) => plain(ports.ordinary, path, body),
    ],
    ["relay", sendTls(ports.relay)],
    ["observer", sendTls(ports.observer)],
  ] as const) {
    for (const [fromName, toName, from, to] of [
      ["delegation", label, delegate, other],
      [label, "delegation", other, delegate],
    ] as const) {
      const proof = await hello(from);
      expect(
        await to("/handshake/verify", proof),
        `handshake isolation: ${fromName} -> ${toName}`,
      ).toMatchObject({ status: 401, body: { error: "invalid_proof" } });
      expect(
        await from("/handshake/verify", proof),
        `same-binding verify after refusal (${fromName})`,
      ).toEqual({ status: 200, body: { ok: true } });
    }
  }
  const tuple = newAttempt();
  const body = wire(tuple);
  const proof = headers(body);
  for (const [label, call] of [
    [
      "ordinary loopback",
      () => plain(ports.ordinary, "/", body, headers(body)),
    ],
    ["relay", () => rpc(ports.relay, body)],
    ["observer", () => rpc(ports.observer, body)],
    ["no swarm proof", () => rpc(ports.delegation, body, {})],
    [
      "pinned leaf cannot claim a different peer",
      () => rpc(ports.delegation, body, headers(body, identity)),
    ],
    [
      "paired credential is refused even with a matching pinned leaf",
      () =>
        rpc(
          ports.delegation,
          body,
          headers(body, paired, pairedKey),
          credentials("terminal"),
        ),
    ],
  ] as const) {
    expect((await call()).body, label).toMatchObject(unauthorized);
  }
  for (const [skill, method] of [
    ["intercom.list", "message/send"],
    ["intercom.send", "message/send"],
    ["roam.observe", "message/send"],
    ["roam.report", "message/send"],
    ["session.presence", "message/send"],
    ["session.list", "message/send"],
    ["roam.delegate", "message/stream"],
    ["roam.delegate", "tasks/get"],
    ["roam.delegate", "tasks/cancel"],
    ["roam.delegate", "roam.delegate"],
  ] as const) {
    expect(
      (await rpc(ports.delegation, wire({}, skill, method))).body,
      `delegation refuses ${method} ${skill}`,
    ).toMatchObject(unauthorized);
  }
  expect(
    (
      await tlsJson(
        ports.delegation,
        credentials(),
        "/.well-known/agent-card.json",
      )
    ).status,
    "no card on delegation binding",
  ).toBe(404);
  expect(
    (await tlsJson(ports.delegation, credentials(), "/alias", body)).status,
    "no alias route",
  ).toBe(404);
  expect(
    (await tlsJson(ports.delegation, credentials("unmapped"), "/", body, proof))
      .status,
    "CA-valid but unpinned leaf refused",
  ).toBe(403);
  expect(
    await refusal(rpc(ports.delegation, body, proof, { ca: pki.ca })),
    "missing client certificate fails TLS",
  ).toMatchObject({ code: expect.stringMatching(/^(ERR_SSL_|ECONNRESET)/) });
  expect(
    await refusal(plain(ports.delegation, "/", body, proof)),
    "plaintext loopback fails TLS",
  ).toMatchObject({ name: "TypeError" });
  expect(
    place,
    "no cross-profile/proof refusal dispatches an adapter",
  ).not.toHaveBeenCalled();
  expect(
    (await rpc(ports.delegation, body, proof)).body,
    "accepted only on the dedicated binding",
  ).toEqual(receipt(tuple));
  expect(place.mock.calls, "exact adapter API").toEqual([
    [peer.peerId, tuple, expect.any(Function)],
  ]);
  expect(
    (await rpc(ports.delegation, body, proof)).body,
    "signed nonce replay is refused before dispatch",
  ).toMatchObject(unauthorized);
  expect(place).toHaveBeenCalledTimes(1);
  expect(EXECUTION_SKILLS).toContain("roam.delegate");
  expect(
    () => new SkillRegistry().register("roam.delegate", async () => ({})),
    "cannot register as ungated",
  ).toThrow("registerExecution");
  expect(
    ports.server.agentCard().skills.map(({ id }) => id),
    "injected adapter is not advertised on the card",
  ).not.toContain("roam.delegate");
  expect(
    servedSkills(true, true, true, true, true, true),
    "injected-only skill excluded from the mDNS caps source",
  ).not.toContain("roam.delegate");
});

it("M72 exact-input: refuse malformed UUIDs, extra fields, options and parts before place", async () => {
  const place = vi.fn<Place>(async (_peer, request) => accepted(request));
  const { delegation } = await start(place);
  const tuple = newAttempt();
  const inputErrors: Record<string, unknown> = {
    "not an object": [],
    "missing attempt": { delegation_id: tuple.delegation_id },
    "uppercase UUID": {
      ...tuple,
      delegation_id: "AAAAAAAA-1111-4111-8111-111111111111",
    },
    "trailing space": { ...tuple, attempt_id: `${tuple.attempt_id} ` },
    "non-UUID": { ...tuple, attempt_id: "a" },
    ...Object.fromEntries(
      ["prompt", "path", "model", "tools", "origin", "callback", "_peerId"].map(
        (key) => [`extra ${key}`, { ...tuple, [key]: "not-authorized" }],
      ),
    ),
  };
  const badInput = { error: { code: -32602 } };
  for (const [label, input] of Object.entries(inputErrors))
    expect(
      (await rpc(delegation, wire(input))).body,
      `exact tuple: ${label}`,
    ).toMatchObject(badInput);
  const good = wire(tuple);
  const withOptions = {
    ...good,
    params: {
      ...good.params,
      configuration: {
        pushNotificationConfig: { url: "http://unused.invalid" },
      },
    },
  };
  const withText = {
    ...good,
    params: {
      message: {
        ...good.params.message,
        parts: [...good.params.message.parts, { text: "not authorized" }],
      },
    },
  };
  expect(
    (await rpc(delegation, withOptions)).body,
    "exact envelope: callback options",
  ).toMatchObject(badInput);
  expect(
    (await rpc(delegation, withText)).body,
    "exact envelope: extra text part",
  ).toMatchObject(badInput);
  expect(place, "bad data never reaches the adapter").not.toHaveBeenCalled();
  expect(
    (await rpc(delegation, good)).body,
    "valid exact-input positive control",
  ).toMatchObject(receipt(tuple));
});

it("M72 execution-policy: check the original peer at handoff and again at claim", async () => {
  let allowPeer = false;
  const allows = vi.fn(
    (id: string) => id === identity.peerId || (id === peer.peerId && allowPeer),
  );
  const starts: string[] = [];
  const place = vi.fn<Place>(async (_id, request, recheck) => {
    recheck();
    starts.push(request.attempt_id);
    return accepted(request);
  });
  const { delegation } = await start(place, {
    spawnPolicy: { enabled: true, allows },
  });
  expect(
    (await rpc(delegation, wire(newAttempt()))).body,
    "handoff gate denies despite an authorized local identity",
  ).toMatchObject({ error: { code: -32102 } });
  expect(place, "handoff denial does not call adapter").not.toHaveBeenCalled();
  expect(allows.mock.calls, "handoff gate checks original peer").toEqual([
    [peer.peerId],
  ]);

  allowPeer = true;
  const positive = newAttempt();
  expect(
    (await rpc(delegation, wire(positive))).body,
    "authorized worker claim positive control",
  ).toMatchObject(receipt(positive));
  expect(starts).toEqual([positive.attempt_id]);

  // Deliberately pause this distinct attempt after dispatch, before claim.
  let atClaim!: () => void;
  let releaseClaim!: () => void;
  const claiming = new Promise<void>((resolve) => {
    atClaim = resolve;
  });
  const released = new Promise<void>((resolve) => {
    releaseClaim = resolve;
  });
  place.mockImplementationOnce(async (_id, request, recheck) => {
    atClaim();
    await released;
    recheck();
    starts.push(request.attempt_id);
    return accepted(request);
  });
  allows.mockClear();
  const pending = rpc(delegation, wire(newAttempt()));
  await Promise.race([
    claiming,
    pending.then(() => {
      throw new Error("adapter did not reach the paused worker claim");
    }),
  ]);
  allowPeer = false;
  releaseClaim();
  expect(
    (await pending).body,
    "worker-claim recheck with revoked grant fails closed",
  ).toMatchObject({ error: unknown });
  expect(
    allows.mock.calls,
    "both checks bind the identical original peer",
  ).toEqual([[peer.peerId], [peer.peerId]]);
  expect(starts, "revoked claim did not start a second worker").toEqual([
    positive.attempt_id,
  ]);
});

it("M72 shutdown: retires a delayed worker-claim callback synchronously and across restart", async () => {
  let check: (() => void) | undefined;
  const { server, delegation } = await start(async (_id, request, recheck) => {
    check = recheck;
    return accepted(request);
  });
  const tuple = newAttempt();
  expect(
    (await rpc(delegation, wire(tuple))).body,
    "Durable acceptance may precede the worker claim",
  ).toMatchObject(receipt(tuple));
  expect(check).toBeTypeOf("function");
  expect(check, "claim would be allowed before shutdown").not.toThrow();
  const closing = server.stop();
  try {
    expect(check, "shutdown revokes the old callback immediately").toThrow(
      "not allowed",
    );
  } finally {
    await closing;
  }
  await server.start();
  expect(
    check,
    "restart cannot reactivate a retired binding's callback",
  ).toThrow("not allowed");
});

it("M72 credential change: claim fails closed without an intervening RPC reload", async () => {
  const path = join(dir, "paired-at-claim.json");
  let check: (() => void) | undefined;
  const { delegation } = await start(
    async (_id, request, recheck) => {
      check = recheck;
      return accepted(request);
    },
    { controlCredentialsPath: path },
  );
  const tuple = newAttempt();
  expect(
    (await rpc(delegation, wire(tuple))).body,
    "accepted while still an unpaired peer",
  ).toEqual(receipt(tuple));
  expect(check).toBeTypeOf("function");
  expect(check, "unpaired worker claim positive control").not.toThrow();
  await saveControlCredential(
    { ...controlCredential, controlId: peer.peerId },
    { path },
  );
  expect(
    check,
    "unrefreshed pairing generation cannot authorize the old peer claim",
  ).toThrow("not allowed");
  expect(
    (await rpc(delegation, wire(newAttempt()))).body,
    "new requests refuse paired peer after refresh",
  ).toMatchObject(unauthorized);
  expect(
    check,
    "refreshed paired identity does not reactivate the old peer claim",
  ).toThrow("not allowed");
});

it("M72 adapter acceptance: exact result or unknown, no detail leak or retry", async () => {
  const place = vi.fn<Place>(async (_id, request) => accepted(request));
  const { delegation } = await start(place);
  const success = newAttempt();
  expect(
    (await rpc(delegation, wire(success))).body,
    "verified boundary-sized safe decimal",
  ).toMatchObject(receipt(success));
  const cases: Record<
    string,
    Partial<ReturnType<typeof accepted>> | Record<string, unknown>
  > = {
    "different delegation": { delegation_id: randomUUID() },
    "different attempt": { attempt_id: randomUUID() },
    "noncanonical session UUID": { session_id: session_id.toUpperCase() },
    "not a session UUID": { session_id: "1" },
    "leading zero": { submission_id: "01" },
    zero: { submission_id: "0" },
    negative: { submission_id: "-1" },
    exponent: { submission_id: "1e1" },
    whitespace: { submission_id: " 1" },
    "unsafe decimal": { submission_id: "9007199254740992" },
    "numeric value": { submission_id: 1 },
    "extra private field": { transcript: "fixture private material" },
    "missing field": { session_id: undefined },
  };
  for (const [label, overrides] of Object.entries(cases)) {
    const request = newAttempt();
    place.mockClear();
    place.mockResolvedValueOnce({ ...accepted(request), ...overrides });
    expect(
      (await rpc(delegation, wire(request))).body,
      `unknown acceptance: ${label}`,
    ).toEqual({ jsonrpc: "2.0", id: expect.any(String), error: unknown });
    expect(place, `no retry after ${label}`).toHaveBeenCalledTimes(1);
  }
  place.mockClear();
  place.mockRejectedValueOnce(new Error("fixture private exception"));
  expect(
    (await rpc(delegation, wire(newAttempt()))).body,
    "throw after dispatch is unknown, with no exception details",
  ).toEqual({ jsonrpc: "2.0", id: expect.any(String), error: unknown });
  expect(place, "no retry after dispatch throws").toHaveBeenCalledTimes(1);
});

it("M72 destination obligation: an independent one-attempt adapter declines mismatch and replay", async () => {
  const approved = newAttempt();
  const approvals = new Set([JSON.stringify([peer.peerId, approved])]);
  const reservations: RoamDelegationRequest[] = [];
  const starts: string[] = [];
  const { delegation } = await start(async (id, tuple, recheck) => {
    if (!approvals.delete(JSON.stringify([id, tuple])))
      throw new Error("no matching unused local approval");
    reservations.push(tuple);
    recheck();
    starts.push(tuple.attempt_id);
    return accepted(tuple);
  });
  const mismatch = { ...approved, attempt_id: randomUUID() };
  expect(
    (await rpc(delegation, wire(mismatch))).body,
    "mismatch with fresh proof cannot use approval",
  ).toMatchObject({ error: unknown });
  expect(reservations).toEqual([]);
  expect(
    (await rpc(delegation, wire(approved))).body,
    "preapproved exact attempt accepted",
  ).toMatchObject(receipt(approved));
  // Deliberate replay of verified acceptance inside the disposable test, never a retry of an unknown send.
  expect(
    (await rpc(delegation, wire(approved))).body,
    "fresh nonce does not rearm the local approval",
  ).toMatchObject({ error: unknown });
  expect(reservations).toEqual([approved]);
  expect(starts).toEqual([approved.attempt_id]);
});

it("ADR 0052 outcome: independent grant and exact profile, no placement or replay", async () => {
  const place = vi.fn<Place>(async (_, request) => accepted(request));
  const input = accepted(newAttempt()),
    body = wire(input, "roam.outcome");
  const absent = await start(place);
  expect(
    (await rpc(absent.delegation, body)).body,
    "placement alone does not grant read",
  ).toMatchObject(unauthorized);
  const outcome = { kind: "input-required", request_id: randomUUID() };
  const projection = { ...input, revision: 1, outcome };
  const observe = vi.fn<
    NonNullable<
      NonNullable<AgentServerOptions["roamDelegation"]>["readOutcome"]
    >
  >(async () => ({ projection, authorizeRelease: () => true }));
  const ports = await start(
    place,
    { spawnPolicy: parseSpawnPolicy("", "") },
    observe,
  );
  expect(
    (await plain(ports.ordinary, "/", body, headers(body))).body,
    "ordinary loopback cannot read",
  ).toMatchObject(unauthorized);
  for (const port of [ports.relay, ports.observer])
    expect(
      (await rpc(port, body)).body,
      "other profiles cannot read",
    ).toMatchObject(unauthorized);
  for (const method of ["message/stream", "tasks/get", "roam.outcome"])
    expect(
      (await rpc(ports.delegation, wire(input, "roam.outcome", method))).body,
      method,
    ).toMatchObject(unauthorized);
  for (const bad of [
    newAttempt(),
    { ...input, _peerId: peer.peerId },
    { ...input, submission_id: "03" },
    { ...input, submission_id: "9007199254740992" },
    { ...input, session_id: "other" },
  ])
    expect(
      (await rpc(ports.delegation, wire(bad, "roam.outcome"))).body,
      "partial tuple or spoof rejected",
    ).toMatchObject({ error: { code: -32602 } });
  expect(
    observe,
    "no refused request reached read adapter",
  ).not.toHaveBeenCalled();
  const proof = headers(body);
  const success = {
    result: { message: { parts: [{ data: { result: projection } }] } },
  };
  expect(
    (await rpc(ports.delegation, body, proof)).body,
    "separate read opt-in does not depend on execution",
  ).toMatchObject(success);
  expect(observe).toHaveBeenCalledWith(
    peer.peerId,
    input,
    expect.any(Function),
  );
  expect(
    (await rpc(ports.delegation, body, proof)).body,
    "replayed proof rejected",
  ).toMatchObject(unauthorized);
  expect(
    (await rpc(ports.delegation, body)).body,
    "fresh repeated reads are idempotent",
  ).toMatchObject(success);
  expect(observe).toHaveBeenCalledTimes(2);
  for (const invalid of [
    null,
    { ...projection, details: "secret" },
    { ...projection, revision: 0 },
    { ...projection, session_id: randomUUID() },
    { ...projection, submission_id: "1" },
    { ...projection, attempt_id: randomUUID() },
    { ...projection, outcome: { kind: "completed", request_id: randomUUID() } },
    { ...projection, outcome: { kind: "input-required" } },
    { ...projection, outcome: { kind: "failed", error: "secret" } },
  ]) {
    observe.mockResolvedValueOnce({
      projection: invalid,
      authorizeRelease: () => true,
    });
    expect(
      (await rpc(ports.delegation, body)).body,
      "malformed or mismatched projection withheld",
    ).toMatchObject({
      error: { code: -32004, message: "Roam outcome unavailable" },
    });
  }
  observe.mockResolvedValueOnce({ projection, authorizeRelease: () => false });
  expect(
    (await rpc(ports.delegation, body)).body,
    "revocation before release withholds a valid projection",
  ).toMatchObject({ error: { code: -32004 } });
  observe.mockRejectedValueOnce(Error("secret"));
  const denied = (await rpc(ports.delegation, body)).body;
  expect(denied).toMatchObject({ error: { code: -32004 } });
  expect(JSON.stringify(denied)).not.toContain("secret");
  expect(place, "a read cannot place work").not.toHaveBeenCalled();
});

it("ADR 0055 controls: explicit per-action opt-in, binding, gate, tuple and exact results", async () => {
  const place = vi.fn<Place>(async (_, request) => accepted(request));
  const input = accepted(newAttempt());
  const noActions = await start(place);
  for (const [skill, state] of [
    ["roam.steer", "steered"],
    ["roam.abort", "aborted"],
    ["roam.stop", "exit-confirmed"],
  ] as const) {
    const body = wire(input, skill);
    expect(
      (await rpc(noActions.delegation, body)).body,
      "placement does not opt into " + skill,
    ).toMatchObject(unauthorized);
    const action = vi.fn(
      async (
        caller: string,
        target: typeof input,
        check: () => void,
      ): Promise<unknown> => {
        check();
        return { ...target, state };
      },
    );
    const adapters = { [skill]: action };
    const ports = await start(place, {}, undefined, adapters);
    expect(
      (await plain(ports.ordinary, "/", body, headers(body))).body,
      "ordinary control refused",
    ).toMatchObject(unauthorized);
    for (const port of [ports.relay, ports.observer])
      expect(
        (await rpc(port, body)).body,
        "cross-profile control refused",
      ).toMatchObject(unauthorized);
    expect(
      (await rpc(ports.delegation, wire(input, skill, "message/stream"))).body,
    ).toMatchObject(unauthorized);
    expect(
      (
        await rpc(
          ports.delegation,
          wire({ ...input, text: "not allowed" }, skill),
        )
      ).body,
      "no unapproved payload",
    ).toMatchObject({ error: { code: -32602 } });
    expect(
      (
        await rpc(
          ports.delegation,
          wire(input, skill === "roam.stop" ? "roam.abort" : "roam.stop"),
        )
      ).body,
      "one action is not another",
    ).toMatchObject(unauthorized);
    if (skill === "roam.steer") {
      const closed = await start(
        place,
        { spawnPolicy: parseSpawnPolicy("", "") },
        undefined,
        adapters,
      );
      expect(
        (await rpc(closed.delegation, body)).body,
        "steer meets the shared execution gate",
      ).toMatchObject({ error: { code: -32102 } });
    }
    expect(action).not.toHaveBeenCalled();
    const proof = headers(body);
    expect(
      (await rpc(ports.delegation, body, proof)).body,
      "enabled exact action " + skill,
    ).toMatchObject({
      result: {
        message: { parts: [{ data: { result: { ...input, state } } }] },
      },
    });
    expect(action).toHaveBeenCalledWith(
      peer.peerId,
      input,
      expect.any(Function),
    );
    expect(
      (await rpc(ports.delegation, body, proof)).body,
      "no replayed control proof",
    ).toMatchObject(unauthorized);
    expect(action).toHaveBeenCalledTimes(1);
    for (const bad of [
      { ...input, state: "other" },
      { ...input, state, submission_id: "5" },
      { ...input, state, secret: "private" },
    ]) {
      action.mockResolvedValueOnce(bad);
      expect(
        (await rpc(ports.delegation, body)).body,
        "unverified control result is unknown",
      ).toMatchObject({
        error: {
          code: -32603,
          message: "Roam action result unknown; do not retry",
        },
      });
    }
    expect(action).toHaveBeenCalledTimes(4);
  }
  expect(place).not.toHaveBeenCalled();
});

it("ADR 0058 exact held confirmation: gated, isolated and redacted", async () => {
  const place = vi.fn<Place>(async (_, request) => accepted(request));
  const tuple = accepted(newAttempt()),
    input = { ...tuple, handle: randomUUID(), answer: false },
    state = "confirmed";
  const body = wire(input, "roam.confirm");
  const confirm = vi.fn(
    async (
      _peer: string,
      _input: import("@pi-mesh/protocol").RoamConfirmation,
      check: () => void,
    ): Promise<unknown> => {
      check();
      return { ...tuple, state };
    },
  );
  const missing = await start(place);
  expect((await rpc(missing.delegation, body)).body).toMatchObject(
    unauthorized,
  );
  const closed = await start(
    place,
    { spawnPolicy: parseSpawnPolicy("", "") },
    undefined,
    undefined,
    confirm,
  );
  expect(
    (await rpc(closed.delegation, body)).body,
    "confirm requires execution authority",
  ).toMatchObject({ error: { code: -32102 } });
  const ports = await start(place, {}, undefined, undefined, confirm);
  for (const port of [ports.observer, ports.relay])
    expect((await rpc(port, body)).body).toMatchObject(unauthorized);
  expect(
    (await plain(ports.ordinary, "/", body, headers(body))).body,
  ).toMatchObject(unauthorized);
  expect(
    (await rpc(ports.delegation, wire(input, "roam.confirm", "message/stream")))
      .body,
  ).toMatchObject(unauthorized);
  for (const invalid of [
    tuple,
    { ...input, answer: "false" },
    { ...input, answer: 0 },
    { ...input, answer: null },
    { ...input, handle: "not-a-handle" },
    { ...input, request_id: input.handle },
    { ...input, text: "yes" },
  ])
    expect(
      (await rpc(ports.delegation, wire(invalid, "roam.confirm"))).body,
    ).toMatchObject({ error: { code: -32602 } });
  expect(confirm).not.toHaveBeenCalled();
  const proof = headers(body);
  const result = (await rpc(ports.delegation, body, proof)).body;
  expect(result).toMatchObject({
    result: { message: { parts: [{ data: { result: { ...tuple, state } } }] } },
  });
  expect(JSON.stringify(result)).not.toContain(input.handle);
  expect(JSON.stringify(result)).not.toContain('"answer"');
  expect(confirm).toHaveBeenCalledWith(
    peer.peerId,
    input,
    expect.any(Function),
  );
  expect((await rpc(ports.delegation, body, proof)).body).toMatchObject(
    unauthorized,
  );
  for (const bad of [
    { ...tuple, state, answer: false },
    { ...tuple, state, handle: input.handle },
    { ...tuple, state: "aborted" },
    { ...tuple, state, session_id: randomUUID() },
  ]) {
    confirm.mockResolvedValueOnce(bad);
    expect((await rpc(ports.delegation, body)).body).toMatchObject({
      error: {
        code: -32603,
        message: "Roam action result unknown; do not retry",
      },
    });
  }
  expect(confirm).toHaveBeenCalledTimes(5);
  expect(place).not.toHaveBeenCalled();
});

it("ADR 0065 independent held observation is passive, redacted and reauthorized at release", async () => {
  const place = vi.fn<Place>(async (_, request) => accepted(request));
  const input = accepted(newAttempt()),
    body = wire(input, "roam.pending");
  const projection = { ...input, state: "confirmation-pending" };
  const read = vi.fn<
    NonNullable<
      NonNullable<AgentServerOptions["roamDelegation"]>["readPending"]
    >
  >(async () => ({ projection, authorizeRelease: () => true }));
  const absent = await start(place, {}, read);
  expect(
    (await rpc(absent.delegation, body)).body,
    "outcome adapter cannot enable pending reads",
  ).toMatchObject(unauthorized);
  const ports = await start(
    place,
    { spawnPolicy: parseSpawnPolicy("", "") },
    undefined,
    undefined,
    undefined,
    read,
  );
  expect(
    (await plain(ports.ordinary, "/", body, headers(body))).body,
    "ordinary loopback cannot inspect pending",
  ).toMatchObject(unauthorized);
  for (const port of [ports.observer, ports.relay])
    expect((await rpc(port, body)).body).toMatchObject(unauthorized);
  for (const method of ["message/stream", "tasks/get", "roam.pending"])
    expect(
      (await rpc(ports.delegation, wire(input, "roam.pending", method))).body,
    ).toMatchObject(unauthorized);
  for (const bad of [
    newAttempt(),
    { ...input, handle: randomUUID() },
    { ...input, answer: false },
  ])
    expect(
      (await rpc(ports.delegation, wire(bad, "roam.pending"))).body,
    ).toMatchObject({ error: { code: -32602 } });
  expect(read).not.toHaveBeenCalled();
  const proof = headers(body);
  expect(
    (await rpc(ports.delegation, body, proof)).body,
    "pending read needs no execution gate",
  ).toMatchObject({
    result: { message: { parts: [{ data: { result: projection } }] } },
  });
  expect(read).toHaveBeenCalledWith(peer.peerId, input, expect.any(Function));
  expect(
    (await rpc(ports.delegation, body, proof)).body,
    "no replay",
  ).toMatchObject(unauthorized);
  const unavailable = {
    error: { code: -32004, message: "Roam pending observation unavailable" },
  };
  for (const bad of [
    { ...projection, state: "confirmed" },
    { ...projection, handle: randomUUID() },
    { ...projection, answer: false },
    { ...projection, submission_id: "999999" },
    { ...projection, session_id: randomUUID() },
    { ...projection, attempt_id: randomUUID() },
  ]) {
    read.mockResolvedValueOnce({
      projection: bad,
      authorizeRelease: () => true,
    });
    expect(
      (await rpc(ports.delegation, body)).body,
      "mismatched or excessive pending evidence withheld",
    ).toMatchObject(unavailable);
  }
  read.mockResolvedValueOnce({ projection, authorizeRelease: () => false });
  expect(
    (await rpc(ports.delegation, body)).body,
    "withdrawn before release",
  ).toMatchObject(unavailable);
  expect(place).not.toHaveBeenCalled();
});

const waitRefusal = {
  error: { code: -32004, message: "Roam outcome unavailable" },
};
const waitPorts = (
  observe: Observe,
  place: Place = async () => {
    throw Error("no placement");
  },
) =>
  start(
    place,
    { spawnPolicy: parseSpawnPolicy("", "") },
    undefined,
    undefined,
    undefined,
    undefined,
    observe,
  );
it("ADR 0072 exact wait is independent, passive, profile-only and verifies release", async () => {
  const input = accepted(newAttempt()),
    body = wire(input, "roam.awaitOutcome"),
    projection = { ...input, revision: 1, outcome: { kind: "completed" } };
  const place = vi.fn<Place>(async (_, request) => accepted(request));
  const positive = async () => ({ projection, authorizeRelease: () => true });
  const absent = await start(place, {}, positive);
  expect(
    (await rpc(absent.delegation, body)).body,
    "ordinary read does not install wait",
  ).toMatchObject(unauthorized);
  const observe = vi.fn<Observe>(positive);
  const ports = await waitPorts(observe, place);
  expect(
    (await plain(ports.ordinary, "/", body, headers(body))).body,
  ).toMatchObject(unauthorized);
  for (const port of [ports.observer, ports.relay])
    expect((await rpc(port, body)).body).toMatchObject(unauthorized);
  for (const method of ["message/stream", "tasks/get", "roam.awaitOutcome"])
    expect(
      (await rpc(ports.delegation, wire(input, "roam.awaitOutcome", method)))
        .body,
    ).toMatchObject(unauthorized);
  expect(
    (await rpc(ports.delegation, wire(input, "roam.outcome"))).body,
    "wait cannot install snapshot",
  ).toMatchObject(unauthorized);
  for (const bad of [
    newAttempt(),
    { ...input, timeout: 9999 },
    { ...input, submission_id: "03" },
  ])
    expect(
      (await rpc(ports.delegation, wire(bad, "roam.awaitOutcome"))).body,
    ).toMatchObject({ error: { code: -32602 } });
  expect(observe).not.toHaveBeenCalled();
  const proof = headers(body);
  expect((await rpc(ports.delegation, body, proof)).body).toMatchObject({
    result: { message: { parts: [{ data: { result: projection } }] } },
  });
  expect(observe).toHaveBeenCalledWith(
    peer.peerId,
    input,
    expect.any(Function),
    expect.any(AbortSignal),
  );
  expect((await rpc(ports.delegation, body, proof)).body).toMatchObject(
    unauthorized,
  );
  for (const bad of [
    { ...projection, text: "private" },
    { ...projection, attempt_id: randomUUID() },
    { ...projection, revision: 0 },
  ]) {
    observe.mockResolvedValueOnce({
      projection: bad,
      authorizeRelease: () => true,
    });
    expect(
      (await rpc(ports.delegation, body)).body,
      "reject mismatched wait result",
    ).toMatchObject(waitRefusal);
  }
  observe.mockResolvedValueOnce({ projection, authorizeRelease: () => false });
  expect(
    (await rpc(ports.delegation, body)).body,
    "lost wait grant at release",
  ).toMatchObject(waitRefusal);
  expect(place).not.toHaveBeenCalled();
});

for (const mode of ["disconnect", "shutdown", "deadline"] as const)
  it(`ADR 0072 ${mode} aborts the observer and bounds abandoned work`, async () => {
    let entered!: (signal: AbortSignal) => void, finish!: () => void;
    const begun = new Promise<AbortSignal>((resolve) => {
      entered = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const input = accepted(newAttempt()),
      body = wire(input, "roam.awaitOutcome");
    const projection = {
      ...input,
      revision: 1,
      outcome: { kind: "completed" },
    };
    const observe = vi.fn<Observe>(async (_peer, _request, _check, signal) => {
      entered(signal);
      await paused;
      return { projection, authorizeRelease: () => true };
    });
    const { delegation, server } = await waitPorts(observe);
    const client = new AbortController();
    const began = performance.now();
    const result = tlsJson(
      delegation,
      { ...credentials(), signal: client.signal },
      "/",
      body,
      headers(body),
      4500,
    ).catch(() => null);
    const signal = await Promise.race([
      begun,
      result.then(() => {
        throw Error("wait not admitted");
      }),
    ]);
    expect(signal.aborted).toBe(false);
    expect(
      (await rpc(delegation, body)).body,
      "only one outstanding observation",
    ).toMatchObject(waitRefusal);
    if (mode === "disconnect") client.abort();
    if (mode === "shutdown") await server.stop();
    if (mode === "deadline") {
      expect(
        (await result)?.body,
        "server must time out without the adapter",
      ).toMatchObject(waitRefusal);
      const elapsed = performance.now() - began;
      expect(
        elapsed,
        "2500ms observer deadline must not expire early",
      ).toBeGreaterThanOrEqual(2450);
      expect(
        elapsed,
        "2500ms observer deadline plus loopback scheduling margin",
      ).toBeLessThan(3250);
    } else expect(await result).toBeNull();
    await vi.waitFor(
      () => expect(signal.aborted, `${mode} must abort the adapter`).toBe(true),
      { timeout: 800 },
    );
    if (mode !== "shutdown")
      expect(
        (await rpc(delegation, body)).body,
        "unsettled adapter keeps its slot after cancellation",
      ).toMatchObject(waitRefusal);
    expect(observe).toHaveBeenCalledTimes(1);
    finish();
    if (mode !== "shutdown")
      expect(
        (await rpc(delegation, body)).body,
        "settled adapter frees capacity",
      ).toHaveProperty("result");
  }, 7500);

it("ADR 0072 denies a grant callback crossing the monotonic deadline", async () => {
  const input = accepted(newAttempt()),
    body = wire(input, "roam.awaitOutcome");
  const now = performance.now.bind(performance);
  let offset = 0;
  const clock = vi
    .spyOn(performance, "now")
    .mockImplementation(() => now() + offset);
  try {
    const { delegation } = await waitPorts(async () => ({
      projection: { ...input, revision: 1, outcome: { kind: "completed" } },
      authorizeRelease: () => {
        offset = 2501;
        return true;
      },
    }));
    const result = await rpc(delegation, body);
    expect(offset, "positive grant reached the deadline boundary").toBe(2501);
    expect(result.body, "late grant success must not escape").toMatchObject(
      waitRefusal,
    );
  } finally {
    clock.mockRestore();
  }
});

it("ADR 0072 rechecks transport credentials after observing a real pairing change", async () => {
  const input = accepted(newAttempt()),
    body = wire(input, "roam.awaitOutcome"),
    path = join(dir, `wait-${randomUUID()}.json`);
  let changed = false;
  const { delegation } = await start(
    async (_, request) => accepted(request),
    { controlCredentialsPath: path },
    undefined,
    undefined,
    undefined,
    undefined,
    async (_peer, _request, recheck) => {
      recheck();
      await saveControlCredential(
        { ...controlCredential, controlId: peer.peerId },
        { path },
      );
      changed = true;
      return {
        projection: { ...input, revision: 1, outcome: { kind: "completed" } },
        authorizeRelease: () => true,
      };
    },
  );
  const result = await rpc(delegation, body);
  expect(changed, "observer initially authorized before pairing").toBe(true);
  expect(
    result.body,
    "pairing during a wait invalidates the prior peer",
  ).toMatchObject(waitRefusal);
});

it("ADR 0074 review uses its own profile adapter, exact positive fact and release grant", async () => {
  const input = accepted(newAttempt()),
    body = wire(input, "roam.review");
  const projection = { ...input, state: "needs-review" };
  const place = vi.fn<Place>(async (_, request) => accepted(request));
  const read = vi.fn<
    NonNullable<NonNullable<AgentServerOptions["roamDelegation"]>["readReview"]>
  >(async () => ({ projection, authorizeRelease: () => true }));
  const absent = await start(place, {}, read, undefined, undefined, read);
  expect(
    (await rpc(absent.delegation, body)).body,
    "other read adapters do not install review",
  ).toMatchObject(unauthorized);
  const ports = await start(
    place,
    { spawnPolicy: parseSpawnPolicy("", "") },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    read,
  );
  expect(
    (await plain(ports.ordinary, "/", body, headers(body))).body,
  ).toMatchObject(unauthorized);
  for (const port of [ports.observer, ports.relay])
    expect((await rpc(port, body)).body).toMatchObject(unauthorized);
  for (const skill of ["roam.pending", "roam.outcome", "roam.awaitOutcome"])
    expect(
      (await rpc(ports.delegation, wire(input, skill))).body,
    ).toMatchObject(unauthorized);
  for (const bad of [
    newAttempt(),
    { ...input, reason: "why" },
    { ...input, submission_id: "03" },
  ])
    expect(
      (await rpc(ports.delegation, wire(bad, "roam.review"))).body,
    ).toMatchObject({ error: { code: -32602 } });
  expect(read).not.toHaveBeenCalled();
  const proof = headers(body);
  expect((await rpc(ports.delegation, body, proof)).body).toMatchObject({
    result: { message: { parts: [{ data: { result: projection } }] } },
  });
  expect(read).toHaveBeenCalledWith(peer.peerId, input, expect.any(Function));
  expect((await rpc(ports.delegation, body, proof)).body).toMatchObject(
    unauthorized,
  );
  const unavailable = {
    error: { code: -32004, message: "Roam review unavailable" },
  };
  for (const bad of [
    { ...projection, text: "private" },
    { ...projection, submission_id: "2" },
    { ...projection, state: "confirmation-pending" },
    { ...projection, state: "completed" },
  ]) {
    read.mockResolvedValueOnce({
      projection: bad,
      authorizeRelease: () => true,
    });
    expect(
      (await rpc(ports.delegation, body)).body,
      "review must not substitute other evidence",
    ).toMatchObject(unavailable);
  }
  read.mockResolvedValueOnce({ projection, authorizeRelease: () => false });
  expect(
    (await rpc(ports.delegation, body)).body,
    "review must recheck the independent grant",
  ).toMatchObject(unavailable);
  expect(place).not.toHaveBeenCalled();
});
