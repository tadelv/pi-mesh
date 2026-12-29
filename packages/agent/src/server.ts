// SPDX-License-Identifier: GPL-3.0-or-later

import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  createServer as createHttpsServer,
  type Server as HttpsServer,
} from "node:https";
import type { Socket } from "node:net";
import { TLSSocket } from "node:tls";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { statSync } from "node:fs";
import type {
  AgentCard,
  AgentSkill,
  JsonRpcErrorResponse,
  JsonRpcId,
  JsonRpcRequest,
  Message,
  Part,
  RoamDelegationAcceptance,
  RoamDelegationRequest,
  StreamResponse,
} from "@pi-mesh/protocol";
import {
  A2A_ERROR_CODES,
  A2A_PROTOCOL_VERSION,
  A2A_VERSION_HEADER,
  AGENT_CARD_ROUTE,
  PI_MESH_HEADERS,
  REPLAY_WINDOW_MS,
  computeHandshakeHmac,
  createNonce,
  encodeTranscript,
  acceptTimestamp,
  verifyHandshake as verifyHandshakeHmac,
  verifyRequestSignature,
  type HandshakeTranscript,
} from "@pi-mesh/protocol";
import {
  configuredMeshPort,
  createLogger,
  ErrorCode,
  PiMeshError,
} from "@pi-mesh/shared";
import {
  assertExecutionAllowed,
  parseSpawnPolicy,
  type SpawnPolicy,
} from "./spawn-policy.js";
import {
  assertSkillRequirement,
  createSkillRegistry,
  servedSkills,
  SkillRegistry,
  type SkillRegistryOptions,
} from "./skills.js";
import { hasIntercom } from "./intercom.js";
import {
  isLoopbackRemoteAddress,
  jobVisibleToPrincipal,
  SessionPresence,
} from "./presence.js";
import { defaultRunsTmp, hasRecognisedRunLayout } from "./runs.js";
import { PiRpcResponseError } from "./rpc.js";
import {
  sessionStream,
  type SessionStream,
  type SessionStreamOptions,
} from "./stream.js";
import {
  sessionWatch,
  SessionWatch,
  type SessionWatchOptions,
} from "./watch.js";
import type { SessionReadRequest } from "./sessions.js";
import { defaultSessionsRoot, hasRecognisedSessionLayout } from "./sessions.js";
import { TaskStore } from "./tasks.js";
import { loadOrCreateIdentity, type PeerIdentity } from "./identity.js";
import { loadSwarmKey } from "./swarm-key.js";
import {
  controlCredentialBytes,
  defaultControlCredentialsPath,
  loadControlCredentials,
  type ControlCredential,
} from "./control-credentials.js";
import { canonicalId } from "./canonical-id.js";
import { roamTlsListener, type RoamTlsConfig } from "./roam-tls.js";
import {
  delegationAcceptance,
  delegationRequest,
  outcomeRequest,
  verifiedOutcome,
  verifiedPending,
  verifiedReview,
  confirmationRequest,
  controlReceipt,
  controls,
  dedicatedSkill,
  type Control,
  type DedicatedSkill,
} from "./roam-delegation.js";
import type { JobManager, LiveStreamEvent } from "./jobs.js";
import {
  PI_MESH_CONFIDENTIAL_REQUIRED,
  PI_MESH_DECISION_ALREADY_RESOLVED,
  PI_MESH_DECISION_UNKNOWN,
} from "./decisions.js";

const MAX_REPLAY_ENTRIES = 10_000;
const MAX_PENDING_HANDSHAKES = 1_024;
const MAX_BODY_BYTES = 10 * 1024 * 1024;

export interface Principal {
  id: string;
  kind: "peer" | "control";
}

// Opaque per-listener identity, never TLS configuration or a wire credential.
type DelegationCheck = (() => void) & { readonly generation: symbol };
interface RoamTlsBinding {
  generation: symbol;
  profile: "relay" | "observer" | "delegation";
  tls: ReturnType<typeof roamTlsListener>;
}

interface RoamTlsCaller {
  binding: RoamTlsBinding;
  peerId: string;
}

export interface AgentServerOptions extends SkillRegistryOptions {
  controlCredentials?: readonly ControlCredential[];
  controlCredentialsPath?: string;
  port?: number;
  host?: string;
  name?: string;
  description?: string;
  version?: string;
  agentUrl?: string;
  swarmKey?: Uint8Array;
  identity?: PeerIdentity;
  taskStore?: TaskStore;
  roamTls?: RoamTlsConfig;
  roamObserverTls?: RoamTlsConfig;
  /** ADR 0050: only for an isolated, preauthorized destination fixture. */
  roamDelegation?: {
    /** ADR 0058. A separate, single-use grant for an exact live handle and answer. */
    confirm?: (
      peerId: string,
      request: ReturnType<typeof confirmationRequest>,
      recheck: DelegationCheck,
    ) => Promise<unknown>;
    /** ADR 0055. No implicit controls. The adapter verifies its own one-action approval. */
    controls?: Partial<
      Record<
        Control,
        (
          peerId: string,
          request: RoamDelegationAcceptance,
          recheck: DelegationCheck,
        ) => Promise<unknown>
      >
    >;
    /** ADR 0052. An independent, exact read grant is required at the destination. */
    readOutcome?: (
      peerId: string,
      request: RoamDelegationAcceptance,
      recheck: DelegationCheck,
    ) => Promise<{ projection: unknown; authorizeRelease: () => boolean }>;
    /** ADR 0072: separate bounded observer. Abort must release all demand. */
    awaitOutcome?: (
      peerId: string,
      request: RoamDelegationAcceptance,
      recheck: DelegationCheck,
      signal: AbortSignal,
    ) => Promise<{ projection: unknown; authorizeRelease: () => boolean }>;
    /** ADR 0074. Separate passive permission; never an actionable outcome. */
    readReview?: (
      peerId: string,
      request: RoamDelegationAcceptance,
      recheck: DelegationCheck,
    ) => Promise<{ projection: unknown; authorizeRelease: () => boolean }>;
    /** ADR 0065. Not implied by outcome access. */
    readPending?: (
      peerId: string,
      request: RoamDelegationAcceptance,
      recheck: DelegationCheck,
    ) => Promise<{ projection: unknown; authorizeRelease: () => boolean }>;
    tls: RoamTlsConfig;
    /** Recheck at the actual worker claim; the adapter owns the one-use fence. */
    place: (
      peerId: string,
      request: RoamDelegationRequest,
      recheck: DelegationCheck,
    ) => Promise<RoamDelegationAcceptance>;
  };
  /**
   * Bounded state limits, exposed so a test can exercise the bounds without
   * issuing 10,000 requests. Defaults are the documented constants.
   */
  maxReplayEntries?: number;
  maxPendingHandshakes?: number;
  stream?: (
    request: SessionReadRequest,
    options: SessionStreamOptions,
  ) => SessionStream;
  /**
   * Injectable inventory-watch factory, so a test can substitute a
   * pre-seeded watch (or a bounded buffer) without touching the
   * dispatch under test. Defaults to a live SessionWatch.
   */
  watch?: (options: SessionWatchOptions) => SessionWatch;
  /** Fast-path stat interval for the inventory watch (ADR 0022). */
  watchPollIntervalMs?: number;
  /** Slow-path re-list interval for the inventory watch (ADR 0022). */
  watchReconcileIntervalMs?: number;
  /** Bounded buffer size for the inventory watch (ADR 0022). */
  watchMaxBufferedFrames?: number;
  skillRegistry?: SkillRegistry;
  /**
   * The local execution policy (ADR 0008). Defaults to the value of
   * `PI_MESH_ALLOW_SPAWN` when no CLI flag selected it, which is unset by
   * default: nothing executes until a machine says so. Injectable so tests can
   * open and close the gate without
   * mutating the process environment.
   */
  spawnPolicy?: SpawnPolicy;
  jobs?: JobManager;
  /**
   * Confidential transport for decisions, workspace and queue operations (ADRs
   * 0026–0028). Defaults to ADR 0014's rule (TLS-terminated here, or actual
   * loopback); injectable only so a test can produce a non-confidential caller.
   */
  confidential?: (request: IncomingMessage) => boolean;
}

