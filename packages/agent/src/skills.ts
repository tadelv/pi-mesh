// SPDX-License-Identifier: GPL-3.0-or-later
import { RunReports } from "./roam-observer.js";
import { RoamReturns } from "./roam-returns.js";

import {
  joinTxtValue,
  TXT_KEY_CAPABILITIES,
  type PeerSummary,
  type Skill,
} from "@pi-mesh/protocol";
import { basename, isAbsolute, relative, sep } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { ErrorCode, PiMeshError } from "@pi-mesh/shared";
import {
  hasIntercom,
  IntercomClient,
  type IntercomOptions,
} from "./intercom.js";
import {
  createRunsPlane,
  defaultRulesPath,
  defaultRunsTmp,
  hasRecognisedRunLayout,
  type RunsPlane,
} from "./runs.js";
import {
  MAX_STEER_MESSAGE_BYTES,
  TERMINAL_RUN_STATES,
  findRunDirsById,
  readRunState,
  stopRun,
  writeSteerRequest,
  type ProbeLivenessDeps,
} from "@pi-mesh/runs";
import { PeerRegistry } from "./registry.js";
import { SessionStore, type SessionStoreOptions } from "./sessions.js";
import { hasRecognisedSessionLayout } from "./sessions.js";
import { JobStartTimeoutError, type JobManager } from "./jobs.js";
import { ModelCatalog, hasExactModel } from "./model-catalog.js";
import { pinWorkspace, type WorkspaceOptions } from "./workspace.js";
import { defaultSessionsRoot, isPlainUuid } from "./sessions.js";
import {
  jobVisibleToPrincipal,
  jobWorkControlAllowed,
  SessionPresence,
  type PresencePrincipal,
  type PresencePrincipalKind,
  type RoamExport,
} from "./presence.js";
import {
  RoamAdmissions,
  ROAM_ENDPOINT_PREFIX,
  ROAM_SEND_MS,
} from "./roam-admission.js";

export type SkillInput = Record<string, unknown>;
export type SkillHandler = (input: SkillInput) => Promise<unknown>;

export interface SkillRegistryOptions
  extends SessionStoreOptions, WorkspaceOptions {
  registry?: PeerRegistry;
  jobs?: JobManager;
  piBinary?: string;
  modelCatalogTtlMs?: number;
  modelCatalogTimeoutMs?: number;
  /**
   * Temp root scanned for pi-subagents run directories. Defaults to the
   * real temp directory (overridable for tests, which must not depend on
   * machine state). Evaluated once, at registry creation: a machine that
   * gains a run layout later needs an agent restart (docs/PROTOCOL.md).
   */
  runsTmp?: string;
  /** Terminal-run listing window; defaults to RUNS_LIST_WINDOW_MS. */
  runsMaxAgeMs?: number;
  /** Operator threshold overrides; defaults to ~/.pi-mesh/rules.json. */
  rulesPath?: string;
  /** Clock for evaluated_at/probed_at; defaults to Date.now. */
  runsNow?: () => number;
  /** Liveness probe dependencies, so tests can inject the probe. */
  runsLiveness?: ProbeLivenessDeps;
  /**
   * Installed pi-subagents version override for the control version gate.
   * Production omits this: the runs package resolves the version from the
   * loaded pi-subagents package manifest.
   */
  runsInstalledVersion?: string;
  /** Deterministic steer request ids for tests; defaults to randomUUID. */
  runsRandomId?: () => string;
  /**
   * Closed-inbox predicate for the steer writer (pre- and post-write
   * check). Defaults to the real marker file; inject a sequence to test
   * the post-write re-check deterministically.
   */
  runsIsInboxClosed?: (runDir: string) => boolean;
  /**
   * Test-only hook run after the fresh status read and before either
   * writer, so a test can close the inbox in between deterministically.
   * Production leaves it undefined.
   */
  runsBeforeWrite?: (runDir: string) => void;
  /**
   * Local intercom broker (ADR 0023). `available` is the startup health
   * probe answer; card, caps and dispatch agree on it. Defaults to absent.
   */
  intercom?: IntercomOptions;
  /**
   * Volatile session-presence lease table (ADR 0024). Injectable so tests can
   * drive the monotonic clock and bound deterministically; defaults to a fresh
   * in-memory table that dies with the agent.
   */
  presence?: SessionPresence;
  /** AgentServer's current authenticated-principal and execution policy check. */
  assertRoamSender?: (sender: PresencePrincipal) => void;
}

/** Who may call a skill: any swarm member, or only an execution grantee. */
export type SkillExposure = "peer" | "gated";

/**
 * The local requirement, independent of the caller's execution grant.
 */
export type SkillRequirement =
  "none" | "jobs" | "run-layout" | "sessions" | "intercom" | "workspace";

export interface SkillClassification {
  exposure: SkillExposure;
  requires: SkillRequirement;
  /**
   * ADR 0024: served only on the local listener for the local swarm identity,
   * so it is deliberately excluded from servedSkills (card and mDNS caps).
   */
  localOnly?: boolean;
  observerOnly?: boolean;
  delegationOnly?: boolean;
}

/**
 * The single declaration of every skill the agent serves (M8-3/M8-5). The
 * agent card, the mDNS TXT `caps` record (both via `servedSkills`) and the
 * server's dispatch refusal (`assertSkillRequirement`, and the spawn gate
 * via `isExecutionSkill`) all read from this table - never from a parallel
 * assumption. In particular, execution skills need a JobManager but the
 * run reads need a run layout instead: a read that needs no jobs must not
 * be advertised as unavailable merely because no job manager exists, and a
 * skill that cannot run must never be advertised.
 */
export const SKILL_CLASSIFICATION: Record<Skill, SkillClassification> = {
  "mesh.peers": { exposure: "peer", requires: "none" },
  "session.list": { exposure: "peer", requires: "none" },
  "session.read": { exposure: "peer", requires: "none" },
  "session.stream": { exposure: "peer", requires: "none" },
  "session.models": { exposure: "peer", requires: "none" },
  "mesh.watch": { exposure: "peer", requires: "sessions" },
  "process.list": { exposure: "peer", requires: "jobs" },
  "process.stop": { exposure: "peer", requires: "jobs" },
  "session.abort": { exposure: "peer", requires: "jobs" },
  "session.commands": { exposure: "peer", requires: "jobs" },
  "session.status": { exposure: "peer", requires: "jobs" },
  "process.spawn": { exposure: "gated", requires: "jobs" },
  "workspace.list": { exposure: "gated", requires: "workspace" },
  "workspace.create": { exposure: "gated", requires: "workspace" },
  "session.steer": { exposure: "gated", requires: "jobs" },
  "session.queue": { exposure: "gated", requires: "jobs" },
  "session.enqueue": { exposure: "gated", requires: "jobs" },
  "session.resume": { exposure: "gated", requires: "jobs" },
  "session.set_model": { exposure: "gated", requires: "jobs" },
  "mesh.handoff": { exposure: "gated", requires: "jobs" },
  "run.list": { exposure: "peer", requires: "run-layout" },
  "run.findings": { exposure: "peer", requires: "run-layout" },
  // M8-8: run control behind the folded grant (ADR 0021 decision 2). Both
  // verbs are gated execution that needs a recognised run layout - never a
  // JobManager, and never a pid signal. Registered through
  // registerExecution so they join the shared dispatch gate; there is
  // deliberately NO handler-local grant check here.
  "run.stop": { exposure: "gated", requires: "run-layout" },
  "run.steer": { exposure: "gated", requires: "run-layout" },
  // ADR 0023: live local liveness is a read (peer); sending into a session
  // starts a model turn and is therefore execution (gated, ADR 0008).
  "intercom.list": { exposure: "peer", requires: "intercom" },
  "intercom.send": { exposure: "gated", requires: "intercom" },
  // ADR 0024: local-only registration of live session presence, restricted to
  // the local swarm identity over an actual loopback connection by the server.
  // It is a collaboration signal, never a JobRecord or an execution grant, and
  // is not advertised on the LAN (servedSkills excludes localOnly entries).
  "session.presence": {
    exposure: "peer",
    requires: "none",
    localOnly: true,
  },
  "roam.report": { exposure: "peer", requires: "intercom", localOnly: true },
  "roam.observe": {
    exposure: "peer",
    requires: "intercom",
    observerOnly: true,
  },
  "roam.confirm": { exposure: "gated", requires: "none", delegationOnly: true },
  "roam.steer": { exposure: "gated", requires: "none", delegationOnly: true },
  "roam.stop": { exposure: "peer", requires: "none", delegationOnly: true },
  "roam.abort": { exposure: "peer", requires: "none", delegationOnly: true },
  "roam.review": { exposure: "peer", requires: "none", delegationOnly: true },
  "roam.pending": { exposure: "peer", requires: "none", delegationOnly: true },
  "roam.awaitOutcome": {
    exposure: "peer",
    requires: "none",
    delegationOnly: true,
  },
  "roam.outcome": { exposure: "peer", requires: "none", delegationOnly: true },
  "roam.delegate": {
    exposure: "gated",
    requires: "none",
    delegationOnly: true,
  },
  "intercom.claim": { exposure: "peer", requires: "intercom", localOnly: true },
  "intercom.return": {
    exposure: "peer",
    requires: "intercom",
    localOnly: true,
  },
  "intercom.ack": { exposure: "peer", requires: "intercom", localOnly: true },
  // ADR 0026 (M2): interactive job decisions behind the existing execution
  // gate. All three need a job manager, and the server additionally requires
  // a confidential transport (TLS or loopback) before dispatch.
  "session.decisions": { exposure: "gated", requires: "jobs" },
  "session.decision.respond": { exposure: "gated", requires: "jobs" },
  "session.decisions.configure": { exposure: "gated", requires: "jobs" },
};

function classified(
  exposure: SkillExposure,
  requires: SkillRequirement,
): Skill[] {
  return (Object.keys(SKILL_CLASSIFICATION) as Skill[]).filter(
    (skill) =>
      SKILL_CLASSIFICATION[skill]!.exposure === exposure &&
      SKILL_CLASSIFICATION[skill]!.requires === requires &&
      SKILL_CLASSIFICATION[skill]!.localOnly !== true &&
      SKILL_CLASSIFICATION[skill]!.observerOnly !== true &&
      SKILL_CLASSIFICATION[skill]!.delegationOnly !== true,
  );
}

