// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * A pi-intercom broker client with no dependency on the pi-intercom package
 * (ADR 0023 decision 7).
 *
 * NO COMMAND INGRESS. The broker socket has no authentication - any same-UID
 * process, including any unrelated Pi session, can talk to it - so nothing
 * that arrives over this socket is ever executed, relayed to a peer, or
 * treated as authority. Broker replies and receipts are consumed as
 * untrusted data: this module only SENDS (register, list, send) and reads
 * back the replies those requests correlate. An unsolicited broker frame
 * (a `message`, `presence_update`, `session_joined`, ...) is ignored, never
 * dispatched. That is the rule that keeps the broker from becoming the
 * unauthenticated local route AGENTS.md forbids: the mesh never accepts a
 * command over this socket.
 *
 * Wire (from the pi-intercom v0.18.1 study, ADR 0023): a `node:net` socket
 * carrying 4-byte big-endian length + JSON frames with a 1 MiB cap, replies
 * correlated by `requestId` (health, list) or `message.id` (send).
 */

import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { connect, type Socket } from "node:net";
import { ErrorCode, PiMeshError } from "@pi-mesh/shared";

/** The frame cap the broker enforces (broker/framing.ts). */
export const INTERCOM_MAX_FRAME_BYTES = 1024 * 1024;

/** The protocol family the health probe must answer (broker/paths.ts). */
export const INTERCOM_PROTOCOL_NAME = "pi-intercom";
export const INTERCOM_PROTOCOL_VERSION = 1;

export interface IntercomOptions {
  assertBrokers?: () => void;
  /**
   * Broker socket path. Defaults to
   * `$PI_CODING_AGENT_DIR/intercom/broker.sock`, or
   * `$HOME/.pi/agent/intercom/broker.sock` when unset (broker/paths.ts).
   */
  socketPath?: string;
  /** Optional second trusted broker, only after a successful startup probe. */
  secondarySocketPath?: string;
  /** Per-operation timeout in milliseconds. Defaults to 5000. */
  timeoutMs?: number;
  /**
   * How long a send waits for an `injected` receipt after the broker's own
   * reply before reporting `injected: false`. Defaults to 2000. Bounded:
   * an unbounded wait would hang a skill call on a recipient that never
   * answers.
   */
  receiptWaitMs?: number;
  /**
   * Whether the primary broker was healthy. The CLI probes each broker at
   * startup and passes the answer here; card, caps and dispatch then agree
   * by construction. Either healthy broker supports mesh Intercom.
   */
  available?: boolean;
}

export function hasIntercom(options?: IntercomOptions): boolean {
  return (
    options?.available === true || options?.secondarySocketPath !== undefined
  );
}

/** ADR 0031: only local configuration chooses sockets, never a peer. */
export async function probeIntercomBrokers(
  secondary = process.env.PI_MESH_INTERCOM_SECONDARY_SOCKET,
): Promise<IntercomOptions> {
  const [available, secondaryAvailable] = await Promise.all([
    probeIntercomBroker(),
    secondary !== undefined &&
      isAbsolute(secondary) &&
      process.platform !== "win32" &&
      secondary !== resolveIntercomSocketPath() &&
      probeIntercomBroker(secondary),
  ]);
  return secondaryAvailable && secondary !== undefined
    ? { available, secondarySocketPath: secondary }
    : { available };
}

export interface IntercomSession {
  id: string;
  name?: string;
  /**
   * Broker-assigned endpoint epoch for the current connection with this id.
   * Retained internally for exact-target pinning (M1.3 slice 3): the broker's
   * exact target requires BOTH targetId and targetEpoch, and a reconnect
   * gives the same id a new epoch. Never returned by `intercom.list`.
   */
  endpointEpoch?: string;
  /** Display data only (types.ts): liveness, never identity. */
  cwd: string;
  model: string;
  /** Display data only: a PID, not a job id. */
  pid: number;
  startedAt: number;
  lastActivity: number;
}