export interface AgentServer {
  readonly server: Server;
  readonly tasks: TaskStore;
  start(): Promise<{ address: string; port: number }>;
  stop(): Promise<void>;
  agentCard(): AgentCard;
}

function isId(value: unknown): value is JsonRpcId {
  return (
    value === null || typeof value === "string" || typeof value === "number"
  );
}

function rpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcErrorResponse {
  return {
    jsonrpc: "2.0",
    id,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  };
}

function reasonFor(code: number): string | undefined {
  if (code === ErrorCode.Unauthorized) return "PI_MESH_UNAUTHORIZED";
  if (code === ErrorCode.UnknownSession) return "PI_MESH_UNKNOWN_SESSION";
  if (code === ErrorCode.SpawnDenied) return "PI_MESH_SPAWN_DENIED";
  if (code === ErrorCode.SpawnFailed) return "PI_MESH_SPAWN_FAILED";
  if (code === ErrorCode.UnknownJob) return "PI_MESH_UNKNOWN_JOB";
  if (code === ErrorCode.TooManyJobs) return "PI_MESH_TOO_MANY_JOBS";
  if (code === ErrorCode.CatalogUnavailable) {
    return "PI_MESH_CATALOG_UNAVAILABLE";
  }
  if (code === ErrorCode.JobNotRunning) return "PI_MESH_JOB_NOT_RUNNING";
  // M8-8 run control codes (past the ADR 0013 -32107 range). Literal
  // numbers: @pi-mesh/shared carries no M8-8 codes, and the wire split is
  // settled in M8-8 - an implementation inventing a different one is wrong
  // even if its tests pass.
  if (code === -32108) return "PI_MESH_UNKNOWN_RUN";
  if (code === -32109) return "PI_MESH_RUN_CONTROL_UNAVAILABLE";
  if (code === -32113) return "PI_MESH_SESSION_NOT_BUSY";
  if (code === PI_MESH_CONFIDENTIAL_REQUIRED) {
    return "PI_MESH_CONFIDENTIAL_REQUIRED";
  }
  if (code === PI_MESH_DECISION_UNKNOWN) return "PI_MESH_DECISION_UNKNOWN";
  if (code === PI_MESH_DECISION_ALREADY_RESOLVED) {
    return "PI_MESH_DECISION_ALREADY_RESOLVED";
  }
  // A2A's own errors carry a reason too. The spec makes ErrorInfo a SHOULD for
  // the JSON-RPC binding (a MUST for gRPC and HTTP details), but emitting it
  // only for pi-mesh errors and not for A2A's would be an odd inconsistency,
  // and the reason string is what a peer routes on.
  if (code === A2A_ERROR_CODES.TaskNotFound) return "TASK_NOT_FOUND";
  if (code === A2A_ERROR_CODES.VersionNotSupported) {
    return "VERSION_NOT_SUPPORTED";
  }
  return undefined;
}

/** A2A errors are the interface's, so they are not logged as pi-mesh failures. */
function domainFor(code: number): string {
  return code >= -32099 && code <= -32001 ? "a2a-protocol.org" : "pi-mesh.dev";
}

function errorResponse(id: JsonRpcId, error: unknown): JsonRpcErrorResponse {
  if (error instanceof RpcFailure) {
    return rpcError(id, error.code, error.message);
  }
  // A Pi RPC failure is not a pi-mesh application error and carries no code of
  // ours, but Pi's message IS the diagnostic ("Model not found: x/y"). Falling
  // through to the generic -32603 discarded it - which ADR 0017 forbids for
  // set_model, and which was already losing the reason for a refused steer.
  if (error instanceof PiRpcResponseError) {
    return rpcError(id, -32603, error.message);
  }
  if (error instanceof PiMeshError) {
    const reason = reasonFor(error.code);
    return rpcError(
      id,
      error.code,
      error.message,
      reason === undefined
        ? undefined
        : {
            details: [
              {
                "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                reason,
                domain: domainFor(error.code),
              },
            ],
          },
    );
  }
  return rpcError(id, -32603, "Internal error");
}

function messageFrom(
  result: unknown,
  contextId?: string,
  taskId?: string,
): Message {
  return {
    messageId: randomUUID(),
    ...(contextId === undefined ? {} : { contextId }),
    ...(taskId === undefined ? {} : { taskId }),
    role: "ROLE_AGENT",
    parts: [{ data: { result } }],
  };
}

function invocation(message: unknown): {
  skill: string;
  input: unknown;
  contextId?: string;
} {
  if (
    typeof message !== "object" ||
    message === null ||
    Array.isArray(message)
  ) {
    throw new PiMeshError(-32602, "params.message must be an object");
  }
  const value = message as Record<string, unknown>;
  if (value.role !== "ROLE_USER" || !Array.isArray(value.parts)) {
    throw new PiMeshError(-32602, "params.message must be a ROLE_USER message");
  }
  const part = value.parts.find((item): item is Part => {
    if (typeof item !== "object" || item === null || Array.isArray(item))
      return false;
    return "data" in item;
  });
  if (
    part === undefined ||
    typeof part.data !== "object" ||
    part.data === null ||
    Array.isArray(part.data)
  ) {
    throw new PiMeshError(-32602, "message must contain a skill data part");
  }
  const data = part.data as Record<string, unknown>;
  if (
    typeof data.skill !== "string" ||
    data.skill.length === 0 ||
    !("input" in data)
  ) {
    throw new PiMeshError(-32602, "skill data requires skill and input");
  }
  return {
    skill: data.skill,
    input: data.input,
    ...(typeof value.contextId === "string"
      ? { contextId: value.contextId }
      : {}),
  };
}

function skillInfo(skill: string): AgentSkill {
  return {
    id: skill,
    name: skill,
    description: `Read-only ${skill} skill`,
    tags: ["read-only", "pi-mesh"],
    examples: [],
    inputModes: ["application/json"],
    outputModes: ["application/json"],
    securityRequirements: [],
  };
}

export class HttpAgentServer implements AgentServer {
  readonly server: Server;
  readonly tasks: TaskStore;
  private readonly options: AgentServerOptions;
  private readonly port: number;
  private readonly host: string;
  private readonly skills: SkillRegistry;
  private listening = false;
  private actualPort: number | undefined;
  private readonly tlsServers: HttpsServer[] = [];
  private readonly delegation?: { tls: RoamTlsConfig; skills: SkillRegistry };
  private delegationBinding: RoamTlsBinding | undefined;
  private outcomeWait: AbortController | undefined;
  private readonly tlsSockets = new Set<Socket>();
  private swarmKey: Uint8Array | undefined;
  /**
   * Paired control credentials keyed by canonical (lowercase) id. A null value
   * marks an id named by more than one entry: a legacy save compared ids
   * case-sensitively and appended the rotated entry, so picking either match
   * would re-enable a retired secret. A null binding is neither usable nor
   * paired.
   */
  private controlCredentials: ReadonlyMap<string, ControlCredential | null> =
    new Map();
  /**
   * Set when the file generation could not be checked or parsed. The last known
   * entries keep classifying their ids as control, but every one of them is
   * refused until a valid generation is read (fail closed, no stale secret).
   */
  private controlCredentialsStale = false;
  /**
   * Set only when the credentials are file-backed: the absolute path to stat
   * and the mtime it was last loaded at. A pairing runs in a SEPARATE process
   * (`pi-mesh-agent pair`), so without this the server kept verifying against
   * the list it read at startup and rejected a freshly paired control plane
   * until it was restarted (issue #2).
   */
  private controlCredentialsPath: string | undefined;
  private controlCredentialsMtimeMs: number | undefined;
  private identity: PeerIdentity | undefined;
  private readonly replay = new Map<string, number>();
  private readonly maxReplayEntries: number;
  private readonly spawnPolicy: SpawnPolicy;
  private readonly confidential: (request: IncomingMessage) => boolean;
  private readonly maxPendingHandshakes: number;
  /**
   * Whether a recognised pi-subagents run layout exists on this machine,
   * evaluated once at construction (agent startup). The card and the
   * skill handlers read the same fact, so advertisement and serving agree;
   * a machine that gains a layout later needs a restart (docs/PROTOCOL.md).
   */
  private readonly runsAvailable: boolean;
  /**
   * Whether a recognised session layout exists on this machine (the
   * sessions root is present), evaluated once at construction. `mesh.watch`
   * (ADR 0022) is advertised and served only where this holds; a machine
   * with no session layout answers -32004, naming what is missing.
   */
  private readonly sessionsAvailable: boolean;
  /**
   * Whether the local intercom broker answered the health probe at startup
   * (ADR 0023), from the configured broker probes. Card, caps and dispatch
   * all read this one flag, so advertisement and serving cannot disagree.
   */
  private readonly intercomAvailable: boolean;
  private readonly presence: SessionPresence;
  private readonly pendingHandshakes = new Map<
    string,
    {
      transcript: HandshakeTranscript;
      expiresAt: number;
      binding: RoamTlsBinding | undefined;
    }
  >();