export const ALWAYS_SERVED_SKILLS: readonly Skill[] = classified(
  "peer",
  "none",
);

export const JOB_SKILLS: readonly Skill[] = classified("peer", "jobs");

export const RUN_SKILLS: readonly Skill[] = classified("peer", "run-layout");

/**
 * Skills that start or steer work, and so require the local spawn policy
 * (ADR 0008). Every gated skill, whatever its machine requirement: the gate
 * is about WHO may execute, the requirement about WHAT this machine can do.
 * `intercom.send` starts a model turn in a live session (ADR 0008:60-62),
 * so it is here even though it needs a broker, not a JobManager.
 *
 * Stopping skills are deliberately absent: reducing activity is never the more
 * dangerous operation, so `session.abort` and `process.stop` are allowed to any
 * member (ADR 0008 decision 5).
 */
export const EXECUTION_SKILLS: readonly Skill[] = (
  Object.keys(SKILL_CLASSIFICATION) as Skill[]
).filter((skill) => SKILL_CLASSIFICATION[skill]!.exposure === "gated");

/**
 * Whether a skill starts or steers work, and therefore meets the spawn gate
 * (ADR 0008). Reads the classification table live, so the gate and the
 * advertisement cannot disagree about a skill whose exposure changed.
 */
export function isClassifiedExecutionSkill(skill: string): boolean {
  const entry = (SKILL_CLASSIFICATION as Record<string, SkillClassification>)[
    skill
  ];
  return entry !== undefined && entry.exposure === "gated";
}

export interface SkillAvailability {
  jobsAvailable: boolean;
  runsAvailable: boolean;
  sessionsAvailable: boolean;
  intercomAvailable: boolean;
  workspaceAvailable?: boolean;
}

/**
 * The shared dispatch refusal: a served skill whose requirement is not met
 * on this machine answers -32004, naming what is missing. Reads the
 * classification table live, so flipping a skill's requirement changes the
 * advertisement and the answer together.
 */
export function assertSkillRequirement(
  skill: Skill,
  availability: SkillAvailability,
): void {
  const requires = SKILL_CLASSIFICATION[skill].requires;
  if (requires === "workspace" && !availability.workspaceAvailable) {
    throw new PiMeshError(-32004, `${skill} requires an explicit workspace`);
  }
  if (requires === "jobs" && !availability.jobsAvailable) {
    throw new PiMeshError(-32004, `${skill} requires a job manager`);
  }
  if (requires === "run-layout" && !availability.runsAvailable) {
    throw new PiMeshError(-32004, `${skill} requires a recognised run layout`);
  }
  if (requires === "sessions" && !availability.sessionsAvailable) {
    throw new PiMeshError(
      -32004,
      `${skill} requires a recognised session layout`,
    );
  }
  // ADR 0023 decision 2: the socket must exist AND the health probe must
  // have answered `pi-intercom` v1. Otherwise the skill refuses with this
  // stated reason - never an empty list that looks like "no sessions".
  if (requires === "intercom" && !availability.intercomAvailable) {
    throw new PiMeshError(
      -32004,
      `${skill} requires the local intercom broker (absent socket, or the health probe did not answer)`,
    );
  }
}

/**
 * Every skill the protocol defines: the union of the two lists above.
 *
 * This, not `SERVED_SKILLS`, is the type guard for a *remote* peer's advertised
 * `caps`. A peer that has enabled execution advertises `process.spawn`,
 * `session.steer` and `mesh.handoff`, and `mesh.peers` is a report of what each
 * peer says it can serve - routing is the caller's job (ADR 0010), so the caller
 * needs the honest set. Filtering a remote advertisement through the local
 * ungated list deleted exactly the capabilities a caller routes on, while a
 * gate-closed peer still omits them because it never advertised them (issue #3).
 * Unknown future strings stay rejected until the protocol understands them.
 */
const KNOWN_SKILLS: readonly string[] = Object.keys(SKILL_CLASSIFICATION);

function objectInput(value: unknown): SkillInput {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new PiMeshError(-32602, "Skill input must be an object");
  }
  return value as SkillInput;
}

function requiredString(input: SkillInput, key: string): string {
  const value = input[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new PiMeshError(-32602, `Skill input requires string ${key}`);
  }
  return value;
}

function peerSummaries(registry: PeerRegistry): PeerSummary[] {
  registry.prune();
  return registry.peers.map((peer) => {
    const skills = joinTxtValue(peer.txt, TXT_KEY_CAPABILITIES)
      .split(",")
      .filter((skill): skill is Skill => KNOWN_SKILLS.includes(skill));
    return {
      id: peer.id,
      name: peer.name,
      host: peer.host,
      port: peer.port,
      serviceType: peer.serviceType,
      expiresAt: peer.lastSeen + registry.ttlMs,
      skills,
    };
  });
}

export class SkillRegistry {
  constructor(readonly workspaceAvailable = false) {}

  private readonly handlers = new Map<Skill, SkillHandler>();
  private readonly closers: (() => Promise<void> | void)[] = [];
  /**
   * The runs-plane reader the inventory watch reuses (M8-7): the same
   * epoch the `run.list` / `run.findings` handlers read, so the watch
   * carries no second evaluator and no second suppression map. Undefined
   * on a bare registry, which serves a watch with no runs - absent, never
   * fabricated.
   */
  runsPlane: RunsPlane | undefined;

  register(skill: Skill, handler: SkillHandler): this {
    // The other direction of drift from registerExecution. `EXECUTION_SKILLS`
    // stops the gate guarding a skill that is not served; this stops a skill
    // that executes from being served without the gate. Making both omissions
    // a startup error is what turns the invariant into code instead of memory.
    if ((EXECUTION_SKILLS as readonly string[]).includes(skill)) {
      throw new Error(
        `Skill ${skill} starts or steers work; register it with registerExecution so it meets the spawn gate`,
      );
    }
    return this.registerUngated(skill, handler);
  }

  /**
   * Register a skill that starts or steers work (ADR 0008).
   *
   * Use this rather than `register` for any handler that can spawn or steer;
   * `register` refuses those skills outright, so the gate cannot be skipped by
   * picking the wrong method.
   */
  registerExecution(skill: Skill, handler: SkillHandler): this {
    if (!(EXECUTION_SKILLS as readonly string[]).includes(skill)) {
      throw new Error(
        `Skill ${skill} does not start or steer work, so it is not in EXECUTION_SKILLS and must use register`,
      );
    }
    return this.registerUngated(skill, handler);
  }

  private registerUngated(skill: Skill, handler: SkillHandler): this {
    this.handlers.set(skill, handler);
    return this;
  }

  /**
   * Register a resource this registry owns and must release on shutdown.
   *
   * The catalog helper is the reason: its `pi --mode rpc` child can be
   * in-flight when the agent stops, and nothing outside this registry holds a
   * reference to it.
   */
  onClose(closer: () => Promise<void> | void): this {
    this.closers.push(closer);
    return this;
  }

  /** Release owned resources. Safe to call more than once. */
  async close(): Promise<void> {
    await Promise.allSettled(this.closers.map((closer) => closer()));
  }

  has(skill: string): skill is Skill {
    return this.handlers.has(skill as Skill);
  }

  list(): Skill[] {
    return [...this.handlers.keys()];
  }

  async invoke(skill: string, input: unknown): Promise<unknown> {
    const handler = this.handlers.get(skill as Skill);
    if (handler === undefined) {
      throw new PiMeshError(-32004, `Skill is not supported: ${skill}`);
    }
    return handler(objectInput(input));
  }
}

/**
 * The actual authenticated origin for a newly created job (ADR 0024). A
 * verified call carries both server-injected markers. A direct local call may
 * carry only `_peerId` (existing fixtures/in-process callers); that is always
 * recorded as a `peer`, never promoted to a paired `control` origin. A partial
 * or malformed kind marker is refused (-32602) rather than guessed.
 */
function jobOriginFromInput(input: SkillInput): {
  peerId: string;
  originKind: PresencePrincipalKind;
} {
  const hasKind = "_principalKind" in input;
  const hasId = "_peerId" in input;
  if (!hasKind && !hasId) {
    return { peerId: "unknown-peer", originKind: "peer" };
  }
  if (!hasKind && hasId) {
    const id = input._peerId;
    if (typeof id === "string" && id.length > 0) {
      return { peerId: id, originKind: "peer" };
    }
    throw new PiMeshError(
      -32602,
      "Malformed principal marker: supplying one requires a valid kind and peer id",
    );
  }
  const principal = principalFromInput(input);
  if (principal === undefined) {
    throw new PiMeshError(
      -32602,
      "Malformed principal marker: supplying one requires a valid kind and peer id",
    );
  }
  return { peerId: principal.id, originKind: principal.kind };
}

function principalFromInput(input: SkillInput): PresencePrincipal | undefined {
  const hasKind = "_principalKind" in input;
  const hasId = "_peerId" in input;
  // A direct non-mesh registry call carries no principal markers at all and
  // keeps the local, unfiltered behaviour. A call carrying ONE marker or a
  // malformed value is refused (-32602) rather than read as local: otherwise
  // an absent/mangled marker would silently skip visibility filtering.
  if (!hasKind && !hasId) return undefined;
  const kind = input._principalKind;
  const id = input._peerId;
  if (
    (kind === "peer" || kind === "control") &&
    typeof id === "string" &&
    id.length > 0
  ) {
    return { kind, id };
  }
  throw new PiMeshError(
    -32602,
    "Malformed principal marker: supplying one requires a valid kind and peer id",
  );
}

function requireControlPrincipal(
  input: SkillInput,
  skill: string,
): PresencePrincipal {
  const principal = principalFromInput(input);
  if (principal?.kind !== "control") {
    throw new PiMeshError(
      ErrorCode.Unauthorized,
      `${skill} is restricted to an authenticated paired control principal`,
    );
  }
  return principal;
}