/** Exact broker target pin plus the synchronous pre-write guard. */
export interface IntercomSendPin {
  /** Exact broker session id to address; the alias `to` is never sent. */
  targetId: string;
  /** Endpoint epoch observed for that id; the broker refuses a changed epoch. */
  targetEpoch: string;
  /** Require the broker's exact-send feature and bypass disconnected mailboxes. */
  liveOnly?: boolean;
  /**
   * Synchronous guard run AFTER connect/registerSender and immediately BEFORE
   * the send frame is written. Throwing refuses before submission: no send
   * frame leaves this process. Once the frame is submitted the broker owns
   * delivery and the agent cannot recall it.
   */
  beforeWrite?: () => void;
  /** Monotonic deadline shared by the Roam send's broker operations. */
  deadlineAt?: number;
  /** A Roam notification has an independent proof path; ignore all broker replies. */
  waitForAcceptance?: (notice: string) => Promise<boolean>;
}

export type IntercomDelivery =
  "delivered" | "queued" | "unknown" | "failed" | "accepted";

export interface IntercomSendResult {
  delivery: IntercomDelivery;
  /** The broker's own reason code, passed through unchanged (e.g. E_TARGET_NOT_FOUND). */
  code?: string;
  /** The broker's own reason, passed through unchanged. */
  reason?: string;
  /**
   * True only for non-Roam Intercom when a `message_receipt` with status
   * `injected` arrives within the bounded wait. Never inferred from
   * `socket_delivered`, `queued`, or Roam `accepted` (input acceptance only).
   */
  injected: boolean;
  /**
   * Present on `unknown` only: the message may have arrived, so the caller
   * must not retry blindly.
   */
  note?: string;
}

/**
 * Resolve the broker socket path. Windows named pipes are out of scope
 * (ADR 0023): refuse with a stated reason rather than guessing a pipe name.
 */
export function resolveIntercomSocketPath(
  options: Pick<IntercomOptions, "socketPath"> = {},
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === "win32") {
    throw new PiMeshError(
      -32004,
      "intercom is unavailable on Windows: named-pipe transport is out of scope (ADR 0023)",
    );
  }
  if (options.socketPath !== undefined) return options.socketPath;
  const configured = env.PI_CODING_AGENT_DIR?.trim();
  const agentDir =
    configured !== undefined && configured.length > 0
      ? configured
      : join(home, ".pi", "agent");
  return join(agentDir, "intercom", "broker.sock");
}

/** Encode one length-prefixed frame. Exported so tests can assert the wire bytes. */
export function encodeIntercomFrame(message: unknown): Buffer {
  const json = JSON.stringify(message);
  const payloadLength = Buffer.byteLength(json, "utf8");
  if (payloadLength > INTERCOM_MAX_FRAME_BYTES) {
    throw new PiMeshError(
      -32602,
      `intercom frame of ${payloadLength} bytes exceeds the ${INTERCOM_MAX_FRAME_BYTES}-byte cap`,
    );
  }
  const frame = Buffer.allocUnsafe(4 + payloadLength);
  frame.writeUInt32BE(payloadLength, 0);
  frame.write(json, 4, payloadLength, "utf8");
  return frame;
}

type FrameHandler = (message: unknown) => void;

/**
 * Incremental frame reader for one socket: reassembles partial reads into
 * 4-byte big-endian length + JSON frames, enforcing the 1 MiB cap.
 */