  constructor(options: AgentServerOptions = {}) {
    this.options = options;
    this.port = configuredMeshPort(options.port);
    this.host = options.host ?? "0.0.0.0";
    this.tasks = options.taskStore ?? new TaskStore();
    this.maxReplayEntries = options.maxReplayEntries ?? MAX_REPLAY_ENTRIES;
    this.maxPendingHandshakes =
      options.maxPendingHandshakes ?? MAX_PENDING_HANDSHAKES;
    this.presence = options.presence ?? new SessionPresence();
    this.spawnPolicy = options.spawnPolicy ?? parseSpawnPolicy();
    if (options.roamDelegation !== undefined) {
      const { tls, place } = options.roamDelegation;
      if (tls === undefined || typeof place !== "function") {
        throw new TypeError(
          "Roam delegation requires TLS and a destination adapter",
        );
      }
      const skills = new SkillRegistry().registerExecution(
        "roam.delegate",
        async (args) => {
          // Only the delegation dispatcher can invoke this registry.
          const { peerId, request, recheck } = args as {
            peerId: string;
            request: RoamDelegationRequest;
            recheck: DelegationCheck;
          };
          recheck();
          try {
            const result = await place(peerId, { ...request }, recheck);
            return delegationAcceptance(result, request);
          } catch {
            throw new PiMeshError(
              -32603,
              "Roam delegation acceptance is unknown; do not retry",
            );
          }
        },
      );
      for (const [skill, read, verify, unavailable] of [
        [
          "roam.outcome",
          options.roamDelegation.readOutcome,
          verifiedOutcome,
          "Roam outcome unavailable",
        ],
        [
          "roam.review",
          options.roamDelegation.readReview,
          verifiedReview,
          "Roam review unavailable",
        ],
        [
          "roam.pending",
          options.roamDelegation.readPending,
          verifiedPending,
          "Roam pending observation unavailable",
        ],
      ] as const) {
        if (read)
          skills.register(skill, async (args) => {
            const { peerId, request, recheck } = args as {
              peerId: string;
              request: RoamDelegationAcceptance;
              recheck: DelegationCheck;
            };
            try {
              recheck();
              const pending = await read(peerId, { ...request }, recheck);
              const report = verify(pending.projection, request);
              // Linearize release after validation, without yielding between
              // the binding and the adapter's independent grant check.
              recheck();
              if (pending.authorizeRelease() !== true) throw restrictedTls();
              return report;
            } catch {
              throw new PiMeshError(-32004, unavailable);
            }
          });
      }
      const observe = options.roamDelegation.awaitOutcome;
      if (observe)
        skills.register("roam.awaitOutcome", async (args) => {
          const { peerId, request, recheck, socket } = args as {
            peerId: string;
            request: RoamDelegationAcceptance;
            recheck: DelegationCheck;
            socket: Socket;
          };
          return this.waitForOutcome(
            socket,
            recheck,
            request,
            (check, signal) => observe(peerId, { ...request }, check, signal),
          );
        });
      const confirm = options.roamDelegation.confirm;
      if (confirm)
        skills.registerExecution("roam.confirm", async (args) => {
          const { peerId, request, recheck } = args as {
            peerId: string;
            request: ReturnType<typeof confirmationRequest>;
            recheck: DelegationCheck;
          };
          recheck();
          try {
            return controlReceipt(
              await confirm(peerId, { ...request }, recheck),
              request,
              "roam.confirm",
            );
          } catch {
            throw new PiMeshError(
              -32603,
              "Roam action result unknown; do not retry",
            );
          }
        });
      for (const skill of controls) {
        const perform = options.roamDelegation.controls?.[skill];
        if (!perform) continue;
        const handler = async (args: unknown) => {
          const { peerId, request, recheck } = args as {
            peerId: string;
            request: RoamDelegationAcceptance;
            recheck: DelegationCheck;
          };
          recheck();
          try {
            const response = await perform(peerId, { ...request }, recheck);
            return controlReceipt(response, request, skill);
          } catch {
            throw new PiMeshError(
              -32603,
              "Roam action result unknown; do not retry",
            );
          }
        };
        if (skill === "roam.steer") skills.registerExecution(skill, handler);
        else skills.register(skill, handler);
      }
      this.delegation = { tls, skills };
    }
    this.skills =
      options.skillRegistry ??
      createSkillRegistry({
        ...options,
        presence: this.presence,
        assertRoamSender: (sender) => {
          const control = this.controlCredentials.get(canonicalId(sender.id));
          if (
            sender.kind === "control"
              ? !control || this.controlCredentialsStale
              : control !== undefined
          ) {
            throw new PiMeshError(
              ErrorCode.Unauthorized,
              "Roam admission unavailable",
            );
          }
          assertExecutionAllowed(this.spawnPolicy, sender.id, "intercom.send");
        },
      });
    this.runsAvailable = hasRecognisedRunLayout(
      options.runsTmp ?? defaultRunsTmp(),
    );
    this.sessionsAvailable = hasRecognisedSessionLayout(
      options.sessionsRoot ?? defaultSessionsRoot(),
    );
    this.intercomAvailable = hasIntercom(options.intercom);
    this.confidential = options.confidential ?? isConfidentialRequest;
    if (this.spawnPolicy.warning !== undefined) {
      // stderr, not stdout: the CLI prints machine-readable JSON on stdout, and
      // a rejected policy must be visible - silently denying everything looks
      // like a bug, and silently allowing everything is the failure this
      // feature exists to prevent.
      // Explicit level, not the environment's: PI_MESH_LOG_LEVEL=error would
      // otherwise suppress the one message explaining a fail-closed policy,
      // producing exactly the mystery refusal this warning exists to prevent.
      createLogger({ level: "warn", name: "spawn-policy" }).warn(
        this.spawnPolicy.warning,
      );
    }
    this.server = createServer((request, response) =>
      this.handle(request, response),
    );
  }

  private handle(
    request: IncomingMessage,
    response: ServerResponse,
    caller?: RoamTlsCaller,
  ): void {
    if (
      (this.options.roamTls ||
        this.options.roamObserverTls ||
        this.delegation) &&
      !this.listening
    ) {
      response.writeHead(503, { connection: "close" }).end();
      return;
    }
    void this.route(request, response, caller).catch((error: unknown) => {
      if (!response.headersSent) {
        writeJson(response, 500, errorResponse(null, error));
      } else {
        response.destroy();
      }
    });
  }