export function createSkillRegistry(
  options: SkillRegistryOptions = {},
): SkillRegistry {
  const sessions = new SessionStore(options);
  const registry = options.registry ?? new PeerRegistry();
  const workspace = pinWorkspace(options);
  const skills = new SkillRegistry(workspace.explicit);
  // Volatile session-presence leases (ADR 0024, M1.3 slice 2). Shared by the
  // local-only `session.presence` skill and by M1.3 slice 3 visibility
  // filtering (intercom/job views); the server passes the same instance so
  // registration and filtering can never disagree.
  const presence = options.presence ?? new SessionPresence();
  const roam = new RoamAdmissions(
    presence,
    options.assertRoamSender ??
      (() => {
        throw new PiMeshError(
          ErrorCode.Unauthorized,
          "Roam admission requires AgentServer",
        );
      }),
  );
  skills.onClose(() => roam.close());
  const catalog = new ModelCatalog({
    ...(options.piBinary === undefined ? {} : { piBinary: options.piBinary }),
    ...(options.modelCatalogTtlMs === undefined
      ? {}
      : { ttlMs: options.modelCatalogTtlMs }),
    ...(options.modelCatalogTimeoutMs === undefined
      ? {}
      : { timeoutMs: options.modelCatalogTimeoutMs }),
  });
  // A killed agent must not leave the helper's child behind: shutdown closes it.
  skills.onClose(() => catalog.close());

  // The two availability facts the classification table decides on. The run
  // layout is evaluated once, here at startup: discovery and advertisement
  // then agree by construction, and a machine that gains pi-subagents later
  // needs a restart (docs/PROTOCOL.md).
  const runsTmp = options.runsTmp ?? defaultRunsTmp();
  const availability: SkillAvailability = {
    jobsAvailable: options.jobs !== undefined,
    workspaceAvailable: workspace.explicit,
    runsAvailable: hasRecognisedRunLayout(runsTmp),
    sessionsAvailable: hasRecognisedSessionLayout(
      options.sessionsRoot ?? defaultSessionsRoot(),
    ),
    // The broker probe answer the CLI passed in (ADR 0023 decision 2):
    // card, caps and dispatch agree on this one flag, and a machine whose
    // broker appears later needs a restart - the same rule as runs/sessions.
    intercomAvailable: hasIntercom(options.intercom),
  };
  const intercomOptions: IntercomOptions | undefined =
    options.intercom === undefined ? undefined : { ...options.intercom };
  const plane = createRunsPlane({
    tmp: runsTmp,
    layoutRecognised: availability.runsAvailable,
    ...(options.runsMaxAgeMs === undefined
      ? {}
      : { maxAgeMs: options.runsMaxAgeMs }),
    ...(options.sessionsRoot === undefined
      ? {}
      : { sessionRoot: options.sessionsRoot }),
    rulesPath: options.rulesPath ?? defaultRulesPath(),
    ...(options.runsNow === undefined ? {} : { now: options.runsNow }),
    ...(options.runsLiveness === undefined
      ? {}
      : { livenessDeps: options.runsLiveness }),
  });
  // The watch reads through this same epoch (see SkillRegistry.runsPlane):
  // one evaluator, one suppression map, no second runs reader.
  skills.runsPlane = plane;

  // Registered UNCONDITIONALLY, exactly like session.steer - and that is
  // load-bearing, not a style choice. The gate can only report "execution is
  // disabled on this machine" (-32102) for a skill it can SEE; registering
  // process.spawn only when a job manager exists (which is only when the gate
  // is already open) meant a gate-closed machine answered -32004 "not supported
  // at all" instead. That contradicts the M2 exit criterion ("a machine with no
  // opt-in refuses execution with -32102") and left the two gated skills
  // disagreeing on the one thing a peer routes on. Measured on devpi:
  // session.steer -32102, process.spawn -32004, same machine, same moment.
  // -32004 remains correct for a skill that is genuinely not implemented.
  skills.registerExecution("process.spawn", async (input) => {
    const jobs = options.jobs;
    const project = input.project;
    if (typeof project !== "string" || project.trim().length === 0) {
      throw new PiMeshError(
        -32602,
        "process.spawn requires a non-blank project",
      );
    }
    if (input.cwd !== undefined && typeof input.cwd !== "string") {
      throw new PiMeshError(-32602, "process.spawn cwd must be a string");
    }
    const prompt = input.prompt;
    if (prompt === undefined && input.interactive === true) {
      // ADR 0027: no invented first turn. Like workspace selection this
      // requires a confidential channel (checked at dispatch) and an explicit root.
      requireControlPrincipal(input, "process.spawn");
      if (!workspace.explicit) {
        throw new PiMeshError(
          -32004,
          "promptless process.spawn requires an explicit workspace",
        );
      }
    } else if (typeof prompt !== "string" || prompt.trim().length === 0) {
      throw new PiMeshError(
        -32602,
        "process.spawn requires a non-blank prompt",
      );
    }
    // The table refusal first, the narrowing throw second: while the table
    // requires a manager the assert throws and the branch below is dead;
    // it stays so a flipped requirement cannot turn this into a crash.
    assertSkillRequirement("process.spawn", availability);
    if (jobs === undefined) {
      throw new PiMeshError(-32004, "process.spawn requires a job manager");
    }
    let cwd: string;
    try {
      cwd = workspace.cwd(input.cwd);
    } catch (error) {
      throw new PiMeshError(
        ErrorCode.SpawnDenied,
        `process.spawn refused: cwd is outside the workspace accident guard (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    // ADR 0017: a model choice is the one bounded exception to "no argv". The
    // caller names an exact (provider, model_id); the agent compares it for
    // equality against its own Pi catalog BEFORE any process starts, never
    // passing a free string or a fuzzy pattern to Pi's CLI.
    let model: { provider: string; modelId: string } | undefined;
    if (input.model !== undefined) {
      const requested = input.model;
      if (
        typeof requested !== "object" ||
        requested === null ||
        Array.isArray(requested) ||
        typeof (requested as { provider?: unknown }).provider !== "string" ||
        (requested as { provider: string }).provider.trim().length === 0 ||
        typeof (requested as { model_id?: unknown }).model_id !== "string" ||
        (requested as { model_id: string }).model_id.trim().length === 0
      ) {
        throw new PiMeshError(
          -32602,
          "process.spawn model must be { provider, model_id } with non-blank strings",
        );
      }
      const provider = (requested as { provider: string }).provider;
      const modelId = (requested as { model_id: string }).model_id;
      let models: unknown[];
      try {
        models = await catalog.get();
      } catch (error) {
        throw new PiMeshError(
          ErrorCode.CatalogUnavailable,
          `process.spawn refused: the model catalog is unavailable (${error instanceof Error ? error.message : String(error)})`,
          { cause: error },
        );
      }
      if (!hasExactModel(models, provider, modelId)) {
        throw new PiMeshError(
          -32602,
          `process.spawn refused: ${provider}/${modelId} is not in this agent's Pi model catalog`,
        );
      }
      model = { provider, modelId };
    }
    const deadlineMs = input._acceptanceDeadlineMs;
    const deadlineAt =
      typeof deadlineMs === "number" ? Date.now() + deadlineMs : undefined;
    let interactive = false;
    if (input.interactive !== undefined) {
      if (typeof input.interactive !== "boolean") {
        throw new PiMeshError(
          -32602,
          "process.spawn interactive must be a boolean",
        );
      }
      interactive = input.interactive;
    }
    const origin = jobOriginFromInput(input);
    if (interactive && origin.originKind !== "control") {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "process.spawn interactive mode is restricted to an authenticated paired control origin",
      );
    }
    let record;
    try {
      const remaining =
        deadlineAt === undefined
          ? undefined
          : Math.max(0, deadlineAt - Date.now());
      record = await jobs.startReady(
        {
          peerId: origin.peerId,
          originKind: origin.originKind,
          project,
          cwd,
          name: project,
          ...(model === undefined ? {} : { model }),
          ...(interactive ? { interactive: true } : {}),
        },
        remaining,
      );
    } catch (error) {
      if (error instanceof JobStartTimeoutError) throw error;
      if (error instanceof PiMeshError) throw error;
      throw new PiMeshError(
        ErrorCode.SpawnFailed,
        `process.spawn failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (record.sessionId === undefined) {
      throw new PiMeshError(
        ErrorCode.SpawnFailed,
        "process.spawn failed: Pi did not report a session id",
      );
    }
    const result = {
      job_id: record.id,
      pid: record.pid,
      session_id: record.sessionId,
    };
    if (prompt === undefined) return result;
    try {
      // Pi answers when the prompt is accepted, not when its turn finishes;
      // events continue streaming asynchronously so the peer can steer it.
      const response = await sendBeforeDeadline(
        jobs,
        record.id,
        { type: "prompt", message: prompt },
        deadlineAt,
      );
      if (response.success === false) {
        throw new Error(
          typeof response.error === "string"
            ? response.error
            : "Pi refused the prompt",
        );
      }
    } catch (error) {
      await jobs.stop(record.id).catch(() => undefined);
      if (error instanceof JobStartTimeoutError) throw error;
      throw new PiMeshError(
        ErrorCode.SpawnFailed,
        `process.spawn failed: prompt was not accepted (${error instanceof Error ? error.message : String(error)})`,
        { cause: error },
      );
    }
    return result;
  });

  const resumingSessions = new Set<string>();
  skills.registerExecution("session.resume", async (input) => {
    const sessionId = requiredString(input, "session_id");
    if (!isPlainUuid(sessionId)) {
      throw new PiMeshError(-32602, "session.resume session_id must be a UUID");
    }
    const jobs = options.jobs;
    assertSkillRequirement("session.resume", availability);
    if (jobs === undefined) {
      throw new PiMeshError(-32004, "session.resume requires a job manager");
    }
    if (input.acknowledge_concurrent_writers !== true) {
      throw new PiMeshError(
        -32602,
        "session.resume requires acknowledge_concurrent_writers: true; a running external Pi TUI can corrupt the session file",
      );
    }
    const interactive = input.interactive;
    if (interactive !== undefined && typeof interactive !== "boolean") {
      throw new PiMeshError(
        -32602,
        "session.resume interactive must be a boolean",
      );
    }
    if (interactive) {
      requireControlPrincipal(input, "session.resume");
      if (!workspace.explicit) {
        throw new PiMeshError(
          -32004,
          "interactive session.resume requires an explicit workspace",
        );
      }
    }
    const matches = await sessions.findSessionPaths(sessionId);
    if (matches.length !== 1) {
      throw new PiMeshError(
        ErrorCode.UnknownSession,
        matches.length === 0
          ? `Unknown session id: ${sessionId}`
          : `Ambiguous session id: ${sessionId}`,
      );
    }
    const found = matches[0]!;
    if (
      interactive &&
      !found.parsed.entries.some((entry) => entry.type === "message")
    ) {
      throw new PiMeshError(
        ErrorCode.UnknownSession,
        "interactive session.resume requires a saved turn",
      );
    }
    let sessionFile: string;
    let cwd: string;
    try {
      const sessionsRoot = await realpath(
        options.sessionsRoot ?? defaultSessionsRoot(),
      );
      sessionFile = await realpath(found.path);
      const fileRelative = relative(sessionsRoot, sessionFile);
      if (
        fileRelative === "" ||
        fileRelative === ".." ||
        fileRelative.startsWith(`..${sep}`) ||
        isAbsolute(fileRelative) ||
        !(await stat(sessionFile)).isFile()
      ) {
        throw new Error("session file is outside the configured sessions root");
      }
      if (!isAbsolute(found.parsed.header?.cwd ?? "")) {
        throw new Error("session cwd is not an absolute path");
      }
      cwd = workspace.cwd(found.parsed.header!.cwd);
    } catch (error) {
      throw new PiMeshError(
        ErrorCode.SpawnDenied,
        `session.resume refused: session file or cwd failed validation (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    if (
      resumingSessions.has(sessionId) ||
      jobs
        .list()
        .some((job) => job.sessionId === sessionId && job.state !== "exited")
    ) {
      throw new PiMeshError(
        ErrorCode.JobNotRunning,
        `session.resume refused: a job already owns session ${sessionId}`,
      );
    }
    // Validated BEFORE the resuming guard is claimed: a malformed principal
    // marker throws here, and claiming the guard first would leave the
    // session permanently stuck as "already being resumed".
    const origin = jobOriginFromInput(input);
    resumingSessions.add(sessionId);
    try {
      const record = await jobs.startReady({
        peerId: origin.peerId,
        originKind: origin.originKind,
        project: cwd,
        cwd,
        name: "resume",
        sessionFile,
        ...(interactive ? { interactive: true } : {}),
      });
      if (record.sessionId !== sessionId) {
        await jobs.stop(record.id).catch(() => undefined);
        throw new PiMeshError(
          ErrorCode.SpawnFailed,
          `session.resume failed: Pi opened a different session (${record.sessionId ?? "no session id"})`,
        );
      }
      return { job_id: record.id, pid: record.pid, session_id: sessionId };
    } catch (error) {
      if (error instanceof PiMeshError) throw error;
      throw new PiMeshError(
        ErrorCode.SpawnFailed,
        `session.resume failed: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    } finally {
      resumingSessions.delete(sessionId);
    }
  });

  skills.registerExecution("mesh.handoff", async (input) => {
    const task = input.task;
    if (typeof task !== "string" || task.trim().length === 0) {
      throw new PiMeshError(-32602, "mesh.handoff requires a non-blank task");
    }
    const project = input.project;
    if (typeof project !== "string" || project.trim().length === 0) {
      throw new PiMeshError(
        -32602,
        "mesh.handoff requires a non-blank project",
      );
    }
    const context = input.context;
    if (
      typeof context !== "object" ||
      context === null ||
      Array.isArray(context)
    ) {
      throw new PiMeshError(-32602, "mesh.handoff context must be an object");
    }
    const preferredAgent = input.preferred_agent;
    if (preferredAgent !== null && typeof preferredAgent !== "string") {
      throw new PiMeshError(
        -32602,
        "mesh.handoff preferred_agent must be a peer id or null",
      );
    }
    const deadlineMs = input.deadline_ms;
    if (
      typeof deadlineMs !== "number" ||
      !Number.isInteger(deadlineMs) ||
      deadlineMs < 0
    ) {
      throw new PiMeshError(
        -32602,
        "mesh.handoff deadline_ms must be a non-negative integer",
      );
    }
    if (preferredAgent !== null && preferredAgent !== input._localPeerId) {
      return { accepted: false };
    }
    if (deadlineMs === 0) return { accepted: false };

    const prompt =
      Object.keys(context).length === 0
        ? task
        : `${task}\n\nContext:\n${JSON.stringify(context, null, 2)}`;
    const origin = jobOriginFromInput(input);
    try {
      const result = await skills.invoke("process.spawn", {
        project,
        cwd: project,
        prompt,
        _peerId: origin.peerId,
        _principalKind: origin.originKind,
        _acceptanceDeadlineMs: deadlineMs,
      });
      return { accepted: true, result };
    } catch (error) {
      if (error instanceof JobStartTimeoutError) return { accepted: false };
      throw error;
    }
  });

  skills.register("process.list", async (input) => {
    assertSkillRequirement("process.list", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(-32004, "process.list requires a job manager");
    }
    const principal = principalFromInput(input);
    const listed = options.jobs.list();
    const visible =
      principal === undefined
        ? listed
        : listed.filter((job) =>
            jobVisibleToPrincipal(principal, job, presence),
          );
    return {
      jobs: visible.map((job) => ({
        job_id: job.id,
        session_id: job.sessionId ?? null,
        pid: job.pid ?? null,
        project: job.project,
        cwd: job.cwd,
        state: job.state,
        started_at: new Date(job.startedAt).toISOString(),
        ...(job.exit === undefined
          ? {}
          : {
              exit: {
                code: job.exit.code,
                signal: job.exit.signal,
                at: job.exit.at,
              },
            }),
      })),
    };
  });
  skills.register("process.stop", async (input) => {
    const jobId = requiredString(input, "job_id");
    assertSkillRequirement("process.stop", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(-32004, "process.stop requires a job manager");
    }
    const record = await options.jobs.stop(jobId);
    return { job_id: record.id, state: record.state, pid: record.pid };
  });
  skills.register("session.abort", async (input) => {
    const jobId = requiredString(input, "job_id");
    assertSkillRequirement("session.abort", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(-32004, "session.abort requires a job manager");
    }
    return options.jobs.send(jobId, { type: "abort" });
  });
  skills.registerExecution("session.steer", async (input) => {
    const jobId = requiredString(input, "job_id");
    const message = requiredString(input, "message");
    const principal = principalFromInput(input);
    if (message.trim().length === 0) {
      throw new PiMeshError(-32602, "Skill input requires non-blank message");
    }
    if (Buffer.byteLength(message, "utf8") > 4096) {
      throw new PiMeshError(
        -32602,
        "session.steer message exceeds 4096 UTF-8 bytes",
      );
    }
    assertSkillRequirement("session.steer", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(-32004, "session.steer requires a job manager");
    }
    const knownJob = options.jobs.get(jobId);
    if (
      knownJob !== undefined &&
      knownJob.state !== "exited" &&
      !jobWorkControlAllowed(principal, knownJob, presence)
    ) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "session.steer refused: session has no active presence lease and the caller is not its verified paired origin",
      );
    }
    // A PROMPT marked streamingBehavior:"steer", not pi's `steer` command.
    //
    // pi's `steer` only pushes onto the in-flight turn's steering queue. On a
    // session that is alive but waiting - which is what a job looks like between
    // turns, and what the dashboard offers a Steer box for - nothing reads that
    // queue, so the command is acknowledged and the session never moves. That was
    // the behaviour until it was reproduced on hardware: the RPC answered
    // success:true and the transcript did not gain a single entry.
    //
    // `prompt` is the command that distinguishes the two states: it queues as a
    // steer when a turn is in flight, and starts a turn when the session is idle.
    // That is what someone clicking Steer on a running-but-waiting session means.
    // The gate is unchanged - session.steer is an execution skill (ADR 0008), so
    // only a control plane this machine allowed can reach it.
    return options.jobs.send(jobId, {
      type: "prompt",
      message,
      streamingBehavior: "steer",
    });
  });

  skills.register("session.models", async (input) => {
    if (input.job_id === undefined) {
      try {
        return { models: await catalog.get() };
      } catch (error) {
        throw new PiMeshError(
          ErrorCode.CatalogUnavailable,
          `Model catalog unavailable: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    }
    const jobId = requiredString(input, "job_id");
    assertSkillRequirement("session.models", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(-32004, "session.models requires a job manager");
    }
    const job = options.jobs.get(jobId);
    if (job === undefined) {
      throw new PiMeshError(ErrorCode.UnknownJob, `Unknown job: ${jobId}`);
    }
    if (job.state !== "running") {
      throw new PiMeshError(
        ErrorCode.JobNotRunning,
        `Job is not running: ${jobId}`,
      );
    }
    try {
      const response = await options.jobs.send(jobId, {
        type: "get_available_models",
      });
      const models = (response.data as { models?: unknown } | undefined)
        ?.models;
      if (!Array.isArray(models))
        throw new Error("Pi returned an invalid model catalog");
      return { models };
    } catch (error) {
      if (error instanceof PiMeshError) throw error;
      throw new PiMeshError(
        ErrorCode.CatalogUnavailable,
        `Model catalog unavailable: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  });
  skills.register("session.commands", async (input) => {
    const jobId = requiredString(input, "job_id");
    if (jobId.trim().length === 0) {
      throw new PiMeshError(
        -32602,
        "session.commands job_id must be non-blank",
      );
    }
    assertSkillRequirement("session.commands", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(-32004, "session.commands requires a job manager");
    }
    const job = options.jobs.get(jobId);
    if (job === undefined) {
      throw new PiMeshError(ErrorCode.UnknownJob, `Unknown job: ${jobId}`);
    }
    if (job.state !== "running") {
      throw new PiMeshError(
        ErrorCode.JobNotRunning,
        `Job is not running: ${jobId}`,
      );
    }
    const response = await options.jobs.send(jobId, { type: "get_commands" });
    const commands = (response.data as { commands?: unknown } | undefined)
      ?.commands;
    if (!Array.isArray(commands))
      throw new Error("Pi returned an invalid command list");
    // Name, description and the source kind only. Pi also returns absolute
    // resource paths under `sourceInfo`, and a peer has no business learning this
    // host's filesystem layout (ADR 0017: the list reveals resource names).
    return {
      commands: commands.map((command) => {
        const record = (command ?? {}) as Record<string, unknown>;
        return {
          name: record.name,
          ...(record.description === undefined
            ? {}
            : { description: record.description }),
          ...(record.source === undefined ? {} : { source: record.source }),
        };
      }),
    };
  });
  skills.register("session.status", async (input) => {
    const jobId = requiredString(input, "job_id");
    if (jobId.trim().length === 0) {
      throw new PiMeshError(-32602, "session.status job_id must be non-blank");
    }
    assertSkillRequirement("session.status", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(-32004, "session.status requires a job manager");
    }
    const job = options.jobs.get(jobId);
    if (job === undefined) {
      throw new PiMeshError(ErrorCode.UnknownJob, `Unknown job: ${jobId}`);
    }
    if (job.state !== "running") {
      throw new PiMeshError(
        ErrorCode.JobNotRunning,
        `Job is not running: ${jobId}`,
      );
    }
    // Two read-only RPC calls; nothing here mutates. Pi is the authority for the
    // numbers, and the fields are passed through only when it reported them.
    const stateResponse = await options.jobs.send(jobId, { type: "get_state" });
    const statsResponse = await options.jobs.send(jobId, {
      type: "get_session_stats",
    });
    const stateData = (stateResponse.data ?? {}) as Record<string, unknown>;
    const statsData = (statsResponse.data ?? {}) as Record<string, unknown>;
    return {
      ...(stateData.model === undefined ? {} : { model: stateData.model }),
      ...(stateData.thinkingLevel === undefined
        ? {}
        : { thinkingLevel: stateData.thinkingLevel }),
      ...(statsData.tokens === undefined ? {} : { tokens: statsData.tokens }),
      ...(statsData.cost === undefined ? {} : { cost: statsData.cost }),
      ...(statsData.contextUsage === undefined
        ? {}
        : { contextUsage: statsData.contextUsage }),
    };
  });
  skills.registerExecution("session.set_model", async (input) => {
    const jobId = requiredString(input, "job_id");
    const provider = requiredString(input, "provider");
    const modelId = requiredString(input, "model_id");
    if (
      jobId.trim().length === 0 ||
      provider.trim().length === 0 ||
      modelId.trim().length === 0
    ) {
      throw new PiMeshError(
        -32602,
        "session.set_model fields must be non-blank",
      );
    }
    assertSkillRequirement("session.set_model", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(-32004, "session.set_model requires a job manager");
    }
    const job = options.jobs.get(jobId);
    if (job === undefined) {
      throw new PiMeshError(ErrorCode.UnknownJob, `Unknown job: ${jobId}`);
    }
    if (job.state !== "running") {
      throw new PiMeshError(
        ErrorCode.JobNotRunning,
        `Job is not running: ${jobId}`,
      );
    }
    const principal = principalFromInput(input);
    if (!jobWorkControlAllowed(principal, job, presence)) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "session.set_model refused: session has no active presence lease and the caller is not its verified paired origin",
      );
    }
    let models: unknown[];
    try {
      const response = await options.jobs.send(jobId, {
        type: "get_available_models",
      });
      const result = (response.data as { models?: unknown } | undefined)
        ?.models;
      if (!Array.isArray(result))
        throw new Error("Pi returned an invalid model catalog");
      models = result;
    } catch (error) {
      if (error instanceof PiMeshError) throw error;
      throw new PiMeshError(
        ErrorCode.CatalogUnavailable,
        `Model catalog unavailable: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!hasExactModel(models, provider, modelId)) {
      throw new PiMeshError(-32602, "Model is not in the Pi catalog");
    }
    // Re-check immediately before the mutation: awaiting the catalog is an
    // unbounded window in which the session can be opted out or its lease can
    // expire, and the first check must not authorise a later write.
    if (!jobWorkControlAllowed(principal, job, presence)) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "session.set_model refused: the presence lease ended while the model catalog was being read and the caller is not its verified paired origin",
      );
    }
    const response = await options.jobs.send(jobId, {
      type: "set_model",
      provider,
      modelId,
    });
    return response.data;
  });

  skills.register("mesh.peers", async () => ({
    peers: peerSummaries(registry),
  }));
  skills.register("session.list", async () => ({
    sessions: await sessions.list(),
  }));
  skills.register("session.read", async (input) => {
    try {
      return {
        entries: await sessions.read({
          id: requiredString(input, "id"),
          ...(typeof input.since === "string" ? { since: input.since } : {}),
        }),
      };
    } catch (error) {
      throw new PiMeshError(
        ErrorCode.UnknownSession,
        error instanceof Error ? error.message : "Unknown session",
      );
    }
  });
  // The transport owns this handler because it must keep the iterator alive
  // after the JSON-RPC request has returned.
  skills.register("session.stream", async () => {
    throw new PiMeshError(-32004, "session.stream requires message/stream");
  });
  // The watch is the second streamable skill (ADR 0022): inventory facts
  // only, dispatched separately from session.stream - it takes no session id
  // and must not reuse the session-stream iterator. A unary call is refused
  // here; the stream is served by the transport.
  skills.register("mesh.watch", async () => {
    assertSkillRequirement("mesh.watch", availability);
    throw new PiMeshError(-32004, "mesh.watch requires message/stream");
  });

  // Runs-plane reads (ADR 0021 decisions 1 and 4): ungated peer skills that
  // need a recognised run layout instead of a job manager. Registered
  // unconditionally, exactly like process.spawn: a machine with no layout
  // must answer -32004 "requires a recognised run layout", never the
  // registry's own "not supported at all". Neither starts a process nor
  // sends a signal; liveness is probed with kill(pid, 0) only. `mesh.watch`
  // (ADR 0022) is the same shape for sessions: an ungated peer read that
  // needs a recognised session layout instead of a job manager.
  skills.register("run.list", async () => {
    assertSkillRequirement("run.list", availability);
    return plane.listRuns();
  });
  skills.register("run.findings", async () => {
    assertSkillRequirement("run.findings", availability);
    return plane.evaluateFindings();
  });

  // M8-8 run control behind the folded grant (ADR 0021 decision 2). Both
  // verbs are gated execution needing a recognised run layout - registered
  // through registerExecution so they join
  // AgentServer.call -> gateExecution -> assertExecutionAllowed ->
  // skills.invoke. There is deliberately NO handler-local grant check here:
  // a second gate would be a second truth about who may execute. There is
  // deliberately NO JobManager use and NO pid signal here: pid existence
  // proves no identity, so external-run control never routes through
  // JobManager.stop.
  const runControlTmp = runsTmp;
  const runControlNow = options.runsNow ?? Date.now;
  const runControlVersion = options.runsInstalledVersion;
  const runControlRandomId = options.runsRandomId;
  const runControlIsInboxClosed = options.runsIsInboxClosed;
  const runControlBeforeWrite = options.runsBeforeWrite;
  const rejectRunControlExtra = (
    input: SkillInput,
    allowed: readonly string[],
    skill: string,
  ): void => {
    for (const key of Object.keys(input)) {
      if (key.startsWith("_")) continue;
      if (!(allowed as readonly string[]).includes(key)) {
        throw new PiMeshError(
          -32602,
          `${skill} rejects unexpected field: ${key}`,
        );
      }
    }
  };
  const requiredRunId = (input: SkillInput, skill: string): string => {
    const value = input["run_id"];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new PiMeshError(
        -32602,
        `${skill} requires a non-blank string run_id`,
      );
    }
    return value.trim();
  };
  const requiredSteerMessage = (input: SkillInput, skill: string): string => {
    const value = input["message"];
    if (typeof value !== "string" || value.trim().length === 0) {
      throw new PiMeshError(
        -32602,
        `${skill} requires a non-blank string message`,
      );
    }
    const trimmed = value.trim();
    if (Buffer.byteLength(trimmed, "utf8") > MAX_STEER_MESSAGE_BYTES) {
      throw new PiMeshError(
        -32602,
        `${skill} message exceeds ${MAX_STEER_MESSAGE_BYTES} UTF-8 bytes`,
      );
    }
    return trimmed;
  };
  const resolveRunDirUnique = (runId: string): string => {
    let matches: string[];
    try {
      matches = findRunDirsById(runControlTmp, runId);
    } catch (error) {
      throw new PiMeshError(
        -32603,
        `run control refused: cannot search runs under ${runControlTmp} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    if (matches.length === 0) {
      throw new PiMeshError(-32108, `Unknown run: ${runId}`);
    }
    if (matches.length > 1) {
      throw new PiMeshError(
        -32602,
        `Ambiguous run id: two runs claim it: ${runId}`,
      );
    }
    return matches[0]!;
  };
  const readObservedState = (runDir: string, runId: string): string => {
    const read = readRunState(runDir);
    if (read.ok) return read.state;
    if (read.kind === "io") {
      throw new PiMeshError(
        -32603,
        `run control refused: cannot read status for ${runId} (${read.message})`,
      );
    }
    throw new PiMeshError(
      -32109,
      `RUN_CONTROL_UNAVAILABLE: unrecognised run shape for ${runId}`,
    );
  };
  const requestIdFromPath = (requestPath: string, runId: string): string => {
    const base = basename(requestPath);
    if (!base.endsWith(".json") || base.length <= 5) {
      throw new PiMeshError(
        -32603,
        `run control refused: writer returned an unusable path for ${runId}`,
      );
    }
    const id = base.slice(0, -5);
    if (id.length === 0 || id.includes("/") || id.includes("\\")) {
      throw new PiMeshError(
        -32603,
        `run control refused: writer returned an unusable path for ${runId}`,
      );
    }
    return id;
  };
  const isTerminalState = (state: string): boolean =>
    (TERMINAL_RUN_STATES as readonly string[]).includes(state);
  skills.registerExecution("run.stop", async (input) => {
    assertSkillRequirement("run.stop", availability);
    rejectRunControlExtra(input, ["run_id"], "run.stop");
    const runId = requiredRunId(input, "run.stop");
    const runDir = resolveRunDirUnique(runId);
    const observed = readObservedState(runDir, runId);
    if (isTerminalState(observed)) {
      return {
        run_id: runId,
        request_id: null,
        requested: false,
        observed_state: observed,
      };
    }
    runControlBeforeWrite?.(runDir);
    let result: ReturnType<typeof stopRun>;
    try {
      result = stopRun(runDir, {
        ...(runControlVersion === undefined
          ? {}
          : { installedVersion: runControlVersion }),
        now: runControlNow,
      });
    } catch (error) {
      throw new PiMeshError(
        -32603,
        `run control refused: stop write failed for ${runId} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    if (result.ok) {
      return {
        run_id: runId,
        request_id: requestIdFromPath(result.requestPath, runId),
        requested: true,
        observed_state: observed,
      };
    }
    if (
      result.code === "stop-inbox-closed" ||
      result.code === "unsupported-version" ||
      result.code === "unrecognised-layout"
    ) {
      throw new PiMeshError(
        -32109,
        `RUN_CONTROL_UNAVAILABLE: stop refused for ${runId} (${result.code}: ${result.message})`,
      );
    }
    throw new PiMeshError(
      -32603,
      `run control refused: stop write failed for ${runId} (${result.code}: ${result.message})`,
    );
  });
  skills.registerExecution("run.steer", async (input) => {
    assertSkillRequirement("run.steer", availability);
    rejectRunControlExtra(input, ["run_id", "message"], "run.steer");
    const runId = requiredRunId(input, "run.steer");
    const message = requiredSteerMessage(input, "run.steer");
    const runDir = resolveRunDirUnique(runId);
    const observed = readObservedState(runDir, runId);
    if (isTerminalState(observed)) {
      throw new PiMeshError(
        -32109,
        `RUN_CONTROL_UNAVAILABLE: run ${runId} is ${observed}; steering a terminal run is refused`,
      );
    }
    runControlBeforeWrite?.(runDir);
    let result: ReturnType<typeof writeSteerRequest>;
    try {
      result = writeSteerRequest(
        runDir,
        { message },
        {
          ...(runControlVersion === undefined
            ? {}
            : { installedVersion: runControlVersion }),
          now: runControlNow,
          ...(runControlRandomId === undefined
            ? {}
            : { randomId: runControlRandomId }),
          ...(runControlIsInboxClosed === undefined
            ? {}
            : { isInboxClosed: runControlIsInboxClosed }),
        },
      );
    } catch (error) {
      throw new PiMeshError(
        -32603,
        `run control refused: steer write failed for ${runId} (${error instanceof Error ? error.message : String(error)})`,
      );
    }
    if (result.ok) {
      return {
        run_id: runId,
        request_id: requestIdFromPath(result.path, runId),
        requested: true,
        observed_state: observed,
      };
    }
    if (
      result.code === "steer-inbox-closed" ||
      result.code === "unsupported-version" ||
      result.code === "unrecognised-layout"
    ) {
      throw new PiMeshError(
        -32109,
        `RUN_CONTROL_UNAVAILABLE: steer refused for ${runId} (${result.code}: ${result.message})`,
      );
    }
    if (result.code === "malformed-steer-request") {
      throw new PiMeshError(
        -32602,
        `run.steer malformed request for ${runId}: ${result.message}`,
      );
    }
    throw new PiMeshError(
      -32603,
      `run control refused: steer write failed for ${runId} (${result.code}: ${result.message})`,
    );
  });

  // Intercom reads and sends (ADR 0023). Registered unconditionally, exactly
  // like process.spawn: a machine with no live broker must answer -32004
  // "requires the local intercom broker", never the registry's own "not
  // supported at all" - and the gate must SEE intercom.send to refuse it
  // with -32102 when closed. `intercom.send` is execution (it starts a model
  // turn), so it goes through registerExecution like every other execution
  // skill and meets the shared spawn gate; there is deliberately NO
  // handler-local authorisation check here, because a second gate would be
  // a second truth about who may execute. Listing is a read: the paired
  // credential, no execution grant.
  // Volatile session-presence leases (ADR 0024, M1.3 slice 2). Registered
  // locally but classified localOnly, so it is never advertised in the card
  // or mDNS caps. The transport boundary (actual loopback + authenticated
  // local swarm identity) is enforced in AgentServer and marked by
  // `_presenceLocal`; a direct registry call without that mark is refused
  // with -32100 rather than bypassing the boundary. No JobRecord, no
  // transcript write, no persistence.
  skills.register("session.presence", async (input) => {
    if (input._presenceLocal !== true) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "session.presence is restricted to the local swarm identity over loopback",
      );
    }
    const allowed = ["action", "session_id", "instance_id", "broker", "roam"];
    // Only these markers are injected by the server after the wire input has
    // been validated; any other underscore-prefixed field is a caller-supplied
    // extra and is refused like any other unexpected key.
    const trusted = [
      "_peerId",
      "_localPeerId",
      "_presenceLocal",
      "_principalKind",
    ];
    for (const key of Object.keys(input)) {
      if (trusted.includes(key)) continue;
      if (!allowed.includes(key)) {
        throw new PiMeshError(
          -32602,
          `session.presence rejects unexpected field: ${key}`,
        );
      }
    }
    const action = input.action;
    if (action !== "register" && action !== "renew" && action !== "withdraw") {
      throw new PiMeshError(
        -32602,
        "session.presence action must be register, renew or withdraw",
      );
    }
    const presenceId = (key: "session_id" | "instance_id"): string => {
      const value = requiredString(input, key);
      if (value.trim().length === 0 || value.includes("\u0000")) {
        throw new PiMeshError(
          -32602,
          `session.presence ${key} must be a non-blank string`,
        );
      }
      if (Buffer.byteLength(value, "utf8") > 256) {
        throw new PiMeshError(
          -32602,
          `session.presence ${key} exceeds 256 UTF-8 bytes`,
        );
      }
      return value;
    };
    const sessionId = presenceId("session_id");
    const instanceId = presenceId("instance_id");
    if (input.broker !== undefined && input.broker !== "secondary") {
      throw new PiMeshError(
        -32602,
        "session.presence broker must be secondary or omitted",
      );
    }
    if (
      input.broker === "secondary" &&
      intercomOptions?.secondarySocketPath === undefined
    ) {
      throw new PiMeshError(-32004, "secondary Intercom broker unavailable");
    }
    const broker = input.broker ?? "primary";
    if (sessionId.startsWith(ROAM_ENDPOINT_PREFIX)) {
      if (broker !== "secondary") {
        throw new PiMeshError(
          -32602,
          "Roam endpoint IDs require the secondary broker",
        );
      }
      const spec = input.roam as Record<string, unknown> | undefined;
      if (
        !isPlainUuid(sessionId.slice(ROAM_ENDPOINT_PREFIX.length)) ||
        !isPlainUuid(instanceId) ||
        instanceId === sessionId.slice(ROAM_ENDPOINT_PREFIX.length) ||
        !spec ||
        typeof spec !== "object" ||
        Array.isArray(spec) ||
        Object.keys(spec).length !== 2 ||
        typeof spec.session_id !== "string" ||
        !isPlainUuid(spec.session_id) ||
        instanceId === spec.session_id ||
        typeof spec.endpoint_epoch !== "string" ||
        !isPlainUuid(spec.endpoint_epoch) ||
        instanceId === spec.endpoint_epoch
      )
        throw new PiMeshError(-32602, "invalid Roam export binding");
      const binding: RoamExport = {
        sessionId: spec.session_id,
        endpointEpoch: spec.endpoint_epoch,
      };
      if (action === "withdraw") {
        const existing = presence.roamExport(sessionId, instanceId);
        if (
          existing?.sessionId === binding.sessionId &&
          existing.endpointEpoch === binding.endpointEpoch
        ) {
          roam.withdraw(existing);
          return presence.withdraw(sessionId, instanceId, broker);
        }
        return { active: false };
      }
      return presence[action](sessionId, instanceId, broker, binding);
    }
    if (input.roam !== undefined)
      throw new PiMeshError(
        -32602,
        "Roam export requires a secondary Roam endpoint",
      );
    return presence[action](sessionId, instanceId, broker);
  });

  const primary = intercomOptions?.available
    ? new IntercomClient(intercomOptions)
    : undefined;
  const secondary =
    intercomOptions?.secondarySocketPath === undefined
      ? undefined
      : new IntercomClient({
          ...intercomOptions,
          socketPath: intercomOptions.secondarySocketPath,
        });
  const secondaryEpoch = async (id: string, deadlineAt?: number) => {
    const matches = (await secondary?.listSessions(deadlineAt))?.filter(
      (session) => session.id === id,
    );
    return matches?.length === 1 ? matches[0]?.endpointEpoch : undefined;
  };
  const roamLocalArgs = (
    skill: "intercom.claim" | "intercom.ack",
    input: SkillInput,
  ) => {
    if (input._presenceLocal !== true)
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        `${skill} requires authenticated loopback`,
      );
    const noticeId = requiredString(input, "notice_id");
    const endpointId = requiredString(input, "endpoint_id");
    const instanceId = requiredString(input, "instance_id");
    if (
      !isPlainUuid(noticeId) ||
      !endpointId.startsWith(ROAM_ENDPOINT_PREFIX) ||
      !isPlainUuid(endpointId.slice(ROAM_ENDPOINT_PREFIX.length)) ||
      !isPlainUuid(instanceId)
    )
      throw new PiMeshError(-32602, `invalid ${skill} admission binding`);
    return [noticeId, endpointId, instanceId] as const;
  };
  skills.register("intercom.claim", async (input) => {
    const args = roamLocalArgs("intercom.claim", input);
    if (input.want_ack !== undefined && typeof input.want_ack !== "boolean")
      throw new PiMeshError(-32602, "intercom.claim want_ack must be boolean");
    return roam.claim(
      ...args,
      () => secondaryEpoch(args[1]),
      input.want_ack === true,
    );
  });
  skills.register("intercom.ack", async (input) => {
    const args = roamLocalArgs("intercom.ack", input);
    const token = requiredString(input, "ack_token");
    if (!isPlainUuid(token))
      throw new PiMeshError(-32602, "invalid intercom.ack token");
    return roam.ack(...args, token, (deadlineAt) =>
      secondaryEpoch(args[1], deadlineAt),
    );
  });
  const localBroker = () => {
    if (!primary)
      throw new PiMeshError(-32004, "primary Intercom broker unavailable");
    return primary;
  };
  // ADR 0031: never resolve an alias from a partial list. A failed broker
  // read rejects the operation, not just that broker's contribution.
  const brokers = { primary, secondary };
  const listEndpoints = async (deadlineAt?: number) => {
    const lists = await Promise.all(
      (["primary", "secondary"] as const).map(async (broker) => {
        const client = brokers[broker];
        if (!client) return [];
        const sessions = await client.listSessions(deadlineAt);
        return sessions.map((session) => ({ ...session, broker, client }));
      }),
    );
    return lists.flat();
  };
  const reports = new RunReports(presence);
  skills.onClose(() => reports.close());
  const liveEpoch = async () => {
    const rows = await listEndpoints();
    return (endpoint: string) => {
      const matches = rows.filter((s) => s.id === endpoint);
      return matches.length === 1 && matches[0]?.broker === "secondary"
        ? matches[0].endpointEpoch
        : undefined;
    };
  };
  skills.register("roam.report", async (input) => {
    if (input._presenceLocal !== true)
      throw new PiMeshError(ErrorCode.Unauthorized, "Local report required");
    const endpoint = requiredString(input, "endpoint_id"),
      instance = requiredString(input, "instance_id");
    const binding = presence.roamExport(endpoint, instance);
    if (!binding || binding.endpointEpoch !== (await liveEpoch())(endpoint))
      throw new PiMeshError(
        ErrorCode.UnknownSession,
        "Report export unavailable",
      );
    reports.publish(endpoint, binding, input.report, input.observedAt);
    return { published: true };
  });
  skills.register("roam.observe", async (input) => {
    if (input._observer !== true || principalFromInput(input)?.kind !== "peer")
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "Observer profile required",
      );
    const v2 = input.version === 2;
    return {
      ...(v2 ? { version: 2 } : {}),
      observations: reports.read(await liveEpoch(), v2 ? 2 : 1),
    };
  });
  const returns = new RoamReturns(presence);
  const roamId = (value: string) =>
    value.startsWith(ROAM_ENDPOINT_PREFIX) &&
    isPlainUuid(value.slice(ROAM_ENDPOINT_PREFIX.length));
  skills.register("intercom.return", async (input) => {
    if (input._presenceLocal !== true)
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "Return address requires authenticated loopback",
      );
    const source = requiredString(input, "endpoint_id"),
      instance = requiredString(input, "instance_id"),
      peer = requiredString(input, "peer_id"),
      destination = requiredString(input, "destination");
    if (
      !roamId(source) ||
      !isPlainUuid(instance) ||
      !isPlainUuid(peer) ||
      !roamId(destination)
    )
      throw new PiMeshError(-32602, "Invalid return address");
    const matches = (await listEndpoints()).filter((s) => s.id === source);
    const epoch =
      matches.length === 1 && matches[0]?.broker === "secondary"
        ? matches[0].endpointEpoch
        : undefined;
    return {
      return_ticket: returns.issue(source, instance, epoch, peer, destination),
    };
  });
  skills.register("intercom.list", async (input) => {
    assertSkillRequirement("intercom.list", availability);
    // M1.3 slice 3 (ADR 0023 amendment): an authenticated mesh caller sees
    // only broker sessions whose exact broker id matches an active Pi session
    // presence lease. Unregistered/legacy, expired and opted-out sessions
    // are hidden. The `id` namespaces are NOT assumed equal (pi-intercom
    // permits a claimed stable id that differs from the Pi session id); a
    // mismatch is hidden, never inferred from cwd/name/pid. A direct
    // non-mesh registry call (no principal marker) is local and unchanged.
    const principal = principalFromInput(input);
    const visible =
      principal === undefined
        ? await localBroker().listSessions()
        : (await listEndpoints()).flatMap((session) => {
            if (!presence.isActive(session.id, session.broker)) return [];
            if (!session.id.startsWith(ROAM_ENDPOINT_PREFIX)) return [session];
            if (session.broker !== "secondary") return [];
            const binding = presence.roamExport(session.id);
            return input._roamConfidential === true &&
              binding &&
              binding.endpointEpoch === session.endpointEpoch
              ? [{ ...session, roam_session_id: binding.sessionId }]
              : [];
          });
    let selected = visible;
    const targeted = "return_ticket" in input || "responding_endpoint" in input;
    if (targeted) {
      if (input._roamRemoteTls !== true || principal?.kind !== "peer")
        throw new PiMeshError(
          ErrorCode.Unauthorized,
          "Reply resolution requires a pinned peer",
        );
      const source = returns.resolve(
        requiredString(input, "return_ticket"),
        principal.id,
        requiredString(input, "responding_endpoint"),
      );
      selected = visible.filter(
        (s) => s.id === source && "roam_session_id" in s,
      );
      if (selected.length !== 1)
        throw new PiMeshError(
          ErrorCode.UnknownSession,
          "Return address unavailable",
        );
    }
    return {
      ...(targeted ? { return_verified: true } : {}),
      sessions: selected.map((session) => ({
        id: session.id,
        ...(session.name === undefined ? {} : { name: session.name }),
        ...("roam_session_id" in session
          ? { roam_session_id: session.roam_session_id }
          : {}),
        cwd: session.cwd,
        model: session.model,
        pid: session.pid,
        started_at: new Date(session.startedAt).toISOString(),
        last_activity: new Date(session.lastActivity).toISOString(),
      })),
    };
  });
  skills.registerExecution("intercom.send", async (input) => {
    // A distinct field, not a flag: older agents reject the missing `to`
    // instead of silently interpreting the exact ID as a legacy alias.
    const exact = "target_id" in input;
    if (exact && "to" in input) {
      throw new PiMeshError(
        -32602,
        "intercom.send takes to or target_id, not both",
      );
    }
    const to = requiredString(input, exact ? "target_id" : "to");
    const message = requiredString(input, "message");
    if (
      exact &&
      (Buffer.byteLength(to) > 256 || Buffer.byteLength(message) > 4096)
    ) {
      throw new PiMeshError(
        -32602,
        "intercom.send exact id or message exceeds its size limit",
      );
    }
    if (to.trim().length === 0 || message.trim().length === 0) {
      throw new PiMeshError(
        -32602,
        "intercom.send target and message must be non-blank",
      );
    }
    assertSkillRequirement("intercom.send", availability);
    const principal = principalFromInput(input);
    const offer =
      "return_ticket" in input
        ? requiredString(input, "return_ticket")
        : undefined;
    const reply =
      "in_reply_to" in input ? requiredString(input, "in_reply_to") : undefined;
    const responding =
      "responding_endpoint" in input
        ? requiredString(input, "responding_endpoint")
        : undefined;
    if (
      offer !== undefined ||
      reply !== undefined ||
      responding !== undefined
    ) {
      if (
        !exact ||
        !roamId(to) ||
        principal?.kind !== "peer" ||
        input._roamRemoteTls !== true
      )
        throw new PiMeshError(
          ErrorCode.Unauthorized,
          "Reply routing requires exact remote TLS Roam chat",
        );
      if (
        offer !== undefined
          ? !isPlainUuid(offer) ||
            reply !== undefined ||
            responding !== undefined
          : !reply || !isPlainUuid(reply) || !responding || !roamId(responding)
      )
        throw new PiMeshError(-32602, "Invalid reply routing");
    }
    if (principal === undefined) {
      if (exact)
        throw new PiMeshError(
          ErrorCode.Unauthorized,
          "intercom.send exact requires mesh authentication",
        );
      // Local non-mesh Intercom use is untouched.
      return localBroker().sendMessage(to, message);
    }
    // M1.3 slice 3 (ADR 0023 amendment): resolve the target uniquely against
    // the CURRENT live broker list (exact id or displayed name), require an
    // exact active presence lease for that broker id, pin the exact resolved
    // id, recheck the lease and the broker listing immediately before handoff,
    // and send only the pinned id. Therefore an alias can never retarget to a
    // different session between resolution and delivery, and a hidden or
    // expired target receives nothing (no queued hidden delivery). Unknown,
    // ambiguous and hidden targets get the same refusal so existence does not
    // leak.
    const refuseTarget = (): never => {
      throw new PiMeshError(
        ErrorCode.UnknownSession,
        "intercom.send refused: target is not a uniquely registered live session",
      );
    };
    // A withdrawn export address must not become an ordinary name alias.
    const roamAddress = to.startsWith(ROAM_ENDPOINT_PREFIX);
    if (!exact && roamAddress) return refuseTarget();
    const deadlineAt = roamAddress
      ? performance.now() + ROAM_SEND_MS
      : undefined;
    const resolveUnique = async () => {
      const matches = (await listEndpoints(deadlineAt)).filter(
        (session) => session.id === to || (!exact && session.name === to),
      );
      return matches.length === 1 ? matches[0] : undefined;
    };
    const initial = await resolveUnique();
    if (initial === undefined) return refuseTarget();
    const { client, broker } = initial;
    const pinnedId = initial.id;
    // The broker's exact target requires BOTH targetId and targetEpoch; a
    // listing without an epoch cannot be pinned, so it is refused like an
    // unknown target rather than sent by alias.
    const pinnedEpoch = initial.endpointEpoch;
    if (pinnedEpoch === undefined || pinnedEpoch.length === 0) {
      return refuseTarget();
    }
    if (!presence.isActive(pinnedId, broker)) return refuseTarget();
    const roamTarget = pinnedId.startsWith(ROAM_ENDPOINT_PREFIX);
    const binding = roamTarget ? presence.roamExport(pinnedId) : undefined;
    if (
      roamTarget &&
      (broker !== "secondary" ||
        !exact ||
        input._roamConfidential !== true ||
        binding?.endpointEpoch !== pinnedEpoch)
    )
      return refuseTarget();
    // Recheck against a fresh broker listing and the current lease immediately
    // before handing the pinned exact id+epoch to the broker. If the alias now
    // points elsewhere, the endpoint rebound, or the session disappeared,
    // refuse instead of retargeting.
    const recheck = await resolveUnique();
    if (
      recheck === undefined ||
      recheck.broker !== broker ||
      recheck.id !== pinnedId ||
      recheck.endpointEpoch !== pinnedEpoch
    ) {
      return refuseTarget();
    }
    if (!presence.isActive(pinnedId, broker)) return refuseTarget();
    // The lease is rechecked synchronously AFTER connect/registerSender and
    // immediately before the send frame is written (the connect can outlive
    // the lease). Past that write the broker owns delivery: the agent cannot
    // recall or cancel the message, and broker-side queued delivery can
    // outlive a later withdraw/expiry.
    return client.sendMessage(
      pinnedId,
      binding === undefined
        ? message
        : () => {
            if (reply && responding)
              returns.consume(
                reply,
                principal.id,
                responding,
                pinnedId,
                binding,
              );
            return roam.admit(
              pinnedId,
              binding,
              principal,
              message,
              deadlineAt,
              offer,
            );
          },
      {
        targetId: pinnedId,
        targetEpoch: pinnedEpoch,
        liveOnly: exact,
        ...(deadlineAt === undefined ? {} : { deadlineAt }),
        ...(binding === undefined
          ? {}
          : { waitForAcceptance: (notice: string) => roam.waitForAck(notice) }),
        beforeWrite: () => {
          if (!presence.isActive(pinnedId, broker)) return refuseTarget();
        },
      },
    );
  });

  // ADRs 0026–0028: gated at dispatch, with a confidential channel and a
  // paired principal. Only metadata injected by the server is implicit.
  const assertInputKeys = (
    input: SkillInput,
    allowed: readonly string[],
    skill: string,
  ): void => {
    const trusted = ["_peerId", "_principalKind", "_localPeerId"];
    for (const key of Object.keys(input)) {
      if (trusted.includes(key)) continue;
      if (!allowed.includes(key)) {
        throw new PiMeshError(
          -32602,
          `${skill} rejects unexpected field: ${key}`,
        );
      }
    }
  };
  // ADR 0028: neither collaboration leases nor decision delegates are owners.
  for (const skill of ["session.queue", "session.enqueue"] as const) {
    skills.registerExecution(skill, async (input) => {
      assertSkillRequirement(skill, availability);
      const jobs = options.jobs;
      if (jobs === undefined) {
        throw new PiMeshError(-32004, `${skill} requires a job manager`);
      }
      const principal = requireControlPrincipal(input, skill);
      assertInputKeys(
        input,
        skill === "session.queue" ? ["job_id"] : ["job_id", "mode", "message"],
        skill,
      );
      const jobId = requiredString(input, "job_id");
      if (!jobId.trim() || Buffer.byteLength(jobId) > 256) {
        throw new PiMeshError(
          -32602,
          `${skill} requires a non-blank job_id of at most 256 UTF-8 bytes`,
        );
      }
      let prompt;
      if (skill === "session.enqueue") {
        const mode = input.mode;
        if (mode !== "steer" && mode !== "followUp") {
          throw new PiMeshError(
            -32602,
            "session.enqueue mode must be steer or followUp",
          );
        }
        const message = requiredString(input, "message");
        if (!message.trim() || Buffer.byteLength(message) > 4096) {
          throw new PiMeshError(
            -32602,
            "session.enqueue requires a non-blank message of at most 4096 UTF-8 bytes",
          );
        }
        prompt = { type: "prompt", message, streamingBehavior: mode };
      }
      const snapshot = await jobs.queueSnapshot(jobId, principal);
      if (prompt === undefined) return snapshot;
      if (!snapshot.busy) {
        throw new PiMeshError(
          -32113,
          "session.enqueue refused: Pi is not busy",
        );
      }
      // A turn can settle during preflight. Only Pi can say what happened;
      // never retry an uncertain prompt or infer delivery from a queue event.
      if (jobs.get(jobId)?.state !== "running") {
        throw new PiMeshError(ErrorCode.JobNotRunning, "Job is not running");
      }
      const response = await jobs.send(jobId, prompt);
      const disposition = (
        response.data as { disposition?: unknown } | undefined
      )?.disposition;
      if (
        response.type !== "response" ||
        response.command !== "prompt" ||
        response.success !== true ||
        (disposition !== "queued" &&
          disposition !== "started" &&
          disposition !== "handled")
      ) {
        throw new PiMeshError(
          -32603,
          "Pi prompt outcome unknown; do not retry",
        );
      }
      return { disposition };
    });
  }
  const decisionNodeId = (input: SkillInput): string => {
    if (typeof input._localPeerId === "string" && input._localPeerId !== "") {
      return input._localPeerId;
    }
    return options.jobs?.decisions.currentNodeId() ?? "";
  };
  // ADR 0027: browsing is as privileged as creation. Neither needs a job
  // manager, and neither grants a later spawn without fresh validation.
  for (const skill of ["workspace.list", "workspace.create"] as const) {
    skills.registerExecution(skill, async (input) => {
      assertSkillRequirement(skill, availability);
      requireControlPrincipal(input, skill);
      if (skill === "workspace.list") {
        assertInputKeys(input, ["path"], skill);
        return workspace.directories(
          "path" in input ? requiredString(input, "path") : undefined,
        );
      }
      assertInputKeys(input, ["parent", "name"], skill);
      return workspace.directories(
        requiredString(input, "parent"),
        requiredString(input, "name"),
      );
    });
  }
  skills.registerExecution("session.decisions", async (input) => {
    assertSkillRequirement("session.decisions", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(-32004, "session.decisions requires a job manager");
    }
    assertInputKeys(input, ["job_id"], "session.decisions");
    const principal = requireControlPrincipal(input, "session.decisions");
    const jobId = input.job_id;
    if (
      jobId !== undefined &&
      (typeof jobId !== "string" || jobId.length === 0)
    ) {
      throw new PiMeshError(
        -32602,
        "session.decisions job_id must be a non-blank string",
      );
    }
    const nodeId = decisionNodeId(input);
    if (typeof jobId === "string") {
      const job = options.jobs.get(jobId);
      if (job === undefined) {
        throw new PiMeshError(ErrorCode.UnknownJob, `Unknown job: ${jobId}`);
      }
      if (!options.jobs.decisions.canObserveJob(principal, job, nodeId)) {
        throw new PiMeshError(
          ErrorCode.Unauthorized,
          "session.decisions refused: the caller is neither the paired owner nor an explicitly configured observer for this job",
        );
      }
    }
    return options.jobs.decisions.list(principal, {
      ...(typeof jobId === "string" ? { jobId } : {}),
      nodeId,
    });
  });
  skills.registerExecution("session.decision.respond", async (input) => {
    assertSkillRequirement("session.decision.respond", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(
        -32004,
        "session.decision.respond requires a job manager",
      );
    }
    assertInputKeys(
      input,
      ["handle", "answer", "job_id"],
      "session.decision.respond",
    );
    const principal = requireControlPrincipal(
      input,
      "session.decision.respond",
    );
    const handle = requiredString(input, "handle");
    const receipt = await options.jobs.decisions.respond(principal, {
      handle,
      answer: input.answer,
      ...(input.job_id === undefined ? {} : { jobId: input.job_id }),
      nodeId: decisionNodeId(input),
    });
    return { receipt };
  });
  skills.registerExecution("session.decisions.configure", async (input) => {
    assertSkillRequirement("session.decisions.configure", availability);
    if (options.jobs === undefined) {
      throw new PiMeshError(
        -32004,
        "session.decisions.configure requires a job manager",
      );
    }
    assertInputKeys(
      input,
      [
        "action",
        "grant",
        "grant_id",
        "job_id",
        "override",
        "handle",
        "action_id",
      ],
      "session.decisions.configure",
    );
    const principal = requireControlPrincipal(
      input,
      "session.decisions.configure",
    );
    const action = input.action;
    if (action === "set_override" || action === "clear_override") {
      const jobId = input.job_id;
      if (typeof jobId !== "string" || jobId.trim().length === 0) {
        throw new PiMeshError(
          -32602,
          `session.decisions.configure ${action} requires a non-blank job_id`,
        );
      }
      const job = options.jobs.get(jobId);
      if (job === undefined) {
        throw new PiMeshError(ErrorCode.UnknownJob, `Unknown job: ${jobId}`);
      }
      if (job.originKind !== "control" || job.peerId !== principal.id) {
        throw new PiMeshError(
          ErrorCode.Unauthorized,
          "session.decisions.configure refused: only the paired owner of a live job may override it",
        );
      }
      if (job.state === "exited") {
        throw new PiMeshError(
          ErrorCode.JobNotRunning,
          `Job is not running: ${jobId}`,
        );
      }
    }
    return options.jobs.decisions.configure(principal, input);
  });

  return skills;
}

