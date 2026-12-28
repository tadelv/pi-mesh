// SPDX-License-Identifier: GPL-3.0-or-later

import { X509Certificate } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { RequestOptions } from "node:https";
import { isIP } from "node:net";
import { dirname, resolve } from "node:path";
import {
  checkServerIdentity,
  createSecureContext,
  type TLSSocket,
} from "node:tls";
import { canonicalId } from "./canonical-id.js";

interface Endpoint {
  readonly host: string;
  readonly port: number;
}

interface Binding extends Endpoint {
  readonly fingerprint256: string;
}

export interface RoamDiscoveryRow {
  readonly id: string;
  readonly serviceType?: "mesh" | "control";
  readonly expiresAt?: number;
}

declare const configBrand: unique symbol;
export interface RoamTlsConfig {
  readonly [configBrand]: true;
  readonly peerIds: readonly string[];
}

declare const peerBrand: unique symbol;
export interface RoamTlsPeer {
  readonly [peerBrand]: true;
  readonly transport: "roam-tls";
  readonly id: string;
}

const configs = new WeakMap<
  RoamTlsConfig,
  {
    credentials: {
      ca: Buffer;
      cert: Buffer;
      key: Buffer;
      minVersion: "TLSv1.2";
    };
    listen: Endpoint | undefined;
    bindings: ReadonlyMap<string, Binding>;
    idsByPin: ReadonlyMap<string, string>;
  }
>();
const targets = new WeakMap<
  RoamTlsPeer,
  {
    config: RoamTlsConfig;
    expiresAt: number;
    verified: boolean;
  }
>();

function object(
  value: unknown,
  fields: readonly string[],
  label: string,
): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !fields.includes(key))
  ) {
    throw new TypeError(`Invalid Roam TLS ${label}`);
  }
  return value as Record<string, unknown>;
}

function endpoint(
  { host: rawHost, port }: Record<string, unknown>,
  bind: boolean,
): Endpoint {
  if (
    typeof rawHost !== "string" ||
    typeof port !== "number" ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  )
    throw new TypeError("Invalid Roam TLS host or port");
  let host = rawHost;
  const ip = isIP(host);
  if (ip === 6 && !host.includes("%")) {
    host = new URL(`https://[${host}]`).hostname.slice(1, -1);
  } else if (ip !== 4) {
    if (
      bind ||
      !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(
        host,
      )
    ) {
      throw new TypeError(
        "Invalid Roam TLS host (use a specific IP or a peer DNS name)",
      );
    }
    host = host.toLowerCase();
    if (new URL(`https://${host}`).hostname !== host)
      throw new TypeError("Invalid Roam TLS DNS name");
  }
  if (host === "0.0.0.0" || host === "::" || host === "::ffff:0:0") {
    throw new TypeError("Roam TLS requires a specific address, not a wildcard");
  }
  return { host, port };
}

function validNow(from: string, to: string): boolean {
  const now = Date.now();
  return Date.parse(from) <= now && now < Date.parse(to);
}

/** Read only operator-owned files; no TLS or application settings come from discovery. */
export async function loadRoamTlsConfig(path: string): Promise<RoamTlsConfig> {
  const source = resolve(path);
  const json = object(
    JSON.parse(await readFile(source, "utf8")) as unknown,
    ["caFile", "certFile", "keyFile", "listen", "peers"],
    "configuration",
  );
  const listen =
    json.listen === undefined
      ? undefined
      : endpoint(
          object(json.listen, ["host", "port"], "listen endpoint"),
          true,
        );
  if (!Array.isArray(json.peers))
    throw new TypeError("Roam TLS peers must be an array");
  const bindings = new Map<string, Binding>();
  const idsByPin = new Map<string, string>();
  const canonicalIds = new Set<string>();
  const endpoints = new Set<string>();
  for (const raw of json.peers as unknown[]) {
    const entry = object(
      raw,
      ["id", "host", "port", "fingerprint256"],
      "peer binding",
    );
    const { id, fingerprint256 } = entry;
    if (
      typeof id !== "string" ||
      !/^[a-z0-9][a-z0-9._:-]{0,127}$/i.test(id) ||
      typeof fingerprint256 !== "string" ||
      !/^(?:[\da-f]{2}:){31}[\da-f]{2}$/i.test(fingerprint256)
    ) {
      throw new TypeError(
        "Invalid Roam TLS peer ID or SHA-256 leaf fingerprint",
      );
    }
    const pin = fingerprint256.toUpperCase();
    const target = endpoint(entry, false);
    const address = `${target.host}:${target.port}`;
    const canonical = canonicalId(id);
    if (
      canonicalIds.has(canonical) ||
      idsByPin.has(pin) ||
      endpoints.has(address)
    ) {
      throw new TypeError(
        "Conflicting Roam TLS peer IDs, fingerprints or endpoints",
      );
    }
    canonicalIds.add(canonical);
    endpoints.add(address);
    bindings.set(id, { ...target, fingerprint256: pin });
    idsByPin.set(pin, id);
  }
  const loadFile = (field: string) => {
    const file = json[field];
    if (typeof file !== "string" || file.trim() === "" || file.includes("\0")) {
      throw new TypeError(`Roam TLS requires ${field}`);
    }
    return readFile(resolve(dirname(source), file));
  };
  const [ca, cert, key] = await Promise.all([
    loadFile("caFile"),
    loadFile("certFile"),
    loadFile("keyFile"),
  ]);
  const caText = ca.toString("utf8");
  const pem = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
  const caCerts = caText.match(pem);
  if (
    !caCerts ||
    caText.replace(pem, "").trim() !== "" ||
    caCerts.some((value) => !new X509Certificate(value).ca)
  ) {
    throw new TypeError("Roam TLS caFile must contain PEM CA certificates");
  }
  const leaf = new X509Certificate(cert);
  if (
    leaf.ca ||
    !validNow(leaf.validFrom, leaf.validTo) ||
    idsByPin.has(leaf.fingerprint256)
  ) {
    throw new TypeError(
      "Roam TLS local certificate must be a current, distinct leaf",
    );
  }
  const credentials = { ca, cert, key, minVersion: "TLSv1.2" } as const;
  createSecureContext(credentials); // Parse PEM and verify the local cert/key match before binding.
  const config = Object.freeze({
    peerIds: Object.freeze([...bindings.keys()]),
  }) as RoamTlsConfig;
  configs.set(config, { credentials, listen, bindings, idsByPin });
  return config;
}