  async start(): Promise<{ address: string; port: number }> {
    if (this.listening && this.actualPort !== undefined) {
      return { address: this.host, port: this.actualPort };
    }
    this.swarmKey = this.options.swarmKey ?? (await loadSwarmKey());
    if (this.options.controlCredentials !== undefined) {
      // Injected credentials are the caller's to manage; there is no file to
      // watch and reloading would only undo an intentional override.
      this.setControlCredentials(this.options.controlCredentials);
      this.controlCredentialsPath = undefined;
      this.controlCredentialsMtimeMs = undefined;
    } else {
      this.controlCredentialsPath = defaultControlCredentialsPath(
        this.options.controlCredentialsPath,
      );
      // Record the mtime BEFORE reading. A write that lands between the two is
      // then recorded as an OLDER generation than the file's, so the next check
      // reloads instead of treating new contents as already loaded.
      this.controlCredentialsMtimeMs = await controlCredentialsMtime(
        this.controlCredentialsPath,
      );
      this.setControlCredentials(
        await loadControlCredentials({ path: this.controlCredentialsPath }),
      );
    }
    if (this.swarmKey.byteLength === 0) {
      throw new Error("A swarm key is required to start the agent");
    }
    this.identity = this.options.identity ?? (await loadOrCreateIdentity());
    // ADR 0026: delegated authority follows live pairing, and node scope uses
    // the actual server-injected identity (never a caller label).
    const jobs = this.options.jobs;
    if (jobs?.decisions !== undefined) {
      jobs.decisions.setIsControlPaired?.((id) => {
        const binding = this.controlCredentials.get(canonicalId(id));
        return (
          !this.controlCredentialsStale &&
          binding !== undefined &&
          binding !== null
        );
      });
      jobs.decisions.setNodeId?.(this.identity.peerId);
    }
    const localId = this.identity.peerId;
    const profiles = [
      ["relay", this.options.roamTls],
      ["observer", this.options.roamObserverTls],
      ["delegation", this.delegation?.tls],
    ] as const;
    const bindings: RoamTlsBinding[] = profiles.flatMap(([profile, config]) =>
      config
        ? [
            {
              generation: Symbol(),
              profile,
              tls: roamTlsListener(config, localId),
            },
          ]
        : [],
    );
    await listen(this.server, this.port, this.host);
    try {
      for (const binding of bindings) {
        const { tls } = binding;
        const server = createHttpsServer(tls.options, (request, response) => {
          const peerId =
            request.socket instanceof TLSSocket
              ? tls.peerId(request.socket)
              : undefined;
          if (peerId === undefined) {
            response.writeHead(403, { connection: "close" }).end();
            return;
          }
          this.handle(request, response, { binding, peerId });
        });
        server.on("connection", (socket: Socket) => {
          this.tlsSockets.add(socket);
          socket.once("close", () => this.tlsSockets.delete(socket));
        });
        await listen(server, tls.listen.port, tls.listen.host);
        this.tlsServers.push(server);
        if (binding.profile === "delegation") this.delegationBinding = binding;
      }
    } catch (error) {
      await Promise.all([closeListener(this.server), ...this.closeTls()]);
      throw error;
    }
    const address = this.server.address();
    if (address === null || typeof address === "string")
      throw new Error("Server did not expose an address");
    this.actualPort = address.port;
    this.listening = true;
    return { address: this.host, port: address.port };
  }

  private closeTls() {
    this.delegationBinding = undefined;
    this.outcomeWait?.abort();
    const pending = this.tlsServers
      .splice(0)
      .map((server) => closeListener(server));
    // HTTPS closeAllConnections misses sockets still negotiating TLS.
    for (const socket of this.tlsSockets) socket.destroy();
    return pending;
  }

  async stop(): Promise<void> {
    const closing: Promise<void>[] = [];
    if (this.listening) {
      closing.push(closeListener(this.server));
      closing.push(...this.closeTls());
    }
    // Retire in-flight Roam proofs before yielding to the listener close;
    // release all owned skill resources even if the listener never started.
    closing.push(this.skills.close());
    await Promise.all(closing);
    this.listening = false;
    this.actualPort = undefined;
  }

  agentCard(): AgentCard {
    const port = this.actualPort ?? this.port;
    const baseUrl = this.options.agentUrl ?? `http://127.0.0.1:${port}`;
    return {
      name: this.options.name ?? this.identity?.name ?? "pi-mesh agent",
      description:
        this.options.description ?? "Read-only Pi session mesh agent",
      supportedInterfaces: [
        {
          url: baseUrl,
          protocolBinding: "JSONRPC",
          tenant: "",
          protocolVersion: A2A_PROTOCOL_VERSION,
        },
      ],
      provider: { url: "https://pi-mesh.dev", organization: "pi-mesh" },
      version: this.options.version ?? "0.0.0",
      documentationUrl: "https://github.com/pi-mesh/pi-mesh",
      capabilities: {
        streaming: true,
        pushNotifications: false,
        extensions: [],
        extendedAgentCard: false,
      },
      securitySchemes: {},
      securityRequirements: [],
      defaultInputModes: ["application/json"],
      defaultOutputModes: ["application/json"],
      // One expression, shared with the mDNS advertisement in cli.ts. This used
      // cli.ts constructs the JobManager iff the spawn policy is enabled, so
      // these agree in production - they are passed separately because the
      // constructor accepts them independently. The run skills join the card
      // only where a layout was recognised at startup (M8-5), the
      // inventory watch only where a session layout was recognised (ADR 0022),
      // and the intercom skills only where the broker answered the health
      // probe (ADR 0023).
      skills: servedSkills(
        this.options.jobs !== undefined,
        this.spawnPolicy.enabled,
        this.runsAvailable,
        this.sessionsAvailable,
        this.intercomAvailable,
        this.skills.workspaceAvailable,
      ).map(skillInfo),
      signatures: [],
      iconUrl: "",
    };
  }

  private async route(
    request: IncomingMessage,
    response: ServerResponse,
    caller: RoamTlsCaller | undefined,
  ): Promise<void> {
    const tlsPeerId = caller?.peerId;
    // Only the ordinary binding serves the unauthenticated card.
    if (
      tlsPeerId === undefined &&
      request.method === "GET" &&
      request.url === AGENT_CARD_ROUTE
    ) {
      writeJson(response, 200, this.agentCard());
      return;
    }
    if (request.method === "POST" && request.url === "/handshake") {
      await this.handshake(request, response, caller);
      return;
    }
    if (request.method === "POST" && request.url === "/handshake/verify") {
      await this.verifyHandshake(request, response, caller);
      return;
    }
    if (request.method !== "POST" || request.url !== "/") {
      response.writeHead(404).end();
      return;
    }

    const rawBody = await readBody(request);
    // Check the file generation before verifying, so even a swarm claim sees a
    // pairing another process completed: refreshing only for ids already in the
    // cache let the first swarm claim of a freshly paired id in as a peer.
    await this.refreshControlCredentials();
    const principal = this.verifyRequest(request, rawBody, tlsPeerId);
    if (principal === undefined) {
      this.unauthorized(response);
      return;
    }

    const version = request.headers[A2A_VERSION_HEADER.toLowerCase()];
    if (version !== A2A_PROTOCOL_VERSION) {
      // The spec is explicit: "If the version is not supported by the
      // interface, agents MUST return a VersionNotSupportedError". That is
      // -32009, not the generic -32600, and the distinction is not cosmetic:
      // a peer routes on the code, and -32600 tells it its request was
      // malformed when in fact the request was fine and the version was not.
      const error = new PiMeshError(
        A2A_ERROR_CODES.VersionNotSupported,
        `Unsupported ${A2A_VERSION_HEADER}; expected ${A2A_PROTOCOL_VERSION}`,
      );
      writeJson(response, 200, errorResponse(null, error));
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(rawBody.toString("utf8")) as unknown;
    } catch {
      writeJson(response, 200, rpcError(null, -32700, "Parse error"));
      return;
    }
    if (!isRequest(body)) {
      writeJson(response, 200, rpcError(null, -32600, "Invalid Request"));
      return;
    }
    if (tlsPeerId !== undefined && body.method !== "message/send") {
      writeJson(response, 200, errorResponse(body.id, restrictedTls()));
      return;
    }
    if (body.method === "message/stream") {
      await this.streamMessage(body, principal, request, response);
      return;
    }
    try {
      const result = await this.call(body, principal, request, caller);
      // Acknowledge on `finish`, not on a flag read before the write. `finish`
      // never fires for a response whose socket was destroyed (verified: only
      // `close` fires), so it is positive evidence the payload actually left.
      // A pre-write check also passes when the socket dies during the write,
      // which would mark a job delivered that the peer never heard about and
      // exempt it from the reaping deadline - the exact orphan the deadline
      // exists to prevent. The remaining window (accepted by the kernel, never
      // sent) is not closable from here and is why the deadline is best-effort.
      response.once("finish", () => {
        this.options.jobs?.acknowledgeResult(result);
      });
      writeJson(response, 200, { jsonrpc: "2.0", id: body.id, result });
    } catch (error) {
      writeJson(response, 200, errorResponse(body.id, error));
    }
  }