export function createIntercomFrameReader(
  onMessage: FrameHandler,
  onError: (error: Error) => void,
  maxFrameBytes = INTERCOM_MAX_FRAME_BYTES,
): (chunk: Buffer) => void {
  let buffer = Buffer.alloc(0);
  return (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      if (buffer.length < 4) return;
      const payloadLength = buffer.readUInt32BE(0);
      if (payloadLength > maxFrameBytes) {
        onError(
          new Error(
            `Intercom frame length ${payloadLength} exceeds maximum ${maxFrameBytes} bytes`,
          ),
        );
        return;
      }
      if (buffer.length < 4 + payloadLength) return;
      const payload = buffer.subarray(4, 4 + payloadLength);
      buffer = buffer.subarray(4 + payloadLength);
      let message: unknown;
      try {
        message = JSON.parse(payload.toString("utf8"));
      } catch (error) {
        onError(
          new Error(
            `Failed to parse intercom message: ${error instanceof Error ? error.message : String(error)}`,
          ),
        );
        return;
      }
      try {
        onMessage(message);
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
        return;
      }
    }
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Strict shape check: a fixture must refuse what reality refuses. */
function isIntercomSessionInfo(value: unknown): value is IntercomSession {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || value.id.length === 0) return false;
  if (typeof value.cwd !== "string") return false;
  if (typeof value.model !== "string") return false;
  if (typeof value.pid !== "number") return false;
  if (typeof value.startedAt !== "number") return false;
  if (typeof value.lastActivity !== "number") return false;
  if (value.name !== undefined && typeof value.name !== "string") return false;
  if (
    value.endpointEpoch !== undefined &&
    (typeof value.endpointEpoch !== "string" ||
      value.endpointEpoch.length === 0)
  ) {
    return false;
  }
  return true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * One broker connection: connect, register the send-only identity, run one
 * operation, close. A fresh connection per skill call keeps no registration
 * alive between calls and never listens for commands.
 */
class BrokerConnection {
  /**
   * The one reader for this connection, attached for its whole life. A
   * frame that arrives in the same chunk as the reply it follows (e.g. a
   * receipt sent right after `delivered`) is parsed and offered to the
   * current waiter immediately; detaching the listener between phases
   * instead would silently drop exactly those frames and make `injected`
   * flaky. Unsolicited frames match nothing and are ignored - never
   * relayed, never executed (see the module comment).
   */
  private waiter:
    | {
        match: (message: unknown) => unknown;
        resolve: (value: unknown) => void;
        reject: (error: Error) => void;
        timer: NodeJS.Timeout;
      }
    | undefined;

  get disconnected() {
    return this.socket.destroyed;
  }

  private constructor(private readonly socket: Socket) {
    const reader = createIntercomFrameReader(
      (message) => this.deliver(message),
      (error) => this.fail(error),
    );
    socket.on("data", reader);
    socket.once("error", (error: Error) => {
      this.fail(new Error(`intercom socket error: ${errorMessage(error)}`));
    });
    socket.once("close", () => {
      this.fail(
        new Error("intercom connection closed before a matching reply arrived"),
      );
    });
  }

  /**
   * Frames the current waiter does not match are stashed (bounded), not
   * dropped: a receipt written in the same tick as its `delivered` reply
   * is parsed while the send is still the current waiter, and the
   * `injected` wait that starts afterwards must still see it. Stashing is
   * what makes wait-for-receipt-after-reply non-flaky.
   */
  private readonly stashed: unknown[] = [];
  private ignoreReplies = false;

  private deliver(message: unknown): void {
    if (this.ignoreReplies) return;
    if (
      isRecord(message) &&
      message.type === "error" &&
      typeof message.error === "string"
    ) {
      this.fail(
        new PiMeshError(
          ErrorCode.SpawnFailed,
          `intercom broker refused: ${message.error}`,
        ),
      );
      return;
    }
    const waiter = this.waiter;
    if (waiter !== undefined) {
      const matched = waiter.match(message);
      if (matched !== undefined) {
        this.waiter = undefined;
        clearTimeout(waiter.timer);
        waiter.resolve(matched);
        return;
      }
    }
    if (this.stashed.length < 32) this.stashed.push(message);
  }

  /** A stashed frame matching a later waiter: consume it without waiting. */
  private takeStashed<T>(
    match: (message: unknown) => T | undefined,
  ): T | undefined {
    const index = this.stashed.findIndex(
      (message) => match(message) !== undefined,
    );
    if (index === -1) return undefined;
    const [message] = this.stashed.splice(index, 1);
    return match(message);
  }

  private fail(error: Error): void {
    const waiter = this.waiter;
    if (waiter === undefined) return;
    this.waiter = undefined;
    clearTimeout(waiter.timer);
    this.socket.destroy();
    waiter.reject(error);
  }

  private arm<T>(
    match: (message: unknown) => T | undefined,
    timeoutMs: number,
    send: (() => void) | undefined,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      if (this.waiter !== undefined) {
        reject(
          new Error("intercom connection already has a request in flight"),
        );
        return;
      }
      const stashed = this.takeStashed(match);
      if (stashed !== undefined) {
        resolve(stashed);
        return;
      }
      const timer = setTimeout(() => {
        this.fail(new Error(`intercom request timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      this.waiter = {
        match: match as (message: unknown) => unknown,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      };
      try {
        send?.();
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  static async open(
    socketPath: string,
    timeoutMs: number,
  ): Promise<BrokerConnection> {
    const socket = await new Promise<Socket>((resolve, reject) => {
      const pending = connect(socketPath);
      const timer = setTimeout(() => {
        pending.destroy();
        reject(
          new Error(
            `intercom connect timed out after ${timeoutMs}ms: ${socketPath}`,
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      pending.once("connect", () => {
        clearTimeout(timer);
        resolve(pending);
      });
      pending.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    return new BrokerConnection(socket);
  }

  /**
   * Send one frame and resolve with the first reply matching `match`.
   * Every other frame - including unsolicited broker pushes - is ignored:
   * nothing inbound is ever dispatched (see the module comment).
   */
  request<T>(
    payload: unknown,
    match: (message: unknown) => T | undefined,
    timeoutMs: number,
  ): Promise<T> {
    return this.arm(match, timeoutMs, () => {
      this.socket.write(encodeIntercomFrame(payload));
    });
  }

  notify(payload: unknown): void {
    this.ignoreReplies = true;
    this.stashed.length = 0;
    this.socket.write(encodeIntercomFrame(payload));
  }

  /**
   * Resolve with the first inbound frame matching `match`, without sending
   * anything. Used for the bounded `injected` receipt wait: the only frame
   * that may still arrive on this connection is the recipient's receipt.
   */
  waitFor<T>(
    match: (message: unknown) => T | undefined,
    timeoutMs: number,
  ): Promise<T> {
    return this.arm(match, timeoutMs, undefined);
  }

  close(): void {
    this.socket.destroy();
  }
}

/**
 * Register the send-only identity. The registration carries only what the
 * broker requires (broker/protocol.ts `isSessionRegistration`) and the
 * connection is closed after the operation, so nothing can steer this
 * registration - it exists to send.
 */
async function registerSender(
  connection: BrokerConnection,
  timeoutMs: number,
  scopeId?: string,
): Promise<{ exactSend: boolean; id: string }> {
  const now = Date.now();
  return connection.request(
    {
      type: "register",
      ...(scopeId ? { scopeId } : {}),
      session: {
        name: "pi-mesh-agent",
        cwd: process.cwd(),
        model: "pi-mesh",
        pid: process.pid,
        startedAt: now,
        lastActivity: now,
        status: "mesh-relay",
      },
    },
    (message) => {
      if (
        isRecord(message) &&
        message.type === "registered" &&
        typeof message.sessionId === "string"
      ) {
        return {
          id: message.sessionId,
          exactSend:
            Array.isArray(message.features) &&
            message.features.includes("exact-send-v1"),
        };
      }
      return undefined;
    },
    timeoutMs,
  );
}

export class IntercomClient {
  private readonly socketPath: string;
  private readonly timeoutMs: number;
  private readonly receiptWaitMs: number;

  private readonly assertBrokers: (() => void) | undefined;
  constructor(options: IntercomOptions = {}) {
    this.assertBrokers = options.assertBrokers;
    // Resolved eagerly so a refused platform fails here with its stated
    // reason, before any availability check can mask it.
    this.socketPath = resolveIntercomSocketPath(options);
    this.timeoutMs = options.timeoutMs ?? 5000;
    this.receiptWaitMs = options.receiptWaitMs ?? 2000;
  }

  private operationTimeout(deadlineAt?: number): number {
    if (deadlineAt === undefined) return this.timeoutMs;
    const remaining = deadlineAt - performance.now();
    if (remaining <= 0)
      throw new PiMeshError(
        -32004,
        "Roam send deadline elapsed before submission",
      );
    return Math.min(this.timeoutMs, Math.ceil(remaining));
  }

  /** Live sessions on this machine, as the broker reports them. */
  async listSessions(deadlineAt?: number): Promise<IntercomSession[]> {
    this.assertBrokers?.();
    let connection: BrokerConnection;
    try {
      connection = await BrokerConnection.open(
        this.socketPath,
        this.operationTimeout(deadlineAt),
      );
    } catch (error) {
      throw new PiMeshError(
        -32004,
        `intercom.list refused: no live broker at ${this.socketPath} (${errorMessage(error)})`,
      );
    }
    try {
      this.assertBrokers?.();
      await registerSender(connection, this.operationTimeout(deadlineAt));
      const requestId = randomUUID();
      const sessions = await connection.request(
        { type: "list", requestId },
        (message) => {
          if (
            isRecord(message) &&
            message.type === "sessions" &&
            message.requestId === requestId &&
            Array.isArray(message.sessions) &&
            message.sessions.every(isIntercomSessionInfo)
          ) {
            return message.sessions as IntercomSession[];
          }
          if (
            isRecord(message) &&
            message.type === "sessions" &&
            message.requestId === requestId
          ) {
            throw new PiMeshError(
              ErrorCode.SpawnFailed,
              "intercom broker replied with an unsupported sessions shape",
            );
          }
          return undefined;
        },
        this.operationTimeout(deadlineAt),
      );
      this.assertBrokers?.();
      // cwd, name and pid pass through as display data only (types.ts): the
      // broker's trust model is a same-UID file permission, not an identity,
      // so none of these fields identifies anything.
      return sessions.map((session) => ({
        id: session.id,
        ...(session.name === undefined ? {} : { name: session.name }),
        ...(session.endpointEpoch === undefined
          ? {}
          : { endpointEpoch: session.endpointEpoch }),
        cwd: session.cwd,
        model: session.model,
        pid: session.pid,
        startedAt: session.startedAt,
        lastActivity: session.lastActivity,
      }));
    } catch (error) {
      if (error instanceof PiMeshError) throw error;
      throw new PiMeshError(
        -32004,
        `intercom.list refused: ${errorMessage(error)}`,
      );
    } finally {
      connection.close();
    }
  }

  /**
   * Send a message to one live session. The result speaks the protocol's
   * own delivery vocabulary (ADR 0023 decision 4): delivered / queued /
   * unknown, the broker's reason code passed through, and injected only
   * when a `message_receipt` with status `injected` actually arrives within
   * the bounded wait. Never reported as steered for anything weaker.
   */
  async sendMessage(
    to: string,
    text: string | (() => string),
    pin?: IntercomSendPin,
  ): Promise<IntercomSendResult> {
    if (
      pin !== undefined &&
      (pin.targetId.length === 0 || pin.targetEpoch.length === 0)
    ) {
      throw new PiMeshError(
        -32602,
        "intercom.send exact target requires a non-empty id and endpoint epoch",
      );
    }
    this.assertBrokers?.();
    let connection: BrokerConnection;
    try {
      connection = await BrokerConnection.open(
        this.socketPath,
        this.operationTimeout(pin?.deadlineAt),
      );
    } catch (error) {
      throw new PiMeshError(
        -32004,
        `intercom.send refused: no live broker at ${this.socketPath} (${errorMessage(error)})`,
      );
    }
    let submitted = false;
    try {
      this.assertBrokers?.();
      const { exactSend } = await registerSender(
        connection,
        this.operationTimeout(pin?.deadlineAt),
      );
      this.operationTimeout(pin?.deadlineAt);
      if (pin?.liveOnly && !exactSend) {
        throw new PiMeshError(-32004, "intercom.send requires exact-send-v1");
      }
      this.assertBrokers?.();
      pin?.beforeWrite?.();
      const brokerText = typeof text === "function" ? text() : text;
      // M1.3 slice 3 race guard: connect/register awaited above, so the lease
      // (or any other pin invariant) is rechecked synchronously here, in the
      // same tick as the broker write below. A throw refuses before
      // submission; no send frame is written.
      type SendOutcome =
        | { delivery: "delivered" | "queued" }
        | {
            failed: true;
            delivery: "failed" | "unknown";
            code?: string;
            reason: string;
          };
      const messageId = randomUUID();
      const payload = {
        type: "send",
        // Intercom 0.19 lets a disconnected exact `to` bypass targetId/epoch
        // into its mailbox. Blank `to` cannot be a registered ID; the
        // negotiated exact-send branch uses only the pinned ID and epoch.
        to: pin?.liveOnly ? " " : (pin?.targetId ?? to),
        ...(pin === undefined
          ? {}
          : { targetId: pin.targetId, targetEpoch: pin.targetEpoch }),
        message: {
          id: messageId,
          timestamp: Date.now(),
          content: { text: brokerText },
        },
      };
      submitted = true;
      if (pin?.waitForAcceptance !== undefined) {
        connection.notify(payload);
        return (await pin.waitForAcceptance(brokerText))
          ? { delivery: "accepted", injected: false }
          : {
              delivery: "unknown",
              injected: false,
              note: "No authoritative Roam input receipt; do not retry automatically",
            };
      }
      const outcome = await connection.request<SendOutcome>(
        payload,
        (message): SendOutcome | undefined => {
          if (!isRecord(message) || message.messageId !== messageId)
            return undefined;
          if (
            message.type === "delivered" &&
            (message.delivery === "socket_delivered" ||
              message.delivery === "queued")
          ) {
            return {
              delivery: message.delivery === "queued" ? "queued" : "delivered",
            };
          }
          const reason: unknown = message.reason;
          const code: unknown = message.code;
          if (
            message.type === "delivery_failed" &&
            typeof reason === "string" &&
            (message.delivery === "failed" || message.delivery === "unknown")
          ) {
            const failed: SendOutcome = {
              failed: true,
              delivery: message.delivery,
              reason,
            };
            if (typeof code === "string") failed.code = code;
            return failed;
          }
          if (
            message.type === "delivered" ||
            message.type === "delivery_failed"
          ) {
            throw new PiMeshError(
              ErrorCode.SpawnFailed,
              "intercom broker replied with an unsupported delivery shape",
            );
          }
          return undefined;
        },
        this.timeoutMs,
      );
      if ("failed" in outcome) {
        if (outcome.delivery === "unknown") {
          const result: IntercomSendResult = {
            delivery: "unknown",
            reason: outcome.reason,
            injected: false,
            note: "delivery unknown: the message may have arrived; do not retry blindly",
          };
          if (outcome.code !== undefined) result.code = outcome.code;
          return result;
        }
        const result: IntercomSendResult = {
          delivery: "failed",
          reason: outcome.reason,
          injected: false,
        };
        if (outcome.code !== undefined) result.code = outcome.code;
        return result;
      }
      if (pin?.liveOnly && outcome.delivery === "queued") {
        return {
          delivery: "unknown",
          injected: false,
          note: "broker unexpectedly queued an exact send; do not retry",
        };
      }
      const injected = await this.waitForInjected(connection, messageId);
      return { delivery: outcome.delivery, injected };
    } catch (error) {
      if (pin?.liveOnly && submitted) {
        return {
          delivery: "unknown",
          injected: false,
          note: "delivery unknown: the message may have arrived; do not retry",
        };
      }
      if (error instanceof PiMeshError) throw error;
      throw new PiMeshError(
        -32004,
        `intercom.send refused: ${errorMessage(error)}`,
      );
    } finally {
      connection.close();
    }
  }

  /**
   * Bounded wait for the recipient's own `injected` receipt on the same
   * connection. Only status `injected` counts - `receiver_received` and
   * `queued` are transport facts, and the absence of any receipt reports
   * `injected: false`, never an inference.
   */
  private waitForInjected(
    connection: BrokerConnection,
    messageId: string,
  ): Promise<boolean> {
    return connection
      .waitFor((message) => {
        if (
          isRecord(message) &&
          message.type === "message_receipt" &&
          isRecord(message.receipt) &&
          message.receipt.messageId === messageId &&
          message.receipt.status === "injected"
        ) {
          return true;
        }
        return undefined;
      }, this.receiptWaitMs)
      .catch(() => false);
  }
}

/**
 * Health probe: does a broker answer at this socket, speaking protocol
 * family `pi-intercom` v1? Never throws: any failure - no socket, a close,
 * a wrong family, a timeout - is absence, reported as false. A `health_ok`
 * for another protocol family is NOT compatibility (ADR 0023 decision 6):
 * only an exact `pi-intercom`/1 match passes.
 */
export async function probeIntercomBroker(
  socketPath?: string,
  timeoutMs = 1000,
  platform: NodeJS.Platform = process.platform,
): Promise<boolean> {
  let resolved: string;
  try {
    resolved = resolveIntercomSocketPath(
      socketPath === undefined ? {} : { socketPath },
      process.env,
      homedir(),
      platform,
    );
  } catch {
    return false;
  }
  let connection: BrokerConnection;
  try {
    connection = await BrokerConnection.open(resolved, timeoutMs);
  } catch {
    return false;
  }
  try {
    const requestId = randomUUID();
    const ok = await connection.request(
      { type: "health", requestId },
      (message) =>
        isRecord(message) &&
        message.type === "health_ok" &&
        message.requestId === requestId &&
        message.protocol === INTERCOM_PROTOCOL_NAME &&
        message.version === INTERCOM_PROTOCOL_VERSION,
      timeoutMs,
    );
    return ok === true;
  } catch {
    return false;
  } finally {
    connection.close();
  }
}

/** ADR 0042. A scoped relay is not a Pi session or an Intercom recipient. */
export async function holdRoamBrokers(
  options: IntercomOptions,
  report: (event: string) => void,
) {
  const primary = resolveIntercomSocketPath(options);
  const secondary = options.secondarySocketPath;
  if (
    !options.available ||
    !secondary ||
    !isAbsolute(primary) ||
    !isAbsolute(secondary)
  )
    throw new Error("Roam broker hold requires both healthy local brokers");
  const paths = [primary, secondary];
  const timeout = 1000;
  const held = new Map<string, BrokerConnection>();
  // Check at use, not just on a timer: a stock replacement may unlink and
  // rebind while the old socket connection remains completely healthy.
  const identityOf = (path: string) => {
    try {
      const s = statSync(path, { bigint: true });
      if (s.isSocket()) return `${s.dev}:${s.ino}`;
    } catch {
      /* absent or inaccessible */
    }
    return undefined;
  };
  const identities = new Map<string, string>();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> | undefined;
  let failures = 0;
  const drop = (path: string) => {
    held.get(path)?.close();
    held.delete(path);
    identities.delete(path);
  };
  const close = async () => {
    closed = true;
    clearTimeout(timer);
    paths.forEach(drop);
    await running;
  };
  const maintain = async (path: string, identity: string) => {
    if (identities.get(path) !== identity) drop(path);
    let conn = held.get(path);
    try {
      if (!conn) {
        if (!(await probeIntercomBroker(path, timeout)))
          throw new Error("broker health check failed");
        conn = await BrokerConnection.open(path, timeout);
        if (closed) {
          conn.close();
          return;
        }
        const relay = await registerSender(conn, timeout, randomUUID());
        if (
          !relay.exactSend ||
          (
            await new IntercomClient({
              socketPath: path,
              timeoutMs: timeout,
            }).listSessions()
          ).some((row) => row.id === relay.id)
        )
          throw new Error(
            "Roam requires scoped transport isolation and exact send",
          );
        if (closed) {
          conn.close();
          return;
        }
        held.set(path, conn);
        identities.set(path, identity);
      }
      const requestId = randomUUID();
      await conn.request(
        { type: "health", requestId },
        (m) =>
          isRecord(m) &&
          m.type === "health_ok" &&
          m.requestId === requestId &&
          m.protocol === INTERCOM_PROTOCOL_NAME &&
          m.version === INTERCOM_PROTOCOL_VERSION
            ? true
            : undefined,
        timeout,
      );
    } catch (error) {
      conn?.close();
      drop(path);
      throw error;
    }
  };
  const refresh = async () => {
    const ids = paths.map(identityOf);
    if (ids[0] && ids[0] === ids[1]) {
      paths.forEach(drop);
      throw new Error("Roam broker hold requires distinct sockets");
    }
    if (closed) return;
    const results = await Promise.allSettled(
      paths.map(async (path, i) => {
        const id = ids[i];
        if (!id) {
          drop(path);
          throw new Error("Missing Roam broker socket");
        }
        if (held.get(path)?.disconnected) drop(path);
        await maintain(path, id);
        if (identityOf(path) !== id) {
          drop(path);
          throw new Error("Roam broker changed during validation");
        }
      }),
    );
    const failed = results.find((r) => r.status === "rejected");
    if (failed) throw failed.reason;
  };
  const schedule = () => {
    if (closed) return;
    timer = setTimeout(
      () => {
        running = refresh()
          .then(
            () => {
              if (failures && !closed) report("Roam brokers restored");
              failures = 0;
            },
            () => {
              if (!failures && !closed)
                report("Roam broker unavailable; waiting for original sockets");
              failures = Math.min(2, failures + 1);
            },
          )
          .finally(schedule);
      },
      500 * 2 ** failures,
    );
    timer.unref();
  };
  try {
    await refresh();
  } catch (error) {
    await close();
    throw error;
  }
  schedule();
  return {
    close,
    options: {
      ...options,
      socketPath: primary,
      assertBrokers: () => {
        if (
          closed ||
          failures ||
          held.size !== 2 ||
          paths.some((path) => identityOf(path) !== identities.get(path)) ||
          [...held.values()].some((c) => c.disconnected)
        )
          throw new PiMeshError(-32004, "Roam broker pair unavailable");
      },
    },
  };
}
