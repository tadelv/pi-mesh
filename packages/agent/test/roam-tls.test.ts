// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:https";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  computeHandshakeHmac,
  createNonce,
  encodeTranscript,
  type PeerSummary,
} from "@pi-mesh/protocol";
import { signedHeaders } from "../src/auth.js";
import { run } from "../src/cli.js";
import { call } from "../src/client.js";
import { PeerRegistry } from "../src/registry.js";
import {
  handshake,
  loadRoamTlsConfig,
  resolveRoamTlsPeer,
  sendSkill,
} from "../src/roam-client.js";
import { createAgentServer } from "../src/server.js";
import {
  loopback,
  makeRoamPki,
  refusal,
  reserveLoopbackPort,
  tempLoopbackPort,
  tlsJson,
  writeRoamConfig,
} from "./roam-tls-fixture.js";

const identity = { peerId: "fixture-agent", name: "Fixture Agent" };
const caller = { peerId: "fixture-client", name: "Fixture Caller" };
const paired = { peerId: "fixture-control", name: "Fixture Control" };
const swarmKey = Buffer.alloc(32, 1);
const credential = Buffer.alloc(32, 3);
const a2a = { "A2A-Version": "1.0" };
const baseOptions = {
  host: loopback,
  port: 0,
  swarmKey,
  identity,
  controlCredentials: [],
  spawnPolicy: { enabled: false, allows: () => false },
};
const unauth = { error: { code: -32100 } };
const restricted = {
  error: {
    code: -32100,
    message: expect.stringMatching(
      /not allowed on the remote Roam TLS binding/,
    ),
  },
};
function wire(skill: string, method = "message/send") {
  return {
    jsonrpc: "2.0" as const,
    id: "rpc",
    method,
    params: {
      message: { role: "ROLE_USER", parts: [{ data: { skill, input: {} } }] },
    },
  };
}
function headers(body: unknown, who = caller, key = swarmKey) {
  return {
    ...a2a,
    ...signedHeaders(key, who, {
      method: "POST",
      path: "/",
      body: JSON.stringify(body),
      recipientPeerId: identity.peerId,
    }),
  };
}

