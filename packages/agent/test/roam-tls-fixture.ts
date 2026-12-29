// SPDX-License-Identifier: GPL-3.0-or-later

import { execFileSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { request, type RequestOptions } from "node:https";
import { createServer } from "node:net";
import { join } from "node:path";

export const loopback = "127.0.0.1";

// Keep the assertion label even if a refusal unexpectedly succeeds.
export function refusal(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    (result) => ({ unexpectedSuccess: result }),
    (error: unknown) => error,
  );
}

export async function reserveLoopbackPort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, loopback, resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing fixture port");
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

export function tlsJson(
  port: number,
  tls: RequestOptions,
  path: string,
  value?: unknown,
  headers: Record<string, string> = {},
  timeoutMs = 1500,
) {
  const body = value === undefined ? undefined : JSON.stringify(value);
  return new Promise<{
    status: number;
    body: Record<string, unknown> | string;
  }>((resolve, reject) => {
    const req = request(
      {
        ...tls,
        agent: false,
        hostname: loopback,
        port,
        path,
        method: body === undefined ? "GET" : "POST",
        headers: {
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                "content-length": String(Buffer.byteLength(body)),
              }),
          ...headers,
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            status: response.statusCode ?? 0,
            body: text.startsWith("{")
              ? (JSON.parse(text) as Record<string, unknown>)
              : text,
          });
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(timeoutMs, () =>
      req.destroy(new Error("fixture request timed out")),
    );
    req.end(body);
  });
}

export async function tempLoopbackPort() {
  const { port, close } = await reserveLoopbackPort();
  await close();
  return port;
}

/** Generate keys and certificates inside the test's temporary directory only. */
export async function makeRoamPki(dir: string) {
  const run = (...args: string[]) =>
    execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  await Promise.all([
    writeFile(join(dir, "index"), ""),
    writeFile(join(dir, "serial"), "20\n"),
    writeFile(
      join(dir, "openssl.cnf"),
      `[req]
distinguished_name = dn
[dn]
[ca]
basicConstraints = critical,CA:true
keyUsage = critical,keyCertSign,cRLSign
[leaf]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth,clientAuth
subjectAltName = IP:127.0.0.1
[issuer]
database = index
serial = serial
new_certs_dir = .
certificate = ca.pem
private_key = ca.key
policy = names
default_md = sha256
[names]
commonName = supplied
`,
    ),
  ]);
  const keyArgs = [
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-pkeyopt",
    "ec_param_enc:named_curve",
    "-nodes",
  ];
  for (const root of ["ca", "other"]) {
    run(
      "req",
      "-x509",
      "-sha256",
      ...keyArgs,
      "-config",
      "openssl.cnf",
      "-extensions",
      "ca",
      "-days",
      "1",
      "-subj",
      `/CN=${root}-test`,
      "-keyout",
      `${root}.key`,
      "-out",
      `${root}.pem`,
    );
  }
  async function leaf(name: string, root = "ca", expired = false) {
    run(
      "req",
      "-new",
      ...keyArgs,
      "-config",
      "openssl.cnf",
      "-subj",
      `/CN=${name}-test`,
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.csr`,
    );
    if (expired) {
      run(
        "ca",
        "-batch",
        "-notext",
        "-config",
        "openssl.cnf",
        "-name",
        "issuer",
        "-extensions",
        "leaf",
        "-startdate",
        "20000101000000Z",
        "-enddate",
        "20010101000000Z",
        "-in",
        `${name}.csr`,
        "-out",
        `${name}.pem`,
      );
    } else {
      run(
        "x509",
        "-sha256",
        "-req",
        "-in",
        `${name}.csr`,
        "-CA",
        `${root}.pem`,
        "-CAkey",
        `${root}.key`,
        "-CAcreateserial",
        "-days",
        "1",
        "-extfile",
        "openssl.cnf",
        "-extensions",
        "leaf",
        "-out",
        `${name}.pem`,
      );
    }
    const [cert, key] = await Promise.all([
      readFile(join(dir, `${name}.pem`)),
      readFile(join(dir, `${name}.key`)),
    ]);
    return {
      cert,
      key,
      fingerprint256: new X509Certificate(cert).fingerprint256,
    };
  }
  const [agent, client, unmapped, terminal, untrusted, expired, ca, otherCa] =
    await Promise.all([
      leaf("agent"),
      leaf("client"),
      leaf("unmapped"),
      leaf("terminal"),
      leaf("untrusted", "other"),
      leaf("expired", "ca", true),
      readFile(join(dir, "ca.pem")),
      readFile(join(dir, "other.pem")),
    ]);
  return { agent, client, unmapped, terminal, untrusted, expired, ca, otherCa };
}

export function writeRoamConfig(
  dir: string,
  leaf: string,
  fields: Record<string, unknown>,
  fileName = `${leaf}.json`,
) {
  const path = join(dir, fileName);
  return writeFile(
    path,
    JSON.stringify({
      caFile: "ca.pem",
      certFile: `${leaf}.pem`,
      keyFile: `${leaf}.key`,
      ...fields,
    }),
    { mode: 0o600 },
  ).then(() => path);
}