  private unauthorized(response: ServerResponse): void {
    writeJson(
      response,
      200,
      errorResponse(
        null,
        new PiMeshError(ErrorCode.Unauthorized, "Unauthorized"),
      ),
    );
  }

  /**
   * Replace the control credentials keyed by canonical id, marking duplicate
   * ids null. Also the one place a successful start clears a previous
   * generation's stale state.
   */
  private setControlCredentials(entries: readonly ControlCredential[]): void {
    const byId = new Map<string, ControlCredential | null>();
    for (const entry of entries) {
      const controlId = canonicalId(entry.controlId);
      byId.set(controlId, byId.has(controlId) ? null : { ...entry, controlId });
    }
    this.controlCredentials = byId;
    this.controlCredentialsStale = false;
  }

  /**
   * Re-read the credentials file when its generation moved, so a pairing made
   * by another process takes effect without a restart. Only the file's
   * contents move: a known control id keeps its own credential and a swarm
   * peer keeps the swarm key.
   */
  private async refreshControlCredentials(): Promise<void> {
    const path = this.controlCredentialsPath;
    if (path === undefined) return;
    let mtimeMs: number | undefined;
    try {
      mtimeMs = await controlCredentialsMtime(path);
    } catch {
      // An uncheckable generation cannot vouch for the cached credentials.
      this.controlCredentialsStale = true;
      return;
    }
    if (
      !this.controlCredentialsStale &&
      mtimeMs === this.controlCredentialsMtimeMs
    ) {
      return;
    }
    try {
      this.setControlCredentials(await loadControlCredentials({ path }));
      this.controlCredentialsMtimeMs = mtimeMs;
    } catch {
      // An unreadable file is neither a revocation (dropping the list would let
      // the swarm key authenticate a paired id) nor a reason to keep the cached
      // entries in force (the file may have rotated them). Keep them for
      // classification, deny them, and leave the generation so the next
      // request retries the read.
      this.controlCredentialsStale = true;
    }
  }

  /**
   * Verify a signed request and return the peer it came from, or undefined if
   * the proof does not hold. The caller needs the identity, not just the
   * verdict: the spawn gate (ADR 0008) is keyed on it.
   */
  private verifyRequest(
    request: IncomingMessage,
    body: Uint8Array,
    tlsPeerId: string | undefined,
  ): Principal | undefined {
    const peerId = header(request, PI_MESH_HEADERS.peer);
    const nonce = header(request, PI_MESH_HEADERS.nonce);
    const timestamp = header(request, PI_MESH_HEADERS.timestamp);
    const signature = header(request, PI_MESH_HEADERS.signature);
    if (
      peerId === undefined ||
      nonce === undefined ||
      timestamp === undefined ||
      signature === undefined
    ) {
      return undefined;
    }
    const now = Date.now();
    // Accept against the same value the replay lifetime is derived from, so the
    // acceptance window and the cache entry cannot disagree.
    const accepted = acceptTimestamp(timestamp, new Date(now));
    if (accepted === undefined) return undefined;
    const identity = this.identity;
    if (identity === undefined) return undefined;
    // Lowercase lookup, the same rule the execution gate uses and the spelling
    // entries are keyed by; the transcript below keeps the claimed bytes. A
    // null binding is a duplicate id and a stale one an unreadable generation:
    // both refuse rather than guess a credential or fall back to the swarm key.
    const binding = this.controlCredentials.get(canonicalId(peerId));
    if (
      tlsPeerId !== undefined &&
      (peerId !== tlsPeerId || binding !== undefined)
    )
      return undefined;
    if (binding === null) return undefined;
    if (binding !== undefined && this.controlCredentialsStale) return undefined;
    const control = binding;
    const key =
      control === undefined ? this.swarmKey : controlCredentialBytes(control);
    if (key === undefined) return undefined;
    if (
      !verifyRequestSignature(
        key,
        {
          method: request.method ?? "",
          path: request.url ?? "/",
          body,
          peerId,
          // Verifying against our OWN peer id is what makes a captured request
          // useless elsewhere: a signature made out to another agent does not
          // verify here, so it cannot be replayed against every member.
          recipientPeerId: identity.peerId,
          nonce,
          timestamp,
        },
        signature,
      )
    ) {
      return undefined;
    }
    this.pruneReplay(now);
    // A paired control is known by its canonical id; any other principal keeps
    // the exact spelling it claimed.
    const principalId = control === undefined ? peerId : control.controlId;
    const replayKey = `${principalId}\u0000${nonce}`;
    if (this.replay.has(replayKey)) return undefined;
    // Hard cap: discard the OLDEST INSERTED nonce so an input flood cannot grow
    // memory. That is deliberately not "the entry nearest to expiring": a
    // request dated in the future is retained for longer than one dated in the
    // past, so insertion order and expiry order are not the same. The choice is
    // deterministic and not caller-controlled either way.
    if (this.replay.size >= this.maxReplayEntries) {
      const oldest = this.replay.keys().next().value;
      if (oldest !== undefined) this.replay.delete(oldest);
    }
    // Expire relative to whichever is LATER. A request may legitimately be dated
    // up to the skew tolerance in the future and stays acceptable until that
    // instant plus the window; expiring at receipt-plus-window would leave it
    // replayable after its documented acceptance window had already closed.
    this.replay.set(replayKey, Math.max(accepted, now) + REPLAY_WINDOW_MS);
    return {
      id: principalId,
      kind: control === undefined ? "peer" : "control",
    };
  }

  private pruneReplay(now: number): void {
    for (const [key, expiresAt] of this.replay) {
      if (expiresAt <= now) this.replay.delete(key);
    }
  }

  private async tlsHandshakeAllowed(
    peerId: string,
    tlsPeerId: string | undefined,
  ): Promise<boolean> {
    if (tlsPeerId === undefined) return true;
    if (peerId !== tlsPeerId) return false;
    await this.refreshControlCredentials();
    return !this.controlCredentials.has(canonicalId(peerId));
  }