/**
 * What this agent advertises, as a function of five separate facts.
 *
 * `jobsAvailable` is whether a JobManager exists; `gateOpen` is the spawn policy
 * (ADR 0008); `runsAvailable` is whether a recognised pi-subagents run layout
 * exists on this machine (evaluated once at startup - a machine that installs
 * pi-subagents later needs an agent restart, docs/PROTOCOL.md);
 * `sessionsAvailable` is whether a recognised session layout exists (the
 * sessions root is present - same restart rule, ADR 0022); and
 * `intercomAvailable` is whether the local intercom broker socket exists AND
 * answered the `pi-intercom` v1 health probe (same restart rule, ADR 0023).
 * cli.ts constructs
 * the manager iff the policy is enabled, so in production the first two always
 * agree - but the exported server constructor accepts them independently, and a
 * single flag made a server built with a manager and a closed policy advertise
 * execution it answers with -32102.
 *
 * EVERY execution skill needs the manager, `mesh.handoff` included: it does not
 * touch `options.jobs` directly, it delegates to the local `process.spawn`, so a
 * manager-less handoff fails with -32004 rather than being refused cleanly. That
 * indirection is why this was wrong twice. The one exception is
 * `intercom.send`: it is execution but needs a broker, not a manager, so its
 * requirement is `intercom` and it fails with -32004 naming the broker.
 * And no skill is advertised on an
 * assumption: each entry is served exactly when the classification table's
 * requirement for it holds, so a read needing no jobs is not hidden for want
 * of a manager, and nothing unservable is advertised.
 */
