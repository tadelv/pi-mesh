// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { randomUUID, X509Certificate } from "node:crypto";
import { request } from "node:https";
import { isIPv4 } from "node:net";
import { Buffer } from "node:buffer";
import { signedHeaders } from "../../packages/agent/dist/auth.js";
import { isPlainUuid } from "../../packages/agent/dist/sessions.js";
// Transport only. Server-side controller holds this capability, never a browser.
export function codecClient(
  { control, local, credential, expires, listen, tls },
  signal,
) {
  const { host, port, fingerprint256 } = listen;
  if (
    !isIPv4(host) ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    !Number.isSafeInteger(expires) ||
    expires - Date.now() > 1020000 ||
    !isPlainUuid(control) ||
    !isPlainUuid(local) ||
    control === local ||
    !/^[a-f0-9]{64}$/.test(credential)
  )
    throw Error("Invalid codec endpoint");
  const key = Buffer.from(credential, "hex");
  const active = () => {
    signal.throwIfAborted();
    if (Date.now() >= expires) throw Error("Expired grant");
  };
  const allowed = new Set([
    "process.list",
    "process.spawn",
    "process.stop",
    "session.abort",
    "session.queue",
    "session.enqueue",
    "session.decisions",
    "session.decision.respond",
    "session.read",
  ]);
  return async (skill, input) => {
    active();
    if (!allowed.has(skill)) throw Error("Unknown codec operation");
    const id = randomUUID();
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "message/send",
      params: {
        message: {
          messageId: randomUUID(),
          role: "ROLE_USER",
          parts: [{ data: { skill, input } }],
        },
      },
    });
    const headers = signedHeaders(
      key,
      { peerId: control, name: "Codec controller" },
      { method: "POST", path: "/", recipientPeerId: local, body },
    );
    const timeout = AbortSignal.timeout(
      Math.max(1, Math.min(12000, expires - Date.now())),
    );
    const data = await new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: host,
          port,
          path: "/",
          method: "POST",
          headers: {
            ...headers,
            "A2A-Version": "1.0",
            "content-type": "application/json",
          },
          agent: false,
          minVersion: "TLSv1.3",
          ca: tls.ca,
          cert: tls.cert,
          key: tls.key,
          rejectUnauthorized: true,
          signal: AbortSignal.any([signal, timeout]),
          checkServerIdentity: (_, cert) => {
            if (
              cert.fingerprint256 !== fingerprint256 ||
              new X509Certificate(cert.raw).checkIP(host) !== host
            )
              return Error("Wrong codec destination");
          },
        },
        async (res) => {
          try {
            if (res.statusCode !== 200) throw Error("Codec transport refused");
            const chunks = [];
            let bytes = 0;
            for await (const chunk of res) {
              bytes += chunk.length;
              if (bytes > 262144) throw Error("Codec response overflow");
              chunks.push(chunk);
            }
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch (error) {
            res.destroy();
            reject(error);
          }
        },
      );
      req.on("error", reject);
      req.end(body);
    });
    active();
    if (data.id !== id || data.jsonrpc !== "2.0" || data.error)
      throw Error("Unconfirmed codec response");
    const parts = (data.result?.message ?? data.result?.task?.status?.message)
      ?.parts;
    if (parts?.length !== 1 || !parts[0]?.data?.result)
      throw Error("Missing codec result");
    return parts[0].data.result;
  };
}