  private async handshake(
    request: IncomingMessage,
    response: ServerResponse,
    caller: RoamTlsCaller | undefined,
  ): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse((await readBody(request)).toString("utf8")) as unknown;
    } catch {
      handshakeFailure(response, "invalid_json");
      return;
    }
    const body = handshakeObject(value);
    if (body === undefined) {
      handshakeFailure(response, "invalid_hello");
      return;
    }
    if (!(await this.tlsHandshakeAllowed(body.peer_id, caller?.peerId))) {
      handshakeFailure(response, "unauthorized", 403);
      return;
    }
    const identity = this.identity;
    const key = this.swarmKey;
    if (identity === undefined || key === undefined) {
      handshakeFailure(response, "unavailable");
      return;
    }
    const now = Date.now();
    this.pruneHandshakes(now);
    const serverNonce = createNonce();
    const transcript: HandshakeTranscript = {
      clientPeerId: body.peer_id,
      clientNonce: body.nonce,
      serverPeerId: identity.peerId,
      serverNonce,
    };
    // Keyed by the SERVER nonce, which the verify POST echoes back, so the
    // lookup below is exact and needs no search. The client nonce must NOT also
    // be accepted as a lookup key: a client that repeats a hello leaves several
    // pending entries sharing one client nonce, and resolving that ambiguity by
    // scanning for the oldest entry made the server validate a proof against a
    // superseded transcript while rejecting the current one.
    // Refuse rather than evict. This route carries no proof, so evicting the
    // oldest pending hello would let an unauthenticated flood displace the one a
    // legitimate peer is about to verify. Nothing is issued either way, so a
    // refusal is cheap to retry.
    if (this.pendingHandshakes.size >= this.maxPendingHandshakes) {
      handshakeFailure(response, "too_many_pending_handshakes", 503);
      return;
    }
    this.pendingHandshakes.set(handshakeKey(body.peer_id, serverNonce), {
      transcript,
      expiresAt: now + REPLAY_WINDOW_MS,
      binding: caller?.binding,
    });
    writeJson(response, 200, {
      peer_id: identity.peerId,
      nonce: serverNonce,
      hmac: computeHandshakeHmac(key, encodeTranscript(transcript)),
    });
  }

  private async verifyHandshake(
    request: IncomingMessage,
    response: ServerResponse,
    caller: RoamTlsCaller | undefined,
  ): Promise<void> {
    let value: unknown;
    try {
      value = JSON.parse((await readBody(request)).toString("utf8")) as unknown;
    } catch {
      handshakeFailure(response, "invalid_json");
      return;
    }
    const body = handshakeObject(value);
    const identity = this.identity;
    const key = this.swarmKey;
    if (body === undefined || identity === undefined || key === undefined) {
      handshakeFailure(response, "invalid_proof");
      return;
    }
    if (!(await this.tlsHandshakeAllowed(body.peer_id, caller?.peerId))) {
      handshakeFailure(response, "unauthorized", 403);
      return;
    }
    this.pruneHandshakes(Date.now());
    // Exact lookup, no scan. The client nonce is deliberately not accepted
    // here: it cannot identify a single pending handshake once a client repeats
    // a hello, and the scan that used to paper over that matched whichever
    // entry came first. Echo the SERVER nonce instead.
    const pendingKey = handshakeKey(body.peer_id, body.nonce);
    const pending = this.pendingHandshakes.get(pendingKey);
    if (
      pending === undefined ||
      pending.binding !== caller?.binding ||
      !verifyHandshakeHmac(key, body.hmac, encodeTranscript(pending.transcript))
    ) {
      handshakeFailure(response, "invalid_proof");
      return;
    }
    this.pendingHandshakes.delete(pendingKey);
    writeJson(response, 200, { ok: true });
  }

  private pruneHandshakes(now: number): void {
    for (const [key, pending] of this.pendingHandshakes) {
      if (pending.expiresAt <= now) this.pendingHandshakes.delete(key);
    }
  }

  /**
   * The single execution gate (ADR 0008). Every dispatch path must call this
   * before touching a skill: `message/send` and `message/stream` are separate
   * routes, and a gate present in only one of them is a bypass waiting for the
   * day a gated skill becomes streamable.
   *
   * Gated only when the skill is actually served, because the two refusals mean
   * different things: -32102 says "this agent does it, but not for you", while
   * -32004 says "this agent does not do it at all". Reporting a spawn denial
   * for a skill that was never implemented would be a lie, and a peer routes on
   * the code.
   */
  private gateExecution(
    skill: string,
    peerId: string,
    skills = this.skills,
  ): void {
    if (!skills.has(skill)) return;
    assertExecutionAllowed(this.spawnPolicy, peerId, skill);
  }

  /**
   * ADRs 0024 and 0037: presence and Roam claims are local-only. Each is
   * accepted only over an actual loopback TCP connection, after the swarm-key
   * proof authenticated a `peer` principal whose id is this agent's own local
   * swarm identity. Paired control principals, non-loopback swarm members and
   * an absent transport are all refused.
   */
  private localSwarmAllowed(
    principal: Principal,
    incoming: IncomingMessage,
    remoteTls: boolean,
  ): boolean {
    if (remoteTls) return false;
    const identity = this.identity;
    if (identity === undefined) return false;
    if (principal.kind !== "peer") return false;
    if (principal.id !== identity.peerId) return false;
    return isLoopbackRemoteAddress(incoming.socket?.remoteAddress);
  }

  private async call(
    request: JsonRpcRequest,
    principal: Principal,
    incoming: IncomingMessage,
    caller: RoamTlsCaller | undefined,
  ): Promise<unknown> {
    if (request.method === "message/send") {
      const params = objectParams(request.params);
      const call = invocation(params.message);
      const remoteTls = caller !== undefined;
      if (caller?.binding.profile === "delegation") {
        if (!dedicatedSkill(call.skill)) throw restrictedTls();
        return this.delegate(
          params,
          call.input,
          principal,
          caller,
          call.skill,
          incoming.socket,
        );
      }
      if (dedicatedSkill(call.skill)) throw restrictedTls();
      const observer = caller?.binding.profile === "observer";
      if (call.skill === "roam.report" && !this.options.roamObserverTls)
        throw restrictedTls();
      if (observer !== (call.skill === "roam.observe")) throw restrictedTls();
      if (
        observer &&
        (!call.input ||
          typeof call.input !== "object" ||
          Array.isArray(call.input) ||
          (Object.keys(call.input).length !== 0 &&
            !(
              Object.keys(call.input).length === 1 &&
              Object.hasOwn(call.input, "version") &&
              objectParams(call.input).version === 2
            )))
      )
        throw new PiMeshError(
          -32602,
          "roam.observe requires {} or {version:2}",
        );
      if (
        remoteTls &&
        !observer &&
        call.skill !== "intercom.list" &&
        (call.skill !== "intercom.send" || !isExactIntercomInput(call.input))
      ) {
        throw restrictedTls();
      }
      const localPresence =
        call.skill === "session.presence" ||
        call.skill === "roam.report" ||
        call.skill === "intercom.claim" ||
        call.skill === "intercom.return" ||
        call.skill === "intercom.ack";
      if (
        localPresence &&
        !this.localSwarmAllowed(principal, incoming, remoteTls)
      ) {
        throw new PiMeshError(
          ErrorCode.Unauthorized,
          `${call.skill} is restricted to the local swarm identity over loopback`,
        );
      }
      if (localPresence) {
        // Validate the wire keys BEFORE trusted metadata is injected, so an
        // underscore-prefixed extra (or a spoofed `_presenceLocal`) is refused
        // with -32602 exactly like any other unexpected field.
        if (
          typeof call.input === "object" &&
          call.input !== null &&
          !Array.isArray(call.input)
        ) {
          const allowed =
            call.skill === "roam.report"
              ? ["endpoint_id", "instance_id", "report", "observedAt"]
              : call.skill === "session.presence"
                ? ["action", "session_id", "instance_id", "broker", "roam"]
                : call.skill === "intercom.return"
                  ? ["endpoint_id", "instance_id", "peer_id", "destination"]
                  : [
                      "notice_id",
                      "endpoint_id",
                      "instance_id",
                      call.skill === "intercom.claim"
                        ? "want_ack"
                        : "ack_token",
                    ];
          for (const key of Object.keys(call.input)) {
            if (!allowed.includes(key)) {
              throw new PiMeshError(
                -32602,
                `${call.skill} rejects unexpected field: ${key}`,
              );
            }
          }
        }
      }
      this.gateExecution(call.skill, principal.id);
      // ADRs 0026–0029: TLS or actual loopback before any handler runs.
      const interactiveStart =
        typeof call.input === "object" &&
        call.input !== null &&
        "interactive" in call.input &&
        call.input.interactive === true &&
        (call.skill === "session.resume" ||
          (call.skill === "process.spawn" && !("prompt" in call.input)));
      if (
        (interactiveStart || CONFIDENTIAL_SKILLS.includes(call.skill)) &&
        !this.confidential(incoming)
      ) {
        throw new PiMeshError(
          PI_MESH_CONFIDENTIAL_REQUIRED,
          `${call.skill} requires a confidential transport (TLS or loopback)`,
        );
      }
      // Reject caller-supplied metadata before the trusted markers overwrite it.
      if (
        (call.skill === "workspace.list" ||
          call.skill === "workspace.create" ||
          call.skill === "session.queue" ||
          call.skill === "session.enqueue") &&
        Object.keys(objectParams(call.input)).some((key) => key.startsWith("_"))
      ) {
        throw new PiMeshError(-32602, `${call.skill} rejects reserved fields`);
      }
      const inputWithPeer =
        typeof call.input === "object" &&
        call.input !== null &&
        !Array.isArray(call.input)
          ? {
              ...(call.input as Record<string, unknown>),
              _peerId: principal.id,
              _principalKind: principal.kind,
              _localPeerId: this.identity?.peerId,
              ...(call.skill === "roam.observe" ? { _observer: observer } : {}),
              ...(localPresence ? { _presenceLocal: true } : {}),
              ...(call.skill === "intercom.send" ||
              call.skill === "intercom.list"
                ? {
                    _roamConfidential: isConfidentialRequest(incoming),
                    _roamRemoteTls: remoteTls,
                  }
                : {}),
            }
          : call.input;
      if (call.skill === "mesh.handoff") {
        const task = this.tasks.create(
          call.contextId === undefined ? {} : { contextId: call.contextId },
        );
        try {
          const outcome = await this.skills.invoke(call.skill, inputWithPeer);
          if (
            typeof outcome !== "object" ||
            outcome === null ||
            Array.isArray(outcome) ||
            typeof (outcome as { accepted?: unknown }).accepted !== "boolean"
          ) {
            throw new Error("mesh.handoff returned an invalid outcome");
          }
          if (!(outcome as { accepted: boolean }).accepted) {
            return {
              task: this.tasks.update(task.id, "TASK_STATE_REJECTED"),
            };
          }
          const handoffResult = (outcome as { result?: unknown }).result;
          const handles =
            typeof handoffResult === "object" &&
            handoffResult !== null &&
            !Array.isArray(handoffResult)
              ? (handoffResult as {
                  session_id?: unknown;
                  job_id?: unknown;
                })
              : {};
          const result = {
            task_id: task.id,
            session_id: handles.session_id,
            job_id: handles.job_id,
          };
          const statusMessage = messageFrom(result, call.contextId, task.id);
          return {
            task: this.tasks.update(
              task.id,
              "TASK_STATE_WORKING",
              statusMessage,
            ),
          };
        } catch (error) {
          this.tasks.delete(task.id);
          throw error;
        }
      }
      const result = await this.skills.invoke(call.skill, inputWithPeer);
      return { message: messageFrom(result, call.contextId) };
    }
    if (request.method === "tasks/get") {
      const params = objectParams(request.params);
      const taskId = params.id;
      if (typeof taskId !== "string")
        throw new PiMeshError(-32602, "Invalid params");
      const task = this.tasks.get(taskId);
      if (task === undefined) throw new PiMeshError(-32001, "Task not found");
      return task;
    }
    if (request.method === "tasks/cancel") {
      const params = objectParams(request.params);
      const taskId = params.id;
      if (typeof taskId !== "string")
        throw new PiMeshError(-32602, "Invalid params");
      const task = this.tasks.cancel(taskId);
      if (task === undefined) throw new PiMeshError(-32001, "Task not found");
      return task;
    }
    throw new RpcFailure(-32601, "Method not found");
  }

  private async delegate(
    params: Record<string, unknown>,
    input: unknown,
    principal: Principal,
    caller: RoamTlsCaller,
    skill: DedicatedSkill,
    socket: Socket,
  ): Promise<unknown> {
    const skills = this.delegation?.skills;
    const peerId = caller.peerId;
    if (
      !skills?.has(skill) ||
      principal.kind !== "peer" ||
      principal.id !== peerId
    ) {
      throw restrictedTls();
    }
    const message = objectParams(params.message);
    const parts = message.parts as unknown[]; // Checked by invocation.
    if (
      Object.keys(params).length !== 1 ||
      Object.keys(message).some(
        (key) => !["role", "messageId", "parts"].includes(key),
      ) ||
      parts.length !== 1 ||
      Object.keys(objectParams(parts[0])).length !== 1 ||
      Object.keys(objectParams(objectParams(parts[0]).data)).length !== 2
    ) {
      throw new PiMeshError(
        -32602,
        `${skill} requires a single skill data part with no options`,
      );
    }
    const request =
      skill === "roam.delegate"
        ? delegationRequest(input)
        : skill === "roam.confirm"
          ? confirmationRequest(input)
          : outcomeRequest(input);
    const recheck = (): void => {
      // A worker claim cannot await a credential reload or trust a stale classification.
      if (
        this.delegationBinding !== caller.binding ||
        this.controlCredentialsStale ||
        this.controlCredentials.has(canonicalId(peerId)) ||
        (this.controlCredentialsPath !== undefined &&
          statSync(this.controlCredentialsPath, { throwIfNoEntry: false })
            ?.mtimeMs !== this.controlCredentialsMtimeMs)
      ) {
        throw restrictedTls();
      }
      this.gateExecution(skill, peerId, skills);
    };
    return {
      message: messageFrom(
        await skills.invoke(skill, {
          peerId,
          request,
          recheck: Object.assign(recheck, {
            generation: caller.binding.generation,
          }),
          ...(skill === "roam.awaitOutcome" ? { socket } : {}),
        }),
      ),
    };
  }

  private async waitForOutcome(
    socket: Socket,
    recheck: DelegationCheck,
    request: RoamDelegationAcceptance,
    observe: (
      check: DelegationCheck,
      signal: AbortSignal,
    ) => Promise<{ projection: unknown; authorizeRelease: () => boolean }>,
  ) {
    // ADR 0072: timing out the caller does not free capacity. A broken
    // adapter ignoring cancellation must not accumulate abandoned waits.
    const unavailable = () =>
      new PiMeshError(-32004, "Roam outcome unavailable");
    if (this.outcomeWait || socket.destroyed) throw unavailable();
    const controller = new AbortController();
    this.outcomeWait = controller;
    const { signal } = controller;
    const deadline = performance.now() + 2500;
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, 2500);
    socket.once("close", cancel);
    const stopped = new Promise<never>((_, reject) =>
      signal.addEventListener("abort", () => reject(unavailable()), {
        once: true,
      }),
    );
    const check = () => {
      recheck();
      if (signal.aborted || socket.destroyed || performance.now() >= deadline)
        throw unavailable();
    };
    try {
      const result = Promise.resolve()
        .then(() => {
          check();
          return observe(
            Object.assign(check, { generation: recheck.generation }),
            signal,
          );
        })
        .finally(() => {
          this.outcomeWait = undefined;
        });
      const observed = await Promise.race([result, stopped]);
      const report = verifiedOutcome(observed.projection, request);
      check();
      if (observed.authorizeRelease() !== true) throw unavailable();
      // A synchronous grant callback can itself cross the deadline.
      check();
      return report;
    } catch {
      throw unavailable();
    } finally {
      clearTimeout(timer);
      socket.off("close", cancel);
    }
  }

  private async streamMessage(
    request: JsonRpcRequest,
    principal: Principal,
    incoming: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    try {
      const call = invocation(objectParams(request.params).message);
      if (dedicatedSkill(call.skill)) throw restrictedTls();
      // The same gate as message/send: this is a second dispatch path, and
      // gating only one of them would leave a silence hole the moment a gated
      // skill becomes streamable.
      this.gateExecution(call.skill, principal.id);
      // Two streamable skills, two dispatches (ADR 0022 supersedes the
      // one-streamable-skill rule): `session.stream` takes a session id and
      // replays transcript entries, while `mesh.watch` takes no session id
      // and streams inventory facts only. They must not share an iterator.
      if (call.skill === "mesh.watch") {
        await this.streamWatch(call, principal, incoming, response);
        return;
      }
      if (call.skill !== "session.stream")
        throw new RpcFailure(
          -32004,
          "Streaming is only supported by session.stream and mesh.watch",
        );
      const input = call.input;
      if (
        typeof input !== "object" ||
        input === null ||
        Array.isArray(input) ||
        typeof (input as Record<string, unknown>).id !== "string"
      ) {
        throw new PiMeshError(-32602, "session.stream requires input.id");
      }
      const id = (input as Record<string, unknown>).id as string;
      const task = this.tasks.create(
        call.contextId === undefined ? {} : { contextId: call.contextId },
      );
      const live = this.options.jobs?.liveStream(id);
      const iterator =
        (live as AsyncIterableIterator<LiveStreamEvent> | undefined) ??
        (this.options.stream ?? sessionStream)({ id }, this.options);
      let closed = false;
      const stop = (): void => {
        closed = true;
        if ("stop" in iterator && typeof iterator.stop === "function")
          void iterator.stop();
        else void iterator.return?.();
      };
      incoming.once("aborted", stop);
      response.once("close", stop);
      response.writeHead(200, {
        "A2A-Version": A2A_PROTOCOL_VERSION,
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      writeSse(response, { task });
      for (;;) {
        const next = await iterator.next();
        if (closed || next.done) break;
        const event: StreamResponse = {
          message: messageFrom(
            (next.value as { data: unknown }).data,
            call.contextId,
            task.id,
          ),
        };
        writeSse(response, event);
      }
      if (!closed) {
        this.tasks.update(task.id, "TASK_STATE_COMPLETED");
        response.end();
      }
    } catch (error) {
      if (!response.headersSent)
        writeJson(response, 200, errorResponse(request.id, error));
      else response.destroy();
    }
  }

  /**
   * The inventory-watch dispatch (ADR 0022), deliberately separate from the
   * session-stream path above: the watch takes no session id, streams
   * inventory facts (never transcript entries) from its own iterator with
   * its own bounded buffer, and needs no execution grant - watching is not
   * executing, so the dispatch gate above is untouched beyond the shared
   * peer check every dispatch path already performs.
   */
  private async streamWatch(
    call: { skill: string; input: unknown; contextId?: string },
    principal: Principal,
    incoming: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const input = call.input;
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      throw new PiMeshError(-32602, "mesh.watch input must be an object");
    }
    if ("id" in input) {
      throw new PiMeshError(-32602, "mesh.watch takes no session id");
    }
    // Watching is not executing: no execution grant, no gate change. The
    // only refusal is the shared availability one - a machine with no
    // recognised session layout answers -32004, naming what is missing,
    // exactly as a unary call through the registry would.
    assertSkillRequirement("mesh.watch", {
      jobsAvailable: this.options.jobs !== undefined,
      runsAvailable: this.runsAvailable,
      sessionsAvailable: this.sessionsAvailable,
      intercomAvailable: this.intercomAvailable,
    });
    const task = this.tasks.create(
      call.contextId === undefined ? {} : { contextId: call.contextId },
    );
    // The watch reuses the registry's runs epoch (M8-7): the same plane the
    // run.list / run.findings handlers read, so runs and findings ride this
    // subscription with no second evaluator. A bare registry has no plane
    // and the watch omits both - absent, never fabricated.
    const runs = this.skills.runsPlane;
    // M1.3 slice 3 (ADR 0024): filter live job metadata inside the watch
    // before it diffs and queues frames, so opt-out emits `job-removed`,
    // re-entry emits `job`, and a hidden job payload is never enqueued.
    // Session file inventory is historical and stays unchanged; job
    // lifecycle tracking and stop/abort are untouched.
    const jobVisible = (job: ReturnType<JobManager["list"]>[number]): boolean =>
      jobVisibleToPrincipal(principal, job, this.presence);
    const iterator = (this.options.watch ?? sessionWatch)({
      ...(this.options.sessionsRoot === undefined
        ? {}
        : { sessionsRoot: this.options.sessionsRoot }),
      ...(this.options.jobs === undefined ? {} : { jobs: this.options.jobs }),
      jobVisible,
      ...(runs === undefined ? {} : { runs }),
      ...(this.options.watchPollIntervalMs === undefined
        ? {}
        : { pollIntervalMs: this.options.watchPollIntervalMs }),
      ...(this.options.watchReconcileIntervalMs === undefined
        ? {}
        : { reconcileIntervalMs: this.options.watchReconcileIntervalMs }),
      ...(this.options.watchMaxBufferedFrames === undefined
        ? {}
        : { maxBufferedFrames: this.options.watchMaxBufferedFrames }),
    });
    let closed = false;
    const stop = (): void => {
      closed = true;
      void iterator.stop();
    };
    incoming.once("aborted", stop);
    response.once("close", stop);
    response.writeHead(200, {
      "A2A-Version": A2A_PROTOCOL_VERSION,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });
    writeSse(response, { task });
    for (;;) {
      const next = await iterator.next();
      if (closed || next.done) break;
      const event: StreamResponse = {
        message: messageFrom(next.value, call.contextId, task.id),
      };
      writeSse(response, event);
    }
    if (!closed) {
      this.tasks.update(task.id, "TASK_STATE_COMPLETED");
      response.end();
    }
  }
}