export function servedSkills(
  jobsAvailable = false,
  gateOpen = false,
  runsAvailable = false,
  sessionsAvailable = false,
  intercomAvailable = false,
  workspaceAvailable = false,
): Skill[] {
  const serves = (skill: Skill): boolean => {
    const entry = SKILL_CLASSIFICATION[skill]!;
    // Local-only skills (ADR 0024 session.presence) are never advertised to
    // LAN peers in the agent card or mDNS caps; their boundary is the local
    // loopback connection plus the local swarm identity.
    if (entry.localOnly || entry.observerOnly || entry.delegationOnly)
      return false;
    if (entry.exposure === "gated" && !gateOpen) return false;
    if (entry.requires === "jobs" && !jobsAvailable) return false;
    if (entry.requires === "run-layout" && !runsAvailable) return false;
    if (entry.requires === "sessions" && !sessionsAvailable) return false;
    if (entry.requires === "intercom" && !intercomAvailable) return false;
    if (entry.requires === "workspace" && !workspaceAvailable) return false;
    return true;
  };
  return (Object.keys(SKILL_CLASSIFICATION) as Skill[]).filter(serves);
}

async function sendBeforeDeadline(
  jobs: JobManager,
  jobId: string,
  command: Parameters<JobManager["send"]>[1],
  deadlineAt: number | undefined,
) {
  if (deadlineAt === undefined) return jobs.send(jobId, command);
  const remaining = deadlineAt - Date.now();
  if (remaining <= 0) throw new JobStartTimeoutError();
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      jobs.send(jobId, command),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new JobStartTimeoutError()), remaining);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
