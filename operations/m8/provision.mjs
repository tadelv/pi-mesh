// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import {
  randomBytes,
  randomInt,
  randomUUID,
  X509Certificate,
} from "node:crypto";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { codecClient } from "./origin.mjs";
const run = promisify(execFile);
const host = "192.168.12.100",
  source = "192.168.12.173";
async function credentials(signal) {
  const cwd = await mkdtemp(join(tmpdir(), "codec-"));
  try {
    const ssl = (...args) =>
      run("/opt/homebrew/bin/openssl", args, {
        cwd,
        signal,
        timeout: 4000,
        env: { PATH: "/usr/bin:/bin" },
      });
    const key = [
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
    ];
    await ssl(
      "req",
      "-x509",
      ...key,
      "-days",
      "1",
      "-subj",
      "/CN=codec",
      "-keyout",
      "ca.key",
      "-out",
      "ca.pem",
      "-addext",
      "basicConstraints=critical,CA:TRUE",
    );
    const ca = await readFile(join(cwd, "ca.pem"), "utf8");
    async function leaf(ip, role) {
      await ssl(
        "req",
        "-new",
        ...key,
        "-subj",
        "/CN=" + role,
        "-keyout",
        "leaf.key",
        "-out",
        "leaf.csr",
      );
      await writeFile(
        join(cwd, "ext"),
        `subjectAltName=IP:${ip}\nextendedKeyUsage=${role}Auth\nbasicConstraints=critical,CA:FALSE\n`,
      );
      await ssl(
        "x509",
        "-req",
        "-in",
        "leaf.csr",
        "-CA",
        "ca.pem",
        "-CAkey",
        "ca.key",
        "-CAcreateserial",
        "-days",
        "1",
        "-extfile",
        "ext",
        "-out",
        "leaf.pem",
      );
      const cert = await readFile(join(cwd, "leaf.pem"), "utf8");
      return {
        pin: {
          host: ip,
          fingerprint256: new X509Certificate(cert).fingerprint256,
        },
        tls: { ca, cert, key: await readFile(join(cwd, "leaf.key"), "utf8") },
      };
    }
    return {
      server: await leaf(host, "server"),
      client: await leaf(source, "client"),
    };
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
export function provision(signal, supervisor) {
  if (!/^[a-f0-9]{64}$/.test(supervisor)) throw Error("Invalid supervisor");
  const nonce = randomUUID(),
    id = randomUUID(),
    peerId = randomUUID();
  let started = false,
    link,
    exit,
    invoke,
    project,
    closing = false;
  const live = () => !closing && !signal.aborted;
  function revoke() {
    closing = true;
    link?.stdin.end();
  }
  async function start() {
    if (started || !live()) throw Error("Grant spent");
    started = true;
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(18000)]);
    const { server, client } = await credentials(timeout);
    timeout.throwIfAborted();
    if (!live()) throw Error("Cancelled");
    const common = {
      nonce,
      local: peerId,
      control: id,
      credential: randomBytes(32).toString("hex"),
      expires: Date.now() + 330000,
      listen: { ...server.pin, port: randomInt(39000, 48000) },
    };
    const child = spawn(
      "/usr/bin/ssh",
      [
        "-T",
        "-oBatchMode=yes",
        "-oStrictHostKeyChecking=yes",
        "-oClearAllForwardings=yes",
        "-oForwardAgent=no",
        "-oControlMaster=no",
        "-oControlPath=none",
        "-oConnectTimeout=6",
        "-oServerAliveInterval=10",
        "-oServerAliveCountMax=2",
        "artemis",
        `exec /opt/homebrew/bin/node /Users/vid/.local/share/pi-mesh-m8/${supervisor}/supervisor.mjs`,
      ],
      { stdio: ["pipe", "pipe", "ignore"] },
    );
    link = child;
    const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]();
    exit = once(child, "close").then(
      ([code]) => code === 0,
      () => false,
    );
    child.stdin.on("error", revoke);
    signal.addEventListener("abort", revoke, { once: true });
    timeout.addEventListener(
      "abort",
      () => {
        if (!invoke) revoke();
      },
      { once: true },
    );
    child.stdin.write(
      JSON.stringify({ ...common, client: client.pin, tls: server.tls }) + "\n",
    );
    const ready = JSON.parse((await lines.next()).value);
    timeout.throwIfAborted();
    if (
      !live() ||
      ready.nonce !== nonce ||
      ready.state !== "ready" ||
      !/^\/Users\/vid\/\.local\/share\/pi-mesh-m8\/state\/job-[A-Za-z0-9]{6}\/project$/.test(
        ready.cwd,
      )
    )
      throw Error("Unconfirmed service");
    project = ready.cwd;
    invoke = codecClient({ ...common, tls: client.tls }, signal);
  }
  return {
    nonce,
    id,
    peerId,
    start,
    get project() {
      return project;
    },
    call: (skill, input) => {
      if (!invoke || !live()) throw Error("Service unavailable");
      return invoke(skill, input);
    },
    close: async () => {
      signal.removeEventListener("abort", revoke);
      revoke();
      if (!exit) return true;
      const ok = await Promise.race([
        exit,
        delay(16000, false, { ref: false }),
      ]);
      if (!ok) link.kill("SIGTERM");
      return ok;
    },
  };
}
