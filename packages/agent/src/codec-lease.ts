// SPDX-License-Identifier: GPL-3.0-or-later
import { randomBytes, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { open, realpath, stat } from "node:fs/promises";
import { createServer } from "node:https";
import { isIPv4, type Socket } from "node:net";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { Duplex } from "node:stream";
import { TLSSocket } from "node:tls";
import { codecGrant } from "./codec-grant.js";
import { JobManager, type JobSpawner } from "./jobs.js";
import { SessionPresence } from "./presence.js";
import { createAgentServer } from "./server.js";
import { isPlainUuid } from "./sessions.js";
import { createSkillRegistry } from "./skills.js";

type Pin = { host: string; fingerprint256: string };
type Lease = {
  ledger: string;
  nonce: string;
  expires: number;
  control: string;
  local: string;
  credential: Buffer;
  listen: Pin & { port: number };
  client: Pin;
  tls: { key: Buffer; ca: Buffer; cert: Buffer };
  cwd: string;
  sessionsRoot: string;
  runsTmp: string;
  spawn: JobSpawner;
};
function requireLease(ok: unknown): asserts ok {
  if (!ok) throw Error("Invalid or expired codec lease");
}
function match(pin: Pin, cert: X509Certificate) {
  return (
    cert.fingerprint256 === pin.fingerprint256 &&
    cert.checkIP(pin.host) === pin.host
  );
}
async function consume(dir: string, nonce: string) {
  const info = await stat(dir);
  requireLease(
    info.isDirectory() &&
      info.uid === process.getuid?.() &&
      (info.mode & 0o077) === 0 &&
      (await realpath(dir)) === dir,
  );
  const marker = await open(join(dir, nonce.toLowerCase()), "wx", 0o600);
  try {
    await marker.sync();
  } finally {
    await marker.close();
  }
  const directory = await open(dir, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}
/** Dedicated process only. Caller supplies a trusted, fixed-task spawner and private roots. */
export async function serveCodecLease({
  ledger,
  nonce,
  expires,
  control,
  local,
  credential,
  listen,
  client,
  tls,
  cwd,
  sessionsRoot,
  runsTmp,
  spawn,
}: Lease) {
  const remaining = expires - Date.now(),
    deadline = performance.now() + remaining;
  requireLease(
    Number.isSafeInteger(expires) &&
      remaining > 0 &&
      remaining <= 1020000 &&
      credential.length === 32 &&
      isPlainUuid(nonce) &&
      isPlainUuid(control) &&
      isPlainUuid(local) &&
      local !== control,
  );
  for (const pin of [listen, client])
    requireLease(
      isIPv4(pin.host) &&
        /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(
          pin.host,
        ) &&
        /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/.test(pin.fingerprint256),
    );
  requireLease(
    Number.isInteger(listen.port) &&
      listen.port >= 1024 &&
      listen.port <= 65535 &&
      listen.fingerprint256 !== client.fingerprint256 &&
      match(listen, new X509Certificate(tls.cert)),
  );
  const peer = { ...client };
  const cancel = new AbortController();
  const live = () =>
    !cancel.signal.aborted &&
    Date.now() < expires &&
    performance.now() < deadline;
  let started = false;
  const jobs = new JobManager({
    spawnJob: (spec, report) => {
      requireLease(
        live() &&
          !started &&
          spec.peerId === control &&
          spec.originKind === "control" &&
          spec.cwd === cwd &&
          spec.project === "trial" &&
          spec.interactive === true &&
          spec.model === undefined &&
          spec.sessionFile === undefined,
      );
      started = true;
      return spawn(spec, report);
    },
  });
  const opts = {
    jobs,
    presence: new SessionPresence(),
    workspaceRoot: cwd,
    sessionsRoot,
    runsTmp,
  };
  const agent = createAgentServer({
    ...opts,
    host: "127.0.0.1",
    port: 0,
    identity: { name: "codec", peerId: local },
    swarmKey: randomBytes(32),
    skillRegistry: codecGrant(createSkillRegistry(opts), {
      control,
      local,
      nonce,
      cwd,
      signal: cancel.signal,
    }),
    controlCredentials: [
      {
        controlId: control,
        credential: credential.toString("base64"),
        pairedAt: new Date().toISOString(),
      },
    ],
    spawnPolicy: {
      enabled: true,
      source: "cli",
      allows: (id) => live() && id === control,
    },
  });
  // Start initializes pairing and the normal gate. Never accept bootstrap HTTP.
  agent.server.prependListener("connection", (socket: Socket) =>
    socket.destroy(),
  );
  const sockets = new Set<Duplex>();
  const listener = createServer(
    {
      ca: tls.ca,
      cert: tls.cert,
      key: tls.key,
      minVersion: "TLSv1.3",
      requestCert: true,
      rejectUnauthorized: true,
      handshakeTimeout: 5000,
    },
    (req, res) => {
      const socket = req.socket;
      if (
        !live() ||
        req.method !== "POST" ||
        req.url !== "/" ||
        !(socket instanceof TLSSocket) ||
        !socket.authorized ||
        socket.remoteAddress !== peer.host ||
        !socket.getPeerX509Certificate() ||
        !match(peer, socket.getPeerX509Certificate()!)
      ) {
        req.destroy();
        return;
      }
      res.shouldKeepAlive = false;
      agent.server.emit("request", req, res);
    },
  );
  listener.maxConnections = 8;
  listener.requestTimeout = 12000;
  listener.headersTimeout = 5000;
  listener.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  let timer: NodeJS.Timeout | undefined;
  let stopping = false;
  let finish!: (status: "closed" | "unconfirmed") => void;
  const done = new Promise<"closed" | "unconfirmed">((resolve) => {
    finish = resolve;
  });
  function close() {
    if (stopping) return done;
    stopping = true;
    cancel.abort();
    clearInterval(timer);
    const drain = listener.listening
      ? new Promise<void>((resolve) => listener.close(() => resolve()))
      : Promise.resolve();
    for (const socket of sockets) socket.destroy();
    void Promise.allSettled([drain, agent.stop(), jobs.shutdown()]).then(
      (results) =>
        finish(
          results.every((r) => r.status === "fulfilled") &&
            jobs.list().every((j) => j.state === "exited")
            ? "closed"
            : "unconfirmed",
        ),
    );
    return done;
  }
  try {
    await consume(ledger, nonce);
    requireLease(live());
    const bootstrap = await agent.start();
    requireLease(live());
    listener.listen(listen.port, listen.host);
    await once(listener, "listening");
    listener.on("error", close);
    requireLease(live());
    timer = setInterval(() => {
      if (!live()) void close();
    }, 100);
    return { done, close, bootstrapPort: bootstrap.port };
  } catch (error) {
    await close();
    throw error;
  }
}