function isExactIntercomInput(input: unknown): boolean {
  return (
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    typeof (input as Record<string, unknown>).target_id === "string" &&
    !("to" in input)
  );
}

function restrictedTls(): PiMeshError {
  return new PiMeshError(
    ErrorCode.Unauthorized,
    "Request is not allowed on the remote Roam TLS binding",
  );
}

function listen(
  server: Server | HttpsServer,
  port: number,
  host: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function closeListener(server: Server | HttpsServer): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => (error === undefined ? resolve() : reject(error)));
    // Also end sockets mid-request (including ordinary HTTP SSE).
    server.closeAllConnections();
  });
}

const CONFIDENTIAL_SKILLS: readonly string[] = [
  "session.queue",
  "session.enqueue",
  "workspace.list",
  "workspace.create",
  "session.decisions",
  "session.decision.respond",
  "session.decisions.configure",
];

/**
 * ADR 0014's confidentiality rule, reused for interactive decisions: a TLS
 * connection terminated here or an actual loopback peer. Proxy headers are
 * not trusted; the check is on the socket itself.
 */
function isConfidentialRequest(request: IncomingMessage): boolean {
  const socket = request.socket as { encrypted?: boolean } | undefined;
  if (socket?.encrypted === true) return true;
  return isLoopbackRemoteAddress(request.socket?.remoteAddress);
}

