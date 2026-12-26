// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * M1.3 slice 2 (ADR 0024): extension client for the local-only
 * `session.presence` skill.
 *
 * The client registers the current Pi session over the existing authenticated
 * loopback client (`sendSkill` + the agent's credential loaders). It never
 * opens a listener, never writes a transcript, and never creates credentials
 * on startup: when the credentials or swarm key are not configured the client
 * reports `unavailable` and sends nothing.
 *
 * Lifecycle: register by default, renew every 15 s on an unref'd timer,
 * re-register when a renew answers `{ active: false }` (lease expired or the
 * daemon restarted), withdraw on clean shutdown and on opt-out. Every change
 * is serialized and tagged with a generation so a slow reply from an earlier
 * registration/renewal cannot resurrect a state the user or a session switch
 * already replaced.
 *
 * This is a collaboration signal, not an inbound privacy or sandbox claim.
 */

import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import {
  isUuid,
  loadSwarmKey,
  sendSkill as agentSendSkill,
  type PeerIdentity,
  type PeerRecord,
} from "@pi-mesh/agent";
import { resolveLocalPort, type MeshCredentials } from "./mesh.ts";

export const PRESENCE_SKILL = "session.presence";
export const PRESENCE_RENEW_INTERVAL_MS = 15_000;
export const PRESENCE_CALL_TIMEOUT_MS = 2_000;

export type PresenceState =
  "off" | "pending" | "active" | "inactive" | "unconfirmed" | "unavailable";

export interface PresenceStatus {
  state: PresenceState;
  sessionId?: string;
  instanceId?: string;
  detail: string;
}

export interface PresenceTimer {
  unref?(): void;
  cancel(): void;
}

/**
 * A 15 s renewal interval that never keeps the Pi process alive on its own.
 * Exported so a deterministic test can pin the interval and the unref call.
 */
export function defaultPresenceTimer(
  callback: () => void,
  intervalMs: number,
): PresenceTimer {
  const handle = setInterval(callback, intervalMs);
  if (typeof handle.unref === "function") handle.unref();
  return { cancel: () => clearInterval(handle) };
}

export interface PresenceDeps {
  loadCredentials(): Promise<MeshCredentials>;
  localPort(): number;
  sendSkill(
    peer: PeerRecord,
    skill: string,
    input: unknown,
    options: MeshCredentials & { timeoutMs: number },
  ): Promise<unknown>;
  renewIntervalMs?: number;
  callTimeoutMs?: number;
  createInstanceId?: () => string;
  timerFactory?: (callback: () => void, intervalMs: number) => PresenceTimer;
}

/**
 * Read an existing identity without ever minting one. The agent package exports
 * no read-only identity loader (only `loadOrCreateIdentity`, which would mint a
 * fresh credentials file if the file vanished between an existence check and
 * the load), so read and validate the file here with no filesystem writes.
 */
async function readExistingIdentity(
  credentialsPath: string,
): Promise<PeerIdentity> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(credentialsPath, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error(
        `Malformed identity credentials at ${credentialsPath}: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
  const peerId =
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as { peerId?: unknown }).peerId
      : undefined;
  if (typeof peerId !== "string" || !isUuid(peerId)) {
    throw new Error(
      `Malformed identity credentials at ${credentialsPath}: credentials must contain a UUID peerId`,
    );
  }
  return { peerId, name: process.env.PI_MESH_NAME ?? hostname() };
}

/**
 * Load already-configured credentials without ever minting a new identity.
 * Starting Pi with the mesh extension but without pi-mesh configured therefore
 * never creates `~/.pi-mesh/credentials.json`.
 */
export async function loadExistingPresenceCredentials(
  paths: { credentialsPath?: string; swarmKeyPath?: string } = {},
): Promise<MeshCredentials> {
  const credentialsPath =
    paths.credentialsPath ?? join(homedir(), ".pi-mesh", "credentials.json");
  const swarmKeyPath =
    paths.swarmKeyPath ?? join(homedir(), ".pi-mesh", "swarm.key");
  const [identity, swarmKey] = await Promise.all([
    readExistingIdentity(credentialsPath),
    loadSwarmKey(swarmKeyPath),
  ]);
  return { identity, swarmKey };
}

export function defaultPresenceDeps(): PresenceDeps {
  return {
    loadCredentials: () => loadExistingPresenceCredentials(),
    localPort: () => resolveLocalPort(),
    sendSkill(peer, skill, input, options) {
      return agentSendSkill(peer, skill, input, options);
    },
  };
}

interface Target {
  sessionId: string;
  instanceId: string;
}

type WithdrawOutcome =
  { status: "confirmed" } | { status: "failed"; message: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function codeOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "number" ? code : undefined;
}

function parseActive(value: unknown): boolean | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const active = (value as { active?: unknown }).active;
  return typeof active === "boolean" ? active : undefined;
}

function isUnsupported(code: number): boolean {
  return code === -32004 || code === -32601;
}

export function describePresenceStatus(status: PresenceStatus): string {
  const where = status.sessionId ? ` for session ${status.sessionId}` : "";
  return `mesh: session presence ${status.state}${where}: ${status.detail}`;
}

export class SessionPresenceClient {
  private readonly deps: PresenceDeps;
  private readonly renewIntervalMs: number;
  private readonly callTimeoutMs: number;
  private readonly createInstanceId: () => string;
  private readonly timerFactory: (
    callback: () => void,
    intervalMs: number,
  ) => PresenceTimer;

  // Capture once: renew and withdrawal must address the original lease.
  private readonly broker = process.env.PI_MESH_PRESENCE_BROKER;
  private target: Target | undefined;
  private shownTarget: Target | undefined;
  private desired: "on" | "off" = "off";
  private supported = true;
  private generation = 0;
  private state: PresenceState = "off";
  private detail = "session presence is off";
  private timer: PresenceTimer | undefined;
  private queue: Promise<void> = Promise.resolve();

  constructor(deps: PresenceDeps = defaultPresenceDeps()) {
    this.deps = deps;
    this.renewIntervalMs = deps.renewIntervalMs ?? PRESENCE_RENEW_INTERVAL_MS;
    this.callTimeoutMs = deps.callTimeoutMs ?? PRESENCE_CALL_TIMEOUT_MS;
    this.createInstanceId = deps.createInstanceId ?? randomUUID;
    this.timerFactory = deps.timerFactory ?? defaultPresenceTimer;
  }

  /** Resolves when every already-queued presence operation has settled. */
  whenIdle(): Promise<void> {
    return this.queue;
  }

  status(): PresenceStatus {
    const shown = this.shownTarget;
    return {
      state: this.state,
      ...(shown === undefined
        ? {}
        : { sessionId: shown.sessionId, instanceId: shown.instanceId }),
      detail: this.detail,
    };
  }

  /** Register the current Pi session by default (session start / reload). */
  start(sessionId: string | undefined): Promise<void> {
    const id = sessionId?.trim();
    if (id === undefined || id === "") {
      this.desired = "off";
      this.stopTimer();
      this.setStatus(
        "unavailable",
        "no Pi session id is available; session presence was not registered",
      );
      return Promise.resolve();
    }
    if (
      this.desired === "on" &&
      this.target?.sessionId === id &&
      this.state === "active"
    ) {
      this.ensureTimer();
      return Promise.resolve();
    }
    const previous = this.target;
    const reuse = previous !== undefined && previous.sessionId === id;
    const target: Target = reuse
      ? previous
      : { sessionId: id, instanceId: this.createInstanceId() };
    const gen = ++this.generation;
    this.desired = "on";
    this.supported = true;
    this.target = target;
    this.shownTarget = target;
    this.stopTimer();
    this.setStatus("pending", "registering session presence");
    return this.enqueue(async () => {
      if (!reuse && previous !== undefined) {
        // Switching sessions: withdraw the previous lease best-effort before
        // registering the new one. Cleanup must run even when a newer command
        // superseded this generation, otherwise a cancelled switch would leave
        // the old lease registered until it expires.
        await this.withdrawOnce(previous);
      }
      if (this.generation !== gen || this.desired !== "on") return;
      await this.register(target, gen);
      if (this.generation === gen && this.desired === "on" && this.supported) {
        this.ensureTimer();
      }
    });
  }

  /**
   * Opt out of mesh live presence for the current session: local participation
   * is off immediately and the withdrawal is best-effort over loopback.
   */
  optOut(): Promise<void> {
    const gen = ++this.generation;
    this.desired = "off";
    this.stopTimer();
    const target = this.target;
    if (target === undefined) {
      if (this.state !== "unconfirmed") {
        this.setStatus(
          "off",
          "outbound mesh tools disabled; no session presence registered",
        );
      }
      return Promise.resolve();
    }
    this.setStatus(
      "unconfirmed",
      "outbound mesh tools disabled locally; withdrawing session presence",
    );
    return this.enqueue(async () => {
      const outcome = await this.withdrawOnce(target);
      if (this.generation !== gen) return;
      if (outcome.status === "confirmed") {
        this.clearTarget(target);
        this.setStatus(
          "off",
          "outbound mesh tools disabled; session presence withdrawn",
        );
        return;
      }
      this.setStatus(
        "unconfirmed",
        `outbound mesh tools disabled; withdrawal unconfirmed: ${outcome.message}; any lease expires within 45s`,
      );
    });
  }

  /** Opt back in: fresh registration for the current session. */
  optIn(sessionId: string | undefined): Promise<void> {
    const id = sessionId?.trim();
    if (id === undefined || id === "") {
      this.desired = "off";
      this.stopTimer();
      this.setStatus(
        "unavailable",
        "no Pi session id is available; session presence was not registered",
      );
      return Promise.resolve();
    }
    const previous = this.target;
    const reuse = previous !== undefined && previous.sessionId === id;
    const target: Target = reuse
      ? previous
      : { sessionId: id, instanceId: this.createInstanceId() };
    const gen = ++this.generation;
    this.desired = "on";
    this.supported = true;
    this.target = target;
    this.shownTarget = target;
    this.stopTimer();
    this.setStatus("pending", "registering session presence");
    return this.enqueue(async () => {
      if (!reuse && previous !== undefined) {
        await this.withdrawOnce(previous);
      }
      if (this.generation !== gen || this.desired !== "on") return;
      await this.register(target, gen);
      if (this.generation === gen && this.desired === "on" && this.supported) {
        this.ensureTimer();
      }
    });
  }

  /**
   * Clean withdrawal for session shutdown or a session switch. Reusable: a
   * later `start` on the same extension registers the new session.
   */
  shutdown(): Promise<void> {
    const gen = ++this.generation;
    this.desired = "off";
    this.stopTimer();
    const target = this.target;
    if (target === undefined) {
      // A repeated shutdown after an unconfirmed withdrawal must not erase the
      // unconfirmed record.
      if (this.state !== "unconfirmed") {
        this.setStatus("off", "session presence withdrawn");
      }
      return Promise.resolve();
    }
    return this.enqueue(async () => {
      const outcome = await this.withdrawOnce(target);
      if (this.generation !== gen) return;
      if (outcome.status === "confirmed") {
        this.clearTarget(target);
        this.setStatus("off", "session presence withdrawn");
        return;
      }
      this.setStatus(
        "unconfirmed",
        `withdrawal unconfirmed: ${outcome.message}; any lease expires within 45s`,
      );
    });
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const run = this.queue.then(operation, operation);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private setStatus(state: PresenceState, detail: string): void {
    this.state = state;
    this.detail = detail;
  }

  private clearTarget(target: Target): void {
    if (this.target === target) this.target = undefined;
  }

  private ensureTimer(): void {
    if (this.timer !== undefined) return;
    this.timer = this.timerFactory(() => this.tick(), this.renewIntervalMs);
  }

  private stopTimer(): void {
    if (this.timer === undefined) return;
    this.timer.cancel();
    this.timer = undefined;
  }

  private peer(creds: MeshCredentials): PeerRecord {
    return {
      id: creds.identity.peerId,
      name: creds.identity.name,
      serviceType: "mesh",
      host: "127.0.0.1",
      port: this.deps.localPort(),
      txt: {},
      lastSeen: Date.now(),
    };
  }

  private call(
    creds: MeshCredentials,
    action: "register" | "renew" | "withdraw",
    target: Target,
  ): Promise<unknown> {
    return this.deps.sendSkill(
      this.peer(creds),
      PRESENCE_SKILL,
      {
        action,
        session_id: target.sessionId,
        instance_id: target.instanceId,
        ...(this.broker === undefined ? {} : { broker: this.broker }),
      },
      { ...creds, timeoutMs: this.callTimeoutMs },
    );
  }

  private async register(target: Target, gen: number): Promise<void> {
    if (this.generation !== gen) return;
    let creds: MeshCredentials;
    try {
      creds = await this.deps.loadCredentials();
    } catch (error) {
      if (this.generation !== gen) return;
      this.supported = false;
      this.stopTimer();
      this.setStatus(
        "unavailable",
        `no pi-mesh credentials or swarm key configured (${messageOf(error)}); no credentials were generated`,
      );
      return;
    }
    if (this.generation !== gen) return;
    let raw: unknown;
    try {
      raw = await this.call(creds, "register", target);
    } catch (error) {
      if (this.generation !== gen) return;
      this.handleCallFailure("register", error);
      return;
    }
    if (this.generation !== gen) return;
    const active = parseActive(raw);
    if (active === undefined) {
      this.setStatus(
        "unconfirmed",
        "registration unconfirmed: the local agent returned an unrecognised reply",
      );
      return;
    }
    if (active) {
      this.setStatus("active", "session presence registered");
      return;
    }
    this.setStatus(
      "inactive",
      "the daemon refused registration (another instance holds this session or the lease table is full)",
    );
  }

  private async renew(target: Target, gen: number): Promise<void> {
    if (this.generation !== gen) return;
    let creds: MeshCredentials;
    try {
      creds = await this.deps.loadCredentials();
    } catch (error) {
      if (this.generation !== gen) return;
      this.supported = false;
      this.stopTimer();
      this.setStatus(
        "unavailable",
        `no pi-mesh credentials or swarm key configured (${messageOf(error)}); no credentials were generated`,
      );
      return;
    }
    if (this.generation !== gen) return;
    let raw: unknown;
    try {
      raw = await this.call(creds, "renew", target);
    } catch (error) {
      if (this.generation !== gen) return;
      this.handleCallFailure("renew", error);
      return;
    }
    if (this.generation !== gen) return;
    const active = parseActive(raw);
    if (active === undefined) {
      this.setStatus(
        "unconfirmed",
        "renew unconfirmed: the local agent returned an unrecognised reply",
      );
      return;
    }
    if (active) {
      this.setStatus("active", "session presence renewed");
      return;
    }
    // Missing/expired lease (daemon restarted or expiry): register again.
    await this.register(target, gen);
  }

  /**
   * Best-effort withdrawal of one specific target. Deliberately independent of
   * the current generation: cleanup of a superseded target must still run.
   */
  private async withdrawOnce(target: Target): Promise<WithdrawOutcome> {
    let creds: MeshCredentials;
    try {
      creds = await this.deps.loadCredentials();
    } catch (error) {
      return { status: "failed", message: messageOf(error) };
    }
    let raw: unknown;
    try {
      raw = await this.call(creds, "withdraw", target);
    } catch (error) {
      return { status: "failed", message: messageOf(error) };
    }
    const active = parseActive(raw);
    if (active === undefined) {
      return {
        status: "failed",
        message: "the local agent returned an unrecognised reply",
      };
    }
    if (active !== false) {
      return {
        status: "failed",
        message: "the local agent reported the lease is still active",
      };
    }
    return { status: "confirmed" };
  }

  private handleCallFailure(
    action: "register" | "renew",
    error: unknown,
  ): void {
    const code = codeOf(error);
    if (
      code !== undefined &&
      (isUnsupported(code) || code === -32100 || code === -32602)
    ) {
      this.supported = false;
      this.stopTimer();
      if (isUnsupported(code)) {
        this.setStatus(
          "unavailable",
          `the local daemon does not support ${PRESENCE_SKILL} (code ${code}); nothing was registered`,
        );
      } else {
        this.setStatus(
          "unavailable",
          `the local daemon refused ${PRESENCE_SKILL} (code ${code}): ${messageOf(error)}`,
        );
      }
      return;
    }
    const label = action === "renew" ? "renew" : "registration";
    this.setStatus(
      "unconfirmed",
      `${label} unconfirmed: ${messageOf(error)}; will retry`,
    );
  }

  private tick(): void {
    const target = this.target;
    const gen = this.generation;
    if (
      this.desired !== "on" ||
      !this.supported ||
      target === undefined ||
      this.state === "off"
    ) {
      return;
    }
    void this.enqueue(async () => {
      if (
        this.generation !== gen ||
        this.desired !== "on" ||
        !this.supported ||
        this.target !== target
      ) {
        return;
      }
      await this.renew(target, gen);
    });
  }
}