function configData(config: RoamTlsConfig) {
  const data = configs.get(config);
  if (data === undefined)
    throw new TypeError("Load Roam TLS config with loadRoamTlsConfig");
  return data;
}

export function resolveRoamTlsPeer(
  rows: readonly RoamDiscoveryRow[],
  id: string,
  config: RoamTlsConfig,
): RoamTlsPeer | undefined {
  if (!configData(config).bindings.has(id)) return undefined;
  const matches = rows.filter((row) => row.id === id);
  const row = matches[0];
  if (
    matches.length !== 1 ||
    row?.serviceType !== "mesh" ||
    typeof row.expiresAt !== "number" ||
    !Number.isFinite(row.expiresAt) ||
    row.expiresAt <= Date.now()
  )
    return undefined;
  const peer = Object.freeze({ transport: "roam-tls", id }) as RoamTlsPeer;
  targets.set(peer, { config, expiresAt: row.expiresAt, verified: false });
  return peer;
}

function currentTarget(peer: RoamTlsPeer, config: RoamTlsConfig) {
  const target = targets.get(peer);
  if (target?.config !== config || target.expiresAt <= Date.now()) {
    throw new Error(
      "Roam TLS peer unavailable: current discovery and matching configuration required",
    );
  }
  return target;
}

export function markRoamTlsVerified(
  peer: RoamTlsPeer,
  config: RoamTlsConfig,
  verified: boolean,
): void {
  currentTarget(peer, config).verified = verified;
}

export function roamTlsRequest(
  peer: RoamTlsPeer,
  config: RoamTlsConfig,
  rpc: boolean,
): RequestOptions {
  const target = currentTarget(peer, config);
  if (rpc && !target.verified)
    throw new Error("Roam TLS requires a successful peer handshake");
  const { bindings, credentials } = configData(config);
  const { host, port, fingerprint256 } = bindings.get(peer.id)!;
  return {
    ...credentials,
    hostname: host,
    port,
    rejectUnauthorized: true,
    agent: false,
    checkServerIdentity: (_hostname, certificate) => {
      const error = checkServerIdentity(host, certificate);
      if (error) return error;
      if (
        certificate.fingerprint256 !== fingerprint256 ||
        (!isIP(host) &&
          !new X509Certificate(certificate.raw).checkHost(host, {
            subject: "never",
          }))
      ) {
        return new Error(
          "Roam TLS server certificate does not match the operator binding",
        );
      }
      return undefined;
    },
  };
}

export function roamTlsListener(config: RoamTlsConfig, localId: string) {
  const { listen, bindings, credentials, idsByPin } = configData(config);
  if (
    !listen ||
    [...bindings.keys()].some((id) => canonicalId(id) === canonicalId(localId))
  ) {
    throw new TypeError(
      "Roam TLS needs a listen endpoint and must not map the local peer ID",
    );
  }
  return {
    listen,
    options: { ...credentials, requestCert: true, rejectUnauthorized: true },
    peerId(socket: TLSSocket): string | undefined {
      if (!socket.authorized) return undefined;
      const cert = socket.getPeerCertificate();
      if (!cert?.fingerprint256 || !validNow(cert.valid_from, cert.valid_to))
        return undefined;
      return idsByPin.get(cert.fingerprint256);
    },
  };
}