class RpcFailure extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

function objectParams(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new PiMeshError(-32602, "Invalid params");
  return value as Record<string, unknown>;
}

function isRequest(value: unknown): value is JsonRpcRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return false;
  const request = value as Record<string, unknown>;
  return (
    request.jsonrpc === "2.0" &&
    isId(request.id) &&
    typeof request.method === "string"
  );
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer | string) => {
      const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buffer.length;
      if (size > MAX_BODY_BYTES) {
        reject(new PiMeshError(-32600, "Request body is too large"));
        request.destroy();
        return;
      }
      chunks.push(buffer);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
    request.on("error", reject);
  });
}

type HandshakeBody = {
  peer_id: string;
  nonce: string;
  hmac?: unknown;
};

function handshakeObject(value: unknown): HandshakeBody | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const body = value as Record<string, unknown>;
  if (
    typeof body.peer_id !== "string" ||
    typeof body.nonce !== "string" ||
    body.peer_id.length === 0 ||
    body.nonce.length === 0 ||
    body.peer_id.includes("\u0000") ||
    body.nonce.includes("\u0000")
  ) {
    return undefined;
  }
  return {
    peer_id: body.peer_id,
    nonce: body.nonce,
    ...("hmac" in body ? { hmac: body.hmac } : {}),
  };
}

function handshakeKey(peerId: string, nonce: string): string {
  return `${peerId}\u0000${nonce}`;
}

function handshakeFailure(
  response: ServerResponse,
  reason: string,
  status = 401,
): void {
  writeJson(response, status, { error: reason });
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name.toLowerCase()];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function writeJson(
  response: ServerResponse,
  status: number,
  value: unknown,
): void {
  response.writeHead(status, {
    "A2A-Version": A2A_PROTOCOL_VERSION,
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(value));
}

/**
 * The credentials file's mtime, or undefined when it does not exist yet - the
 * normal state before the first pairing. "Missing" and "present" therefore
 * compare unequal, so the first pairing is noticed as a change.
 */
async function controlCredentialsMtime(
  path: string,
): Promise<number | undefined> {
  try {
    return (await stat(path)).mtimeMs;
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return undefined;
    throw error;
  }
}

function writeSse(
  response: ServerResponse,
  value: StreamResponse | { task: unknown },
): void {
  response.write(`data: ${JSON.stringify(value)}\n\n`);
}

export function createAgentServer(
  options: AgentServerOptions = {},
): AgentServer {
  return new HttpAgentServer(options);
}

export async function startAgentServer(
  options: AgentServerOptions = {},
): Promise<AgentServer> {
  const server = createAgentServer(options);
  await server.start();
  return server;
}