let dir: string;
let pki: Awaited<ReturnType<typeof makeRoamPki>>;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "m6-tls-"));
  pki = await makeRoamPki(dir);
});
afterAll(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

function credentials() {
  return { ca: pki.ca, cert: pki.client.cert, key: pki.client.key };
}
function row(id = identity.peerId): PeerSummary {
  return {
    id,
    serviceType: "mesh",
    expiresAt: Date.now() + 30_000,
    name: "from discovery",
    host: "does-not-resolve.invalid",
    port: 1,
    skills: [],
  };
}

async function serverConfig(port: number) {
  return loadRoamTlsConfig(
    await writeRoamConfig(dir, "agent", {
      listen: { host: loopback, port },
      peers: [
        {
          id: caller.peerId,
          host: loopback,
          port,
          fingerprint256: pki.client.fingerprint256,
        },
        {
          id: paired.peerId,
          host: loopback,
          port: port === 65535 ? 1 : port + 1,
          fingerprint256: pki.unmapped.fingerprint256,
        },
      ],
    }),
  );
}

async function outbound(
  port: number,
  overrides: Record<string, unknown> = {},
  id = identity.peerId,
) {
  const roamTls = await loadRoamTlsConfig(
    await writeRoamConfig(dir, "client", {
      peers: [
        {
          id,
          host: loopback,
          port,
          fingerprint256: pki.agent.fingerprint256,
          ...overrides,
        },
      ],
    }),
  );
  return {
    roamTls,
    opts: { swarmKey, identity: caller, roamTls },
    peer: resolveRoamTlsPeer([row(id)], id, roamTls)!,
  };
}

async function startPair() {
  const tlsPort = await tempLoopbackPort();
  const server = createAgentServer({
    ...baseOptions,
    roamTls: await serverConfig(tlsPort),
    controlCredentials: [
      {
        controlId: paired.peerId,
        credential: credential.toString("base64"),
        pairedAt: new Date().toISOString(),
      },
    ],
  });
  const { port } = await server.start();
  return { tlsPort, port, server };
}

async function handshakeVerifyPayload(port: number, remote: boolean) {
  const hello = { peer_id: caller.peerId, nonce: createNonce() };
  const challenge = remote
    ? (await tlsJson(port, credentials(), "/handshake", hello)).body
    : ((await (
        await fetch(`http://${loopback}:${port}/handshake`, {
          method: "POST",
          body: JSON.stringify(hello),
        })
      ).json()) as unknown);
  const { peer_id, nonce } = challenge as { peer_id: string; nonce: string };
  expect(
    peer_id,
    "hello is accepted before checking where the proof is submitted",
  ).toBe(identity.peerId);
  return {
    peer_id: caller.peerId,
    nonce,
    hmac: computeHandshakeHmac(
      swarmKey,
      encodeTranscript({
        clientPeerId: caller.peerId,
        clientNonce: hello.nonce,
        serverPeerId: peer_id,
        serverNonce: nonce,
      }),
    ),
  };
}

describe("Roam TLS binding", () => {
  it("keeps observer handshakes and streaming separate even for identical approved certificates", async () => {
    const chat = await tempLoopbackPort(),
      watch = await tempLoopbackPort();
    const server = createAgentServer({
      ...baseOptions,
      roamTls: await serverConfig(chat),
      roamObserverTls: await serverConfig(watch),
    });
    try {
      await server.start();
      for (const [from, to] of [
        [chat, watch],
        [watch, chat],
      ] as const) {
        const proof = await handshakeVerifyPayload(from, true);
        expect(
          (await tlsJson(to, credentials(), "/handshake/verify", proof)).status,
          "a proof cannot cross observer/chat bindings",
        ).toBe(401);
        expect(
          (await tlsJson(from, credentials(), "/handshake/verify", proof))
            .status,
          "correct profile accepts the same proof",
        ).toBe(200);
      }
      const stream = wire("roam.observe", "message/stream");
      await expect(
        tlsJson(watch, credentials(), "/", stream, headers(stream)),
        "observer rejects streams before dispatch",
      ).resolves.toMatchObject({ body: restricted });
      const client = await outbound(watch);
      await handshake(client.peer, client.opts);
      for (const extra of [
        { _observer: true },
        { target: "other" },
        { version: 1 },
        { version: "2" },
        { version: 2, other: true },
      ])
        await expect(
          sendSkill(client.peer, "roam.observe", extra, client.opts),
          "only exact supported versions accepted on observer",
        ).rejects.toMatchObject({ code: -32602 });
    } finally {
      await server.stop();
    }
  });
  it("applies the same narrow allowlist before any A2A method or skill dispatch", async () => {
    const { port, tlsPort, server } = await startPair();
    try {
      expect(
        (await fetch(`http://${loopback}:${port}/.well-known/agent-card.json`))
          .status,
      ).toBe(200);
      await expect(
        tlsJson(tlsPort, credentials(), "/.well-known/agent-card.json"),
      ).resolves.toMatchObject({ status: 404 });
      await expect(
        tlsJson(tlsPort, credentials(), "/handshake/other", {}),
      ).resolves.toMatchObject({ status: 404 });
      const client = await outbound(tlsPort);
      await expect(
        handshake(client.peer, client.opts),
        "approved TLS peer uses only the configured address",
      ).resolves.toBe(identity.peerId);
      await expect(
        sendSkill(client.peer, "intercom.list", {}, client.opts),
        "allowed list reaches the actual skill availability check",
      ).rejects.toMatchObject({ code: -32004 });
      for (const [skill, method] of [
        ["intercom.list", "message/stream"],
        ["mesh.watch", "message/stream"],
        ["intercom.list", "tasks/get"],
        ["intercom.list", "tasks/cancel"],
        ["intercom.list", "agent/new-method"],
        ["mesh.peers", "message/send"],
        ["session.list", "message/send"],
        ["process.spawn", "message/send"],
        ["session.abort", "message/send"],
        ["mesh.handoff", "message/send"],
      ] as const) {
        const request = wire(skill, method);
        await expect(
          tlsJson(tlsPort, credentials(), "/", request, headers(request)),
          `${method} ${skill} denied before dispatch`,
        ).resolves.toMatchObject({ body: restricted });
      }
      const request = wire("intercom.list");
      await expect(
        tlsJson(tlsPort, credentials(), "/", request, a2a),
        "TLS without an A2A proof grants no skill access",
      ).resolves.toMatchObject({ body: unauth });
      await expect(
        tlsJson(
          tlsPort,
          credentials(),
          "/",
          request,
          headers(request, caller, credential),
        ),
        "wrong swarm key is still refused",
      ).resolves.toMatchObject({ body: unauth });
      await expect(
        tlsJson(tlsPort, credentials(), "/", [request], headers([request])),
        "unsupported batch RPC never reaches dispatch",
      ).resolves.toMatchObject({ body: { error: { code: -32600 } } });
    } finally {
      await server.stop();
    }
  });

  it("binds both handshake steps and each proof to the certificate's exact ID and transport", async () => {
    const { port, tlsPort, server } = await startPair();
    try {
      const client = await outbound(tlsPort);
      const request = wire("intercom.list");
      const ordinary = {
        id: identity.peerId,
        serviceType: "mesh" as const,
        name: "fixture",
        host: loopback,
        port,
        txt: {},
        lastSeen: Date.now(),
      };
      await expect(
        call(ordinary, wire("mesh.peers"), {
          identity: paired,
          swarmKey: credential,
        }),
        "ordinary HTTP still supports paired control credentials",
      ).resolves.toMatchObject({
        message: { parts: [{ data: { result: { peers: [] } } }] },
      });
      for (const id of [identity.peerId, caller.peerId.toUpperCase()]) {
        await expect(
          tlsJson(tlsPort, credentials(), "/handshake", {
            peer_id: id,
            nonce: createNonce(),
          }),
          `certificate cannot start a handshake as ${id}`,
        ).resolves.toMatchObject({ status: 403 });
        await expect(
          tlsJson(
            tlsPort,
            credentials(),
            "/",
            request,
            headers(request, { ...caller, peerId: id }),
          ),
          `certificate cannot send a valid swarm proof as ${id}`,
        ).resolves.toMatchObject({ body: { id: null, ...unauth } });
      }
      const controlTls = {
        ca: pki.ca,
        cert: pki.unmapped.cert,
        key: pki.unmapped.key,
      };
      await expect(
        tlsJson(tlsPort, controlTls, "/handshake", {
          peer_id: paired.peerId,
          nonce: createNonce(),
        }),
        "paired principal cannot use a mapped cert to take the swarm handshake path",
      ).resolves.toMatchObject({ status: 403 });
      await expect(
        tlsJson(
          tlsPort,
          controlTls,
          "/",
          request,
          headers(request, paired, credential),
        ),
        "paired credential remains excluded even when the cert matches its ID",
      ).resolves.toMatchObject({ body: { id: null, ...unauth } });
      const remoteProof = await handshakeVerifyPayload(tlsPort, true);
      const crossed = await fetch(
        `http://${loopback}:${port}/handshake/verify`,
        { method: "POST", body: JSON.stringify(remoteProof) },
      );
      expect(
        crossed.status,
        "TLS hello cannot be completed on ordinary HTTP",
      ).toBe(401);
      await expect(
        tlsJson(tlsPort, credentials(), "/handshake/verify", remoteProof),
      ).resolves.toMatchObject({ status: 200, body: { ok: true } });
      const ordinaryProof = await handshakeVerifyPayload(port, false);
      await expect(
        tlsJson(tlsPort, credentials(), "/handshake/verify", ordinaryProof),
        "HTTP hello cannot be completed on TLS",
      ).resolves.toMatchObject({ status: 401 });
      await expect(
        tlsJson(
          tlsPort,
          controlTls,
          "/handshake/verify",
          await handshakeVerifyPayload(tlsPort, true),
        ),
        "a different mapped certificate cannot complete a TLS hello",
      ).resolves.toMatchObject({ status: 403 });
      await expect(handshake(client.peer, client.opts)).resolves.toBe(
        identity.peerId,
      );
      const wrongIdentity = await outbound(tlsPort, {}, "wrong-server-id");
      await expect(
        handshake(wrongIdentity.peer, wrongIdentity.opts),
        "even a pinned TLS server must prove the intended A2A identity",
      ).rejects.toMatchObject({
        name: "PeerIdentityMismatchError",
        advertisedPeerId: "wrong-server-id",
        claimedPeerId: identity.peerId,
      });
    } finally {
      await server.stop();
    }
  });

  it("requires trusted, unexpired and individually approved certificates in both directions", async () => {
    const { tlsPort, server } = await startPair();
    const unknownLeaf = await tempLoopbackPort();
    const cfg = await loadRoamTlsConfig(
      await writeRoamConfig(
        dir,
        "agent",
        {
          listen: { host: loopback, port: unknownLeaf },
          peers: [
            {
              id: caller.peerId,
              host: loopback,
              port: tlsPort,
              fingerprint256: pki.expired.fingerprint256,
            },
          ],
        },
        "expired-client-pin.json",
      ),
    );
    const expiryServer = createAgentServer({ ...baseOptions, roamTls: cfg });
    const expiredOutbound = createServer(
      { cert: pki.expired.cert, key: pki.expired.key },
      (_req, res) => res.end(),
    );
    try {
      await expiryServer.start();
      expiredOutbound.listen(0, loopback);
      await once(expiredOutbound, "listening");
      const expiredAddress = expiredOutbound.address();
      if (!expiredAddress || typeof expiredAddress === "string")
        throw new Error("Missing fixture TLS port");
      const hello = { peer_id: caller.peerId, nonce: createNonce() };
      await expect(
        tlsJson(tlsPort, credentials(), "/handshake", hello),
      ).resolves.toMatchObject({ status: 200 });
      const handshakeRejected =
        /^(?:ECONNRESET|EPIPE|ERR_SSL_(?:TLSV1[23]?|SSLV3)_ALERT_[A-Z_]+)$/;
      await expect(
        tlsJson(tlsPort, { ca: pki.ca }, "/handshake", hello),
        "a client certificate is required before HTTP",
      ).rejects.toHaveProperty(
        "code",
        expect.stringMatching(handshakeRejected),
      );
      await expect(
        tlsJson(
          tlsPort,
          { ca: pki.ca, cert: pki.untrusted.cert, key: pki.untrusted.key },
          "/handshake",
          hello,
        ),
        "untrusted client has no HTTP response",
      ).rejects.toHaveProperty(
        "code",
        expect.stringMatching(handshakeRejected),
      );
      await expect(
        tlsJson(
          unknownLeaf,
          { ca: pki.ca, cert: pki.expired.cert, key: pki.expired.key },
          "/handshake",
          hello,
        ),
        "even a pinned client cannot use an expired cert",
      ).rejects.toHaveProperty(
        "code",
        expect.stringMatching(handshakeRejected),
      );
      await expect(
        tlsJson(unknownLeaf, credentials(), "/handshake", hello),
        "CA-trusted but unapproved current leaf gets an HTTP denial",
      ).resolves.toMatchObject({ status: 403 });
      const wrongPin = await outbound(tlsPort, {
        fingerprint256: pki.unmapped.fingerprint256,
      });
      expect(
        await refusal(handshake(wrongPin.peer, wrongPin.opts)),
        "outbound CA trust alone is insufficient",
      ).toMatchObject({
        cause: {
          message: expect.stringMatching(
            /server certificate does not match the operator binding/,
          ),
        },
      });
      const notTrusted = await loadRoamTlsConfig(
        await writeRoamConfig(dir, "client", {
          caFile: "other.pem",
          peers: [
            {
              id: identity.peerId,
              host: loopback,
              port: tlsPort,
              fingerprint256: pki.agent.fingerprint256,
            },
          ],
        }),
      );
      await expect(
        handshake(resolveRoamTlsPeer([row()], identity.peerId, notTrusted)!, {
          ...wrongPin.opts,
          roamTls: notTrusted,
        }),
        "client refuses even the pinned server when its CA is untrusted",
      ).rejects.toMatchObject({
        cause: {
          code: expect.stringMatching(
            /^(?:SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY)$/,
          ),
        },
      });
      const expired = await outbound(expiredAddress.port, {
        fingerprint256: pki.expired.fingerprint256,
      });
      await expect(
        handshake(expired.peer, expired.opts),
        "client refuses the pinned server's expired leaf before any HTTP request",
      ).rejects.toMatchObject({ cause: { code: "CERT_HAS_EXPIRED" } });
    } finally {
      expiredOutbound.close();
      await Promise.all([expiryServer.stop(), server.stop()]);
    }
  });

  it("never dials discovery addresses or downgrades after a missing binding or TLS failure", async () => {
    const { port, tlsPort, server } = await startPair();
    try {
      const ordinary = {
        id: identity.peerId,
        serviceType: "mesh" as const,
        name: "fixture",
        host: loopback,
        port,
        txt: {},
        lastSeen: Date.now(),
      };
      const httpRequests = vi.fn();
      server.server.on("request", httpRequests);
      await expect(
        handshake(ordinary, { identity: caller, swarmKey }),
        "the downgrade address really serves authenticated HTTP",
      ).resolves.toBe(identity.peerId);
      expect(httpRequests).toHaveBeenCalledTimes(2);
      httpRequests.mockClear();
      const client = await outbound(tlsPort);
      const missingTls = { identity: caller, swarmKey };
      await expect(
        handshake(client.peer, missingTls),
        "a resolved confidential target cannot be used with HTTP options",
      ).rejects.toThrow(/TLS options are required/);
      expect(
        await refusal(handshake(ordinary, client.opts)),
        "a legacy peer record cannot claim TLS resolution",
      ).toMatchObject({
        message: expect.stringMatching(/requires a resolved peer/),
      });
      const plainEndpoint = await outbound(port);
      await expect(
        handshake(plainEndpoint.peer, plainEndpoint.opts),
        "a plaintext server on the pinned port is unavailable",
      ).rejects.toMatchObject({ name: "PeerUnreachableError" });
      expect(
        httpRequests,
        "failed secure requests never send an HTTP request to the downgrade address",
      ).not.toHaveBeenCalled();
      await expect(
        sendSkill(client.peer, "intercom.list", {}, client.opts),
        "no successful TLS handshake means no skill call",
      ).rejects.toThrow(/requires a successful peer handshake/);
      await expect(handshake(client.peer, client.opts)).resolves.toBe(
        identity.peerId,
      );
      expect(
        httpRequests,
        "successful secure requests also never touch HTTP",
      ).not.toHaveBeenCalled();
    } finally {
      await server.stop();
    }
  });

  it("rejects unsafe configuration, rolls back a failed bind, and closes pre-handshake sockets on stop", async () => {
    const reserved = await reserveLoopbackPort();
    const ordinaryPort = await tempLoopbackPort();
    const unavailable = createAgentServer({
      ...baseOptions,
      port: ordinaryPort,
      roamTls: await serverConfig(reserved.port),
    });
    try {
      await expect(
        unavailable.start(),
        "both listeners are required, not just ordinary HTTP",
      ).rejects.toMatchObject({ code: "EADDRINUSE" });
      expect(
        unavailable.server.listening,
        "TLS startup failure closes the ordinary listener",
      ).toBe(false);
      await expect(
        fetch(`http://${loopback}:${ordinaryPort}/.well-known/agent-card.json`),
      ).rejects.toMatchObject({ cause: { code: "ECONNREFUSED" } });
    } finally {
      await Promise.all([unavailable.stop(), reserved.close()]);
    }
    const { tlsPort, server } = await startPair();
    const socket = connect(tlsPort, loopback);
    try {
      await once(socket, "connect");
      socket.write(Buffer.from([0x16]));
      const socketErrors: string[] = [];
      socket.on("error", (error: NodeJS.ErrnoException) =>
        socketErrors.push(error.code ?? "unknown"),
      );
      const closed = new Promise<void>((resolve) =>
        socket.once("close", () => resolve()),
      );
      await server.stop();
      await closed;
      expect(socketErrors.every((code) => code === "ECONNRESET")).toBe(true);
      const client = await outbound(tlsPort);
      await expect(
        handshake(client.peer, client.opts),
        "the TLS port is closed, not just HTTP",
      ).rejects.toMatchObject({ cause: { code: "ECONNREFUSED" } });
    } finally {
      socket.destroy();
      await server.stop();
    }
    const valid = {
      id: caller.peerId,
      host: loopback,
      port: 8444,
      fingerprint256: pki.client.fingerprint256,
    };
    for (const [label, fields] of [
      [
        "wildcard listener",
        { listen: { host: "0.0.0.0", port: 8444 }, peers: [] },
      ],
      [
        "URL in endpoint host",
        { peers: [{ ...valid, host: "https://bad.example/path" }] },
      ],
      ["wrong port", { peers: [{ ...valid, port: 0 }] }],
      ["invalid leaf pin", { peers: [{ ...valid, fingerprint256: "bad" }] }],
      [
        "case-colliding IDs",
        {
          peers: [
            valid,
            {
              ...valid,
              id: valid.id.toUpperCase(),
              port: 8445,
              fingerprint256: pki.unmapped.fingerprint256,
            },
          ],
        },
      ],
      [
        "duplicate pin",
        { peers: [valid, { ...valid, id: "other", port: 8445 }] },
      ],
      [
        "duplicate endpoint",
        {
          peers: [
            valid,
            {
              ...valid,
              id: "other",
              fingerprint256: pki.unmapped.fingerprint256,
            },
          ],
        },
      ],
      [
        "own leaf as a pin",
        { peers: [{ ...valid, fingerprint256: pki.agent.fingerprint256 }] },
      ],
      ["mismatched certificate key", { peers: [], keyFile: "client.key" }],
      ["non-CA trust store", { peers: [], caFile: "client.pem" }],
    ] as const) {
      await expect(
        loadRoamTlsConfig(await writeRoamConfig(dir, "agent", fields)),
        label,
      ).rejects.toThrow();
    }
    const cliIo = { stdout: { write: vi.fn() }, stderr: { write: vi.fn() } };
    await expect(
      run(
        [
          "call",
          "intercom.list",
          "--peer-host",
          loopback,
          "--roam-tls-config",
          "unused",
        ],
        cliIo,
      ),
      "CLI cannot bypass discovery with a direct endpoint",
    ).resolves.toBe(2);
    const badPath = join(dir, "missing.json");
    await expect(
      run(["start", "--roam-tls-config", badPath], cliIo),
      "invalid CLI config does not fall back to ordinary startup",
    ).resolves.toBe(1);
  });

  it("resolves only a single current mesh summary and rechecks expiry before sending", async () => {
    const { port, tlsPort, server } = await startPair();
    try {
      const client = await outbound(tlsPort);
      const { id } = row();
      expect(client.roamTls.peerIds).toEqual([id]);
      const lookup = (rows: PeerSummary[], name = id) =>
        resolveRoamTlsPeer(rows, name, client.roamTls);
      expect(lookup([row()])).toMatchObject({ id });
      expect(
        lookup([], id),
        "configured ID does not make an offline peer discoverable",
      ).toBeUndefined();
      expect(
        lookup([row("other")], "other"),
        "discovery alone does not grant a binding",
      ).toBeUndefined();
      expect(
        lookup([row(), row()]),
        "ambiguous peer rows fail closed",
      ).toBeUndefined();
      expect(lookup([{ ...row(), serviceType: "control" }])).toBeUndefined();
      const legacy = { id, name: "legacy", host: loopback, port, skills: [] };
      expect(
        lookup([legacy]),
        "older mesh summaries do not qualify for TLS",
      ).toBeUndefined();
      expect(
        lookup([{ ...row(), expiresAt: Date.now() - 1 }]),
        "expired summary cannot be resolved",
      ).toBeUndefined();
      const now = Date.now();
      const clock = vi.spyOn(Date, "now");
      try {
        clock.mockReturnValue(now);
        const fresh = lookup([{ ...row(), expiresAt: now + 1000 }])!;
        await expect(handshake(fresh, client.opts)).resolves.toBe(id);
        clock.mockReturnValue(now + 1000);
        await expect(
          sendSkill(fresh, "intercom.list", {}, client.opts),
          "a verified handle also expires with discovery",
        ).rejects.toThrow(/current discovery/);
      } finally {
        clock.mockRestore();
      }
    } finally {
      await server.stop();
    }
  });
});

it("lists TTL-pruned mesh and control summaries through the existing authenticated local API", async () => {
  const now = 5_000;
  const registry = new PeerRegistry({ now: () => now, ttlMs: 100 });
  for (const [id, serviceType, lastSeen] of [
    ["alive", "mesh", now - 1],
    ["control", "control", now],
    ["expired", "mesh", now - 100],
  ] as const) {
    registry.add({
      id,
      name: id,
      serviceType,
      host: loopback,
      port: 1,
      txt: {},
      lastSeen,
    });
  }
  const server = createAgentServer({ ...baseOptions, registry });
  try {
    const { port } = await server.start();
    const peer = {
      id: identity.peerId,
      name: identity.name,
      serviceType: "mesh" as const,
      host: loopback,
      port,
      txt: {},
      lastSeen: now,
    };
    const result = await sendSkill(
      peer,
      "mesh.peers",
      {},
      { identity, swarmKey },
    );
    expect(
      result,
      "no expired summary; service type and absolute expiry are additive",
    ).toEqual({
      peers: [
        {
          id: "alive",
          name: "alive",
          host: loopback,
          port: 1,
          skills: [],
          serviceType: "mesh",
          expiresAt: now + 99,
        },
        {
          id: "control",
          name: "control",
          host: loopback,
          port: 1,
          skills: [],
          serviceType: "control",
          expiresAt: now + 100,
        },
      ],
    });
  } finally {
    await server.stop();
  }
});
