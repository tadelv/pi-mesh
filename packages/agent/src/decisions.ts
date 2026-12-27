// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from "node:crypto";
import { ErrorCode, PiMeshError } from "@pi-mesh/shared";
import { canonicalId } from "./canonical-id.js";
import type { PresencePrincipal, PresencePrincipalKind } from "./presence.js";

/**
 * M2 (ADR 0026): bounded, volatile interactive job decisions.
 *
 * Nothing here is persisted, written to a transcript, or published on a
 * general session stream. A pending dialog is bound to the live job instance
 * and Pi request id behind a daemon handle; only the owner (the paired control
 * principal whose exact id created the job) or an explicitly configured paired
 * delegate can see or answer it. A successful write to Pi's stdin is not proof
 * Pi consumed it: the receipt always records `pi_acknowledged: false`.
 */

export const MAX_DECISION_WAIT_MS = 5 * 60_000;
export const MAX_PENDING_DECISIONS = 64;
export const MAX_PENDING_DECISIONS_PER_JOB = 16;
export const MAX_DECISION_BYTES = 16 * 1024;
export const MAX_DECISION_RECEIPTS = 128;
export const MAX_DECISION_TEXT_BYTES = 4096;
/** Bounded owner policy configuration (ADR 0026: bounded volatile memory). */
export const MAX_STANDING_GRANTS = 32;
export const MAX_OVERRIDES = 64;
export const MAX_POLICY_BYTES = 8 * 1024;
export const MAX_ACTION_ID_BYTES = 128;

export const PI_MESH_CONFIDENTIAL_REQUIRED = -32110;
export const PI_MESH_DECISION_UNKNOWN = -32111;
export const PI_MESH_DECISION_ALREADY_RESOLVED = -32112;

export type DecisionMethod = "select" | "input" | "confirm";
export const DECISION_METHODS: readonly DecisionMethod[] = [
  "select",
  "input",
  "confirm",
];

export type DecisionOutcome =
  | "answered"
  | "cancelled"
  | "expired"
  | "aborted"
  | "stopped"
  | "exited"
  | "overflow"
  | "unsupported"
  | "write_uncertain";

export interface DialogRequest {
  readonly id: string | number;
  readonly method: string;
  readonly title: string;
  readonly message?: string;
  readonly options?: readonly string[];
  readonly placeholder?: string;
  readonly defaultValue?: string;
  readonly timeout?: number;
}

export interface DecisionAnswer {
  readonly kind: "choice" | "text" | "confirm" | "cancel";
  readonly value?: unknown;
}

export interface DecisionReceipt {
  readonly handle: string;
  readonly job_id: string;
  readonly outcome: DecisionOutcome;
  readonly actor: { readonly kind: "control"; readonly id: string } | null;
  readonly authority: "owner" | "delegate" | null;
  readonly grant_id: string | null;
  readonly at: string;
  readonly pi_acknowledged: false;
}

export interface Grant {
  readonly id: string;
  readonly owner_id: string;
  readonly delegate_id: string;
  readonly projects?: readonly string[];
  readonly nodes?: readonly string[];
  readonly job_id?: string;
  readonly handle?: string;
  /** Exact owner-attested action id for a handle-less (standing/override) grant. */
  readonly action_id?: string;
  readonly decisions: readonly DecisionMethod[];
  readonly allowed_answers?: {
    readonly select?: readonly string[];
    readonly input?: readonly string[];
    readonly confirm?: readonly boolean[];
  };
  readonly allow_cancel: boolean;
  readonly expires_at: string;
}

export type Override =
  | { readonly mode: "require_human" }
  | { readonly mode: "grant"; readonly grant: Grant };

export interface JobDecisionContext {
  readonly id: string;
  readonly ownerId: string;
  readonly originKind: PresencePrincipalKind;
  readonly project: string;
  /** Canonical real cwd of the job; the trusted scope fact grants match. */
  readonly cwd: string;
  /** Actual node id, injected by the server that owns this job. */
  readonly nodeId: string;
  readonly state: string;
}

export interface PendingDecisionView {
  readonly handle: string;
  readonly job_id: string;
  readonly method: DecisionMethod;
  readonly title: string;
  readonly message?: string;
  readonly options?: readonly string[];
  readonly placeholder?: string;
  readonly defaultValue?: string;
  readonly created_at: string;
  readonly expires_at: string;
  /** Server-computed authority for this caller; never inferred from a label. */
  readonly authority: "owner" | "delegate";
  readonly answerable: boolean;
}

interface PendingDecision {
  readonly handle: string;
  readonly jobId: string;
  readonly piRequestId: string | number;
  readonly method: DecisionMethod;
  readonly title: string;
  readonly message?: string;
  readonly options?: readonly string[];
  readonly placeholder?: string;
  readonly defaultValue?: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly job: JobDecisionContext;
  /** Owner-authenticated classification for this exact handle; immutable. */
  actionId?: string;
  timer: NodeJS.Timeout | undefined;
}

export type DialogResponse =
  { value: string } | { confirmed: boolean } | { cancelled: true };

export interface DecisionStoreOptions {
  now?: () => number;
  randomId?: () => string;
  maxWaitMs?: number;
  maxPending?: number;
  maxPendingPerJob?: number;
  maxPayloadBytes?: number;
  maxReceipts?: number;
  /** Write exactly one extension_ui_response to the original pipe. */
  write: (
    jobId: string,
    piRequestId: string | number,
    response: DialogResponse,
  ) => boolean | Promise<boolean>;
  /** Whether the job is still tracked and running. */
  isJobRunning?: (jobId: string) => boolean;
  /**
   * Whether an id is still a paired control credential. Injected by the
   * server so a revoked owner or delegate loses delegated authority
   * immediately (ADR 0026: recheck revocation). Defaults to true for a
   * standalone store; production wiring always supplies it.
   */
  isControlPaired?: (id: string) => boolean;
  /** Actual node id, injected by the server that owns this job. */
  nodeId?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function inputError(message: string): PiMeshError {
  return new PiMeshError(-32602, message);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function parseGrant(
  raw: unknown,
  ownerId: string,
  now: number,
  newId: () => string,
): Grant {
  if (!isRecord(raw)) throw inputError("grant must be an object");
  if (Buffer.byteLength(JSON.stringify(raw), "utf8") > MAX_POLICY_BYTES) {
    throw inputError(`grant exceeds the ${MAX_POLICY_BYTES}-byte policy bound`);
  }
  const rawDelegate = raw.delegate_id;
  if (!nonEmptyString(rawDelegate)) {
    throw inputError("grant.delegate_id must be a non-blank string");
  }
  // Canonical lowercase (ADR 0034) before both checks: a different spelling of
  // the owner's id is still the owner (never a valid delegate), and a grant
  // naming the delegate in another case still names that paired principal.
  const delegate = canonicalId(rawDelegate);
  if (delegate === canonicalId(ownerId)) {
    throw inputError("grant.delegate_id must differ from the owner");
  }
  const projects = raw.projects;
  const nodes = raw.nodes;
  const jobId = raw.job_id;
  const handle = raw.handle;
  if (projects !== undefined) {
    if (
      !Array.isArray(projects) ||
      projects.length === 0 ||
      !projects.every(nonEmptyString)
    ) {
      throw inputError(
        "grant.projects must be a non-empty array of non-blank strings",
      );
    }
  }
  if (nodes !== undefined) {
    if (
      !Array.isArray(nodes) ||
      nodes.length === 0 ||
      !nodes.every(nonEmptyString)
    ) {
      throw inputError(
        "grant.nodes must be a non-empty array of non-blank strings",
      );
    }
  }
  if (jobId !== undefined && !nonEmptyString(jobId)) {
    throw inputError("grant.job_id must be a non-blank string");
  }
  if (handle !== undefined && !nonEmptyString(handle)) {
    throw inputError("grant.handle must be a non-blank string");
  }
  if (handle !== undefined && jobId === undefined) {
    throw inputError("grant.handle requires grant.job_id");
  }
  const actionId = raw.action_id;
  if (actionId !== undefined) {
    if (
      !nonEmptyString(actionId) ||
      Buffer.byteLength(actionId, "utf8") > MAX_ACTION_ID_BYTES
    ) {
      throw inputError(
        `grant.action_id must be a non-blank string of at most ${MAX_ACTION_ID_BYTES} bytes`,
      );
    }
  }
  // A handle-less grant (standing or override) needs the owner's structured
  // per-handle attestation of the exact action and its scope. `method: confirm`
  // or `allowed_answers.confirm: [true]` is NOT trusted action evidence: a
  // lookalike confirm would pass it. The daemon never infers one.
  if (handle === undefined && actionId === undefined) {
    throw inputError(
      "a grant without a handle requires grant.action_id from an owner-attested per-handle classification",
    );
  }
  if (
    projects === undefined &&
    nodes === undefined &&
    jobId === undefined &&
    handle === undefined
  ) {
    throw inputError(
      "grant must name projects, nodes or a single job_id (and handle for a per-request grant)",
    );
  }
  const decisions = raw.decisions;
  if (
    !Array.isArray(decisions) ||
    decisions.length === 0 ||
    !decisions.every(
      (item): item is DecisionMethod =>
        typeof item === "string" &&
        (DECISION_METHODS as readonly string[]).includes(item),
    )
  ) {
    throw inputError(
      "grant.decisions must be a non-empty array of select, input or confirm",
    );
  }
  const allowedRaw = raw.allowed_answers;
  if (allowedRaw !== undefined && !isRecord(allowedRaw)) {
    throw inputError("grant.allowed_answers must be an object");
  }
  const allowed: {
    select?: string[];
    input?: string[];
    confirm?: boolean[];
  } = {};
  if (allowedRaw !== undefined) {
    for (const key of Object.keys(allowedRaw)) {
      if (key !== "select" && key !== "input" && key !== "confirm") {
        throw inputError(`grant.allowed_answers rejects key: ${key}`);
      }
    }
    if (allowedRaw.select !== undefined) {
      if (
        !Array.isArray(allowedRaw.select) ||
        !allowedRaw.select.every((v) => typeof v === "string")
      ) {
        throw inputError("grant.allowed_answers.select must be strings");
      }
      allowed.select = [...(allowedRaw.select as string[])];
    }
    if (allowedRaw.input !== undefined) {
      if (
        !Array.isArray(allowedRaw.input) ||
        !allowedRaw.input.every((v) => typeof v === "string")
      ) {
        throw inputError("grant.allowed_answers.input must be strings");
      }
      allowed.input = [...(allowedRaw.input as string[])];
    }
    if (allowedRaw.confirm !== undefined) {
      if (
        !Array.isArray(allowedRaw.confirm) ||
        !allowedRaw.confirm.every((v) => typeof v === "boolean")
      ) {
        throw inputError("grant.allowed_answers.confirm must be booleans");
      }
      allowed.confirm = [...(allowedRaw.confirm as boolean[])];
    }
  }
  // ADR 0026: a standing grant requires trusted structured evidence of the
  // action and its scope. For every permitted method it must state the exact
  // answer constraint; the confirmation method alone is not evidence.
  if (handle === undefined) {
    for (const method of decisions) {
      if (allowed[method] === undefined) {
        throw inputError(
          `a standing grant requires grant.allowed_answers.${method}`,
        );
      }
    }
  }
  const allowCancel = raw.allow_cancel;
  if (allowCancel !== undefined && typeof allowCancel !== "boolean") {
    throw inputError("grant.allow_cancel must be a boolean");
  }
  const expiresAt = raw.expires_at;
  if (typeof expiresAt !== "string") {
    throw inputError("grant.expires_at must be an ISO 8601 string");
  }
  const expiresMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= now) {
    throw inputError("grant.expires_at must be a future ISO 8601 time");
  }
  return {
    id: newId(),
    owner_id: ownerId,
    delegate_id: delegate,
    ...(projects === undefined ? {} : { projects: [...projects] }),
    ...(nodes === undefined ? {} : { nodes: [...nodes] }),
    ...(jobId === undefined ? {} : { job_id: jobId }),
    ...(handle === undefined ? {} : { handle }),
    ...(actionId === undefined ? {} : { action_id: actionId }),
    decisions: [...new Set(decisions)],
    ...(allowedRaw === undefined ? {} : { allowed_answers: allowed }),
    allow_cancel: allowCancel === true,
    expires_at: expiresAt,
  };
}

export class DecisionStore {
  private readonly now: () => number;
  private readonly randomId: () => string;
  private readonly maxWaitMs: number;
  private readonly maxPending: number;
  private readonly maxPendingPerJob: number;
  private readonly maxPayloadBytes: number;
  private readonly maxReceipts: number;
  private readonly write: DecisionStoreOptions["write"];
  private readonly isJobRunning: (jobId: string) => boolean;
  private isControlPaired: (id: string) => boolean;
  private nodeId: string;
  private readonly pending = new Map<string, PendingDecision>();
  /** Handles reserved by an in-flight respond whose single write is settling. */
  private readonly inFlight = new Set<string>();
  private readonly receipts = new Map<string, DecisionReceipt>();
  private readonly standing = new Map<string, Grant[]>();
  private readonly overrides = new Map<
    string,
    { readonly ownerId: string; readonly override: Override }
  >();
  private readonly receiptJobs = new Map<string, JobDecisionContext>();

  constructor(options: DecisionStoreOptions) {
    this.now = options.now ?? Date.now;
    this.randomId = options.randomId ?? (() => randomUUID());
    this.maxWaitMs = options.maxWaitMs ?? MAX_DECISION_WAIT_MS;
    this.maxPending = options.maxPending ?? MAX_PENDING_DECISIONS;
    this.maxPendingPerJob =
      options.maxPendingPerJob ?? MAX_PENDING_DECISIONS_PER_JOB;
    this.maxPayloadBytes = options.maxPayloadBytes ?? MAX_DECISION_BYTES;
    this.maxReceipts = options.maxReceipts ?? MAX_DECISION_RECEIPTS;
    this.write = options.write;
    this.isJobRunning = options.isJobRunning ?? (() => true);
    this.isControlPaired = options.isControlPaired ?? (() => true);
    this.nodeId = options.nodeId ?? "";
  }

  /** Server wiring: live pairing predicate, so revocation is immediate. */
  setIsControlPaired(predicate: (id: string) => boolean): void {
    this.isControlPaired = predicate;
  }

  /** Server wiring: the actual node id this daemon answers for. */
  setNodeId(nodeId: string): void {
    this.nodeId = nodeId;
  }

  /** Server-injected actual node id for this job context. */
  currentNodeId(): string {
    return this.nodeId;
  }

  /**
   * Surface a Pi dialog. Unsupported methods, overflow and payloads beyond the
   * bound are cancelled immediately on the original pipe rather than queued.
   */
  open(job: JobDecisionContext, request: DialogRequest): string | undefined {
    if (job.originKind !== "control" || job.state !== "running") {
      this.cancelOnly(job.id, request.id);
      return undefined;
    }
    const handle = this.randomId();
    const method = request.method;
    const payload: {
      title: string;
      message?: string;
      options?: readonly string[];
      placeholder?: string;
      defaultValue?: string;
    } = {
      title: String(request.title ?? ""),
      ...(request.message === undefined ? {} : { message: request.message }),
      ...(request.options === undefined ? {} : { options: request.options }),
      ...(request.placeholder === undefined
        ? {}
        : { placeholder: request.placeholder }),
      ...(request.defaultValue === undefined
        ? {}
        : { defaultValue: request.defaultValue }),
    };
    const unsupported = !(DECISION_METHODS as readonly string[]).includes(
      method,
    );
    const perJob = [...this.pending.values()].filter(
      (item) => item.jobId === job.id,
    ).length;
    const bytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    if (
      unsupported ||
      this.pending.size >= this.maxPending ||
      perJob >= this.maxPendingPerJob ||
      bytes > this.maxPayloadBytes
    ) {
      this.cancelOnly(job.id, request.id);
      this.record(
        {
          handle,
          job_id: job.id,
          outcome: unsupported ? "unsupported" : "overflow",
          actor: null,
          authority: null,
          grant_id: null,
          at: iso(this.now()),
          pi_acknowledged: false,
        },
        job,
      );
      return undefined;
    }
    const now = this.now();
    const piTimeout =
      typeof request.timeout === "number" &&
      Number.isFinite(request.timeout) &&
      request.timeout > 0
        ? request.timeout
        : Number.POSITIVE_INFINITY;
    // Never extended on reconnect; expired on arrival is not queued.
    const expiresAt = now + Math.min(this.maxWaitMs, piTimeout);
    const entry: PendingDecision = {
      handle,
      jobId: job.id,
      piRequestId: request.id,
      method: method as DecisionMethod,
      ...payload,
      createdAt: now,
      expiresAt,
      job: { ...job },
      timer: undefined,
    };
    this.pending.set(handle, entry);
    const timer = setTimeout(
      () => {
        this.expire(handle);
      },
      Math.max(0, expiresAt - now),
    );
    timer.unref();
    entry.timer = timer;
    return handle;
  }

  private cancelOnly(jobId: string, piRequestId: string | number): void {
    const outcome = this.activateWrite(jobId, piRequestId, {
      cancelled: true,
    });
    if (typeof outcome !== "boolean") {
      void Promise.resolve(outcome).catch(() => undefined);
    }
  }

  private record(receipt: DecisionReceipt, job: JobDecisionContext): void {
    if (this.receipts.size >= this.maxReceipts) {
      const oldest = this.receipts.keys().next().value;
      if (oldest !== undefined) {
        this.receipts.delete(oldest);
        this.receiptOwners.delete(oldest);
        this.receiptJobs.delete(oldest);
      }
    }
    this.receipts.set(receipt.handle, receipt);
    this.receiptOwners.set(receipt.handle, job.ownerId);
    this.receiptJobs.set(receipt.handle, job);
  }

  private pruneExpired(): void {
    const now = this.now();
    for (const entry of [...this.pending.values()]) {
      if (entry.expiresAt <= now) this.expire(entry.handle);
    }
  }

  private expire(handle: string): void {
    const entry = this.pending.get(handle);
    if (entry === undefined) return;
    this.retire(entry, "expired", true, null, null, null);
  }

  private activateWrite(
    jobId: string,
    piRequestId: string | number,
    response: DialogResponse,
  ): boolean | Promise<boolean> {
    try {
      return this.write(jobId, piRequestId, response);
    } catch {
      return false;
    }
  }

  private retire(
    entry: PendingDecision,
    outcome: DecisionOutcome,
    cancel: boolean,
    actor: DecisionReceipt["actor"],
    authority: DecisionReceipt["authority"],
    grantId: string | null,
  ): DecisionReceipt {
    this.pending.delete(entry.handle);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    const receipt: DecisionReceipt = {
      handle: entry.handle,
      job_id: entry.jobId,
      outcome,
      actor,
      authority,
      grant_id: grantId,
      at: iso(this.now()),
      pi_acknowledged: false,
    };
    if (cancel) {
      const written = this.activateWrite(entry.jobId, entry.piRequestId, {
        cancelled: true,
      });
      if (typeof written === "boolean") {
        setOutcome(receipt, writeOutcome(outcome, written));
      } else {
        // The cancel is recorded as intended and patched to write_uncertain if
        // the asynchronous pipe write fails; it is never replayed.
        void Promise.resolve(written).then(
          (ok) => {
            if (!ok) markWriteUncertain(receipt);
          },
          () => {
            markWriteUncertain(receipt);
          },
        );
      }
    }
    this.record(receipt, entry.job);
    return receipt;
  }

  /**
   * Retire every pending dialog on a job. Overrides survive an abort (the job
   * keeps running); stop, exit and shutdown clear them.
   */
  retireJob(
    jobId: string,
    outcome: DecisionOutcome,
    cancel: boolean,
    clearOverride = true,
  ): void {
    for (const entry of [...this.pending.values()]) {
      if (entry.jobId === jobId) {
        this.retire(entry, outcome, cancel, null, null, null);
      }
    }
    if (clearOverride) this.overrides.delete(jobId);
  }

  private context(job: {
    id: string;
    peerId: string;
    originKind?: PresencePrincipalKind;
    project: string;
    cwd?: string;
    state: string;
  }): JobDecisionContext {
    return {
      id: job.id,
      ownerId: job.peerId,
      originKind: job.originKind ?? "peer",
      project: job.project,
      cwd: job.cwd ?? job.project,
      nodeId: this.nodeId,
      state: job.state,
    };
  }

  private isOwner(
    principal: PresencePrincipal,
    entryJob: JobDecisionContext,
  ): boolean {
    return (
      principal.kind === "control" &&
      entryJob.originKind === "control" &&
      entryJob.ownerId === principal.id
    );
  }

  private assertPaired(principal: PresencePrincipal, skill: string): void {
    if (principal.kind !== "control" || !this.isControlPaired(principal.id)) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        `${skill} refused: the caller is not a currently paired control credential`,
      );
    }
  }

  /**
   * Grants that let a paired control delegate OBSERVE an owner's job/item. The
   * grant's owner/delegate identity, node, canonical cwd, job, handle and
   * expiry are all checked here, and both credentials must still be paired,
   * so a revoked owner or delegate loses authority immediately.
   */
  private observerGrantsFor(
    principal: PresencePrincipal,
    job: JobDecisionContext,
    handle?: string,
  ): Grant[] {
    if (
      principal.kind !== "control" ||
      !this.isControlPaired(principal.id) ||
      !this.isControlPaired(job.ownerId)
    ) {
      return [];
    }
    const grants = [
      ...(this.standing.get(job.ownerId) ?? []),
      ...(this.overrides.get(job.id)?.override.mode === "grant"
        ? [(this.overrides.get(job.id)!.override as { grant: Grant }).grant]
        : []),
    ];
    const now = this.now();
    return grants.filter(
      (grant) =>
        grant.owner_id === job.ownerId &&
        grant.delegate_id === principal.id &&
        Date.parse(grant.expires_at) > now &&
        this.scopeMatches(grant, job, job.nodeId) &&
        (handle === undefined ||
          grant.handle === undefined ||
          grant.handle === handle),
    );
  }

  /** Whether a paired control caller may observe any pending item on a job. */
  canObserveJob(
    principal: PresencePrincipal,
    job: {
      id: string;
      peerId: string;
      originKind?: PresencePrincipalKind;
      project: string;
      cwd?: string;
      state: string;
    },
    nodeId: string,
  ): boolean {
    if (principal.kind !== "control" || !this.isControlPaired(principal.id)) {
      return false;
    }
    const context = this.context(job);
    if (this.isOwner(principal, context)) {
      return this.isControlPaired(context.ownerId);
    }
    return (
      this.observerGrantsFor(principal, context).length > 0 &&
      (nodeId === "" || context.nodeId === "" || context.nodeId === nodeId)
    );
  }

  private policiesForJob(job: JobDecisionContext): Grant[] {
    if (!this.isControlPaired(job.ownerId)) return [];
    const override = this.overrides.get(job.id);
    if (override !== undefined) {
      return override.override.mode === "grant" &&
        override.override.grant.owner_id === job.ownerId
        ? [override.override.grant]
        : [];
    }
    return (this.standing.get(job.ownerId) ?? []).filter(
      (grant) =>
        grant.owner_id === job.ownerId &&
        Date.parse(grant.expires_at) > this.now(),
    );
  }

  private scopeMatches(
    grant: Grant,
    job: JobDecisionContext,
    nodeId: string,
  ): boolean {
    if (grant.owner_id !== job.ownerId) return false;
    // Canonical real cwd, never the free caller-supplied project label.
    if (grant.projects !== undefined && !grant.projects.includes(job.cwd))
      return false;
    // The server-injected actual node id is trusted scope evidence; never a
    // caller label or a placeholder when either source is known.
    const actualNode =
      job.nodeId !== ""
        ? job.nodeId
        : this.nodeId !== ""
          ? this.nodeId
          : nodeId;
    if (grant.nodes !== undefined && !grant.nodes.includes(actualNode))
      return false;
    if (grant.job_id !== undefined && grant.job_id !== job.id) return false;
    return true;
  }

  /**
   * ADR 0026 evidence check: a per-handle grant names the exact handle; a
   * handle-less (standing/override) grant only authorizes an item the owner
   * attested with the exact action_id. A confirm method or boolean answer is
   * never evidence.
   */
  private evidenceMatches(grant: Grant, entry: PendingDecision): boolean {
    if (grant.handle !== undefined) return grant.handle === entry.handle;
    return (
      grant.action_id !== undefined &&
      entry.actionId !== undefined &&
      grant.action_id === entry.actionId
    );
  }

  private answerMatches(
    grant: Grant,
    entry: PendingDecision,
    answer: DecisionAnswer,
  ): boolean {
    if (!grant.decisions.includes(entry.method)) return false;
    if (Date.parse(grant.expires_at) <= this.now()) return false;
    if (answer.kind === "cancel") return grant.allow_cancel === true;
    if (entry.method === "confirm") {
      const value = answer.value as boolean;
      const allowed = grant.allowed_answers?.confirm;
      return allowed === undefined || allowed.includes(value);
    }
    const value = answer.value as string;
    const allowed =
      entry.method === "select"
        ? grant.allowed_answers?.select
        : grant.allowed_answers?.input;
    return allowed === undefined || allowed.includes(value);
  }

  private authorize(
    principal: PresencePrincipal,
    entry: PendingDecision,
    answer: DecisionAnswer,
    nodeId: string,
  ):
    | { authority: "owner"; grant: undefined }
    | { authority: "delegate"; grant: Grant } {
    this.assertPaired(principal, "session.decision.respond");
    if (!this.isControlPaired(entry.job.ownerId)) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "session.decision.respond refused: the owner credential is no longer paired",
      );
    }
    if (this.isOwner(principal, entry.job)) {
      return { authority: "owner", grant: undefined };
    }
    // Recheck the underlying authority, scope, expiry and revocation
    // immediately before accepting the answer. An override replaces the
    // matching standing rules for this live job only.
    const applicable = this.policiesForJob(entry.job).filter(
      (grant) =>
        this.scopeMatches(grant, entry.job, nodeId) &&
        this.evidenceMatches(grant, entry) &&
        this.answerMatches(grant, entry, answer),
    );
    if (applicable.length !== 1) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        applicable.length === 0
          ? "session.decision.respond refused: no applicable owner grant delegates this answer"
          : "session.decision.respond refused: conflicting owner grants are ambiguous; the owner must answer",
      );
    }
    const grant = applicable[0]!;
    if (grant.delegate_id !== principal.id) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "session.decision.respond refused: the caller is not the delegate named by the applicable grant",
      );
    }
    return { authority: "delegate", grant };
  }

  async respond(
    principal: PresencePrincipal,
    input: { handle: string; answer: unknown; jobId?: unknown; nodeId: string },
  ): Promise<DecisionReceipt> {
    this.assertPaired(principal, "session.decision.respond");
    if (input.jobId !== undefined && typeof input.jobId !== "string") {
      throw inputError("session.decision.respond job_id must be a string");
    }
    this.pruneExpired();
    const entry = this.pending.get(input.handle);
    if (entry === undefined) {
      const receipt = this.receipts.get(input.handle);
      if (
        this.inFlight.has(input.handle) ||
        (receipt !== undefined &&
          (receipt.outcome === "answered" ||
            receipt.outcome === "cancelled" ||
            receipt.outcome === "write_uncertain"))
      ) {
        throw new PiMeshError(
          PI_MESH_DECISION_ALREADY_RESOLVED,
          "session.decision.respond refused: this decision handle was already resolved",
        );
      }
      throw new PiMeshError(
        PI_MESH_DECISION_UNKNOWN,
        "session.decision.respond refused: unknown, expired or retired decision handle",
      );
    }
    if (input.jobId !== undefined && input.jobId !== entry.jobId) {
      throw new PiMeshError(
        PI_MESH_DECISION_UNKNOWN,
        "session.decision.respond refused: decision handle belongs to a different job",
      );
    }
    if (!this.isJobRunning(entry.jobId)) {
      this.retire(entry, "exited", false, null, null, null);
      throw new PiMeshError(
        PI_MESH_DECISION_UNKNOWN,
        "session.decision.respond refused: the job is no longer running",
      );
    }
    const answer = normalizeAnswer(entry, input.answer);
    const authority = this.authorize(principal, entry, answer, input.nodeId);
    // Reserve synchronously BEFORE the one write: a racing second answer
    // cannot pass `pending.get` after this point.
    this.pending.delete(entry.handle);
    if (entry.timer !== undefined) clearTimeout(entry.timer);
    this.inFlight.add(entry.handle);
    const response: DialogResponse =
      answer.kind === "cancel"
        ? { cancelled: true }
        : answer.kind === "confirm"
          ? { confirmed: answer.value as boolean }
          : { value: answer.value as string };
    let written: boolean;
    try {
      const outcome = this.activateWrite(
        entry.jobId,
        entry.piRequestId,
        response,
      );
      written = typeof outcome === "boolean" ? outcome : await outcome;
    } catch {
      // A rejected/timed-out write is uncertain, never a replay trigger.
      written = false;
    } finally {
      this.inFlight.delete(entry.handle);
    }
    const receipt: DecisionReceipt = {
      handle: entry.handle,
      job_id: entry.jobId,
      outcome: writeOutcome(
        answer.kind === "cancel" ? "cancelled" : "answered",
        written,
      ),
      actor: { kind: "control", id: principal.id },
      authority: authority.authority,
      grant_id: authority.authority === "delegate" ? authority.grant.id : null,
      at: iso(this.now()),
      pi_acknowledged: false,
    };
    this.record(receipt, entry.job);
    return receipt;
  }

  list(
    principal: PresencePrincipal,
    filter: { jobId?: string; nodeId: string },
  ): { decisions: PendingDecisionView[]; receipts: DecisionReceipt[] } {
    this.assertPaired(principal, "session.decisions");
    this.pruneExpired();
    const decisions: PendingDecisionView[] = [];
    for (const entry of this.pending.values()) {
      if (filter.jobId !== undefined && entry.jobId !== filter.jobId) continue;
      const owner = this.isOwner(principal, entry.job);
      let observe = owner;
      let answerable = owner;
      if (!owner) {
        observe =
          this.observerGrantsFor(principal, entry.job, entry.handle).length > 0;
        // Answerability is stated conservatively: exactly one standing/override
        // rule must apply to this item's scope, evidence and method. The exact
        // answer is still rechecked when one is submitted.
        const applicable = this.policiesForJob(entry.job).filter(
          (grant) =>
            this.scopeMatches(grant, entry.job, filter.nodeId) &&
            this.evidenceMatches(grant, entry) &&
            grant.decisions.includes(entry.method) &&
            Date.parse(grant.expires_at) > this.now() &&
            (grant.handle !== undefined ||
              (entry.method === "select"
                ? grant.allowed_answers?.select !== undefined
                : entry.method === "input"
                  ? grant.allowed_answers?.input !== undefined
                  : grant.allowed_answers?.confirm !== undefined)),
        );
        answerable =
          observe &&
          applicable.length === 1 &&
          applicable[0]!.delegate_id === principal.id;
      }
      if (!observe) continue;
      decisions.push({
        handle: entry.handle,
        job_id: entry.jobId,
        method: entry.method,
        title: entry.title,
        ...(entry.message === undefined ? {} : { message: entry.message }),
        ...(entry.options === undefined ? {} : { options: entry.options }),
        ...(entry.placeholder === undefined
          ? {}
          : { placeholder: entry.placeholder }),
        ...(entry.defaultValue === undefined
          ? {}
          : { defaultValue: entry.defaultValue }),
        created_at: iso(entry.createdAt),
        expires_at: iso(entry.expiresAt),
        authority: owner ? "owner" : "delegate",
        answerable,
      });
    }
    const receipts: DecisionReceipt[] = [];
    for (const receipt of this.receipts.values()) {
      if (filter.jobId !== undefined && receipt.job_id !== filter.jobId)
        continue;
      const job = this.receiptJobs.get(receipt.handle);
      if (job === undefined) continue;
      const owner = this.isOwner(principal, job);
      if (owner) {
        if (this.isControlPaired(principal.id)) receipts.push(receipt);
      } else if (
        this.observerGrantsFor(principal, job, receipt.handle).length > 0
      ) {
        receipts.push(receipt);
      }
    }
    return { decisions, receipts };
  }

  private readonly receiptOwners = new Map<string, string>();

  private pruneStanding(ownerId: string, now: number): Grant[] {
    const live = (this.standing.get(ownerId) ?? []).filter(
      (grant) => Date.parse(grant.expires_at) > now,
    );
    if (live.length === 0) this.standing.delete(ownerId);
    else this.standing.set(ownerId, live);
    return live;
  }

  configure(
    principal: PresencePrincipal,
    input: Record<string, unknown>,
    now = this.now(),
  ): {
    standing: Grant[];
    overrides: { job_id: string; override: Override }[];
    classified?: { handle: string; job_id: string; action_id: string };
  } {
    this.assertPaired(principal, "session.decisions.configure");
    const action = input.action;
    let classified:
      { handle: string; job_id: string; action_id: string } | undefined;
    if (action === "set_standing") {
      const grant = parseGrant(input.grant, principal.id, now, this.randomId);
      const list = this.pruneStanding(principal.id, now);
      if (list.length >= MAX_STANDING_GRANTS) {
        throw inputError(
          `owner standing grant limit (${MAX_STANDING_GRANTS}) reached`,
        );
      }
      list.push(grant);
      this.standing.set(principal.id, list);
    } else if (action === "clear_standing") {
      const id = input.grant_id;
      if (!nonEmptyString(id)) {
        throw inputError("clear_standing requires non-blank grant_id");
      }
      const list = this.pruneStanding(principal.id, now);
      const next = list.filter((grant) => grant.id !== id);
      if (next.length === list.length) {
        throw inputError("clear_standing: unknown grant_id for this owner");
      }
      this.standing.set(principal.id, next);
    } else if (action === "set_override") {
      const jobId = input.job_id;
      if (!nonEmptyString(jobId)) {
        throw inputError("set_override requires non-blank job_id");
      }
      const existing = this.overrides.get(jobId);
      if (existing !== undefined && existing.ownerId !== principal.id) {
        throw new PiMeshError(
          ErrorCode.Unauthorized,
          "session.decisions.configure refused: override belongs to another owner",
        );
      }
      if (existing === undefined && this.overrides.size >= MAX_OVERRIDES) {
        throw inputError(`override limit (${MAX_OVERRIDES}) reached`);
      }
      const rawOverride = input.override;
      if (!isRecord(rawOverride) || typeof rawOverride.mode !== "string") {
        throw inputError(
          "override must be { mode: 'require_human' } or { mode: 'grant', grant }",
        );
      }
      let override: Override;
      if (rawOverride.mode === "require_human") {
        override = { mode: "require_human" };
      } else if (rawOverride.mode === "grant") {
        override = {
          mode: "grant",
          grant: parseGrant(
            rawOverride.grant,
            principal.id,
            now,
            this.randomId,
          ),
        };
      } else {
        throw inputError("override.mode must be require_human or grant");
      }
      this.overrides.set(jobId, { ownerId: principal.id, override });
    } else if (action === "clear_override") {
      const jobId = input.job_id;
      if (!nonEmptyString(jobId)) {
        throw inputError("clear_override requires non-blank job_id");
      }
      const existing = this.overrides.get(jobId);
      if (existing !== undefined && existing.ownerId !== principal.id) {
        throw new PiMeshError(
          ErrorCode.Unauthorized,
          "session.decisions.configure refused: override belongs to another owner",
        );
      }
      this.overrides.delete(jobId);
    } else if (action === "classify") {
      classified = this.classify(principal, input);
    } else if (action !== "list") {
      throw inputError(
        "session.decisions.configure action must be set_standing, clear_standing, set_override, clear_override, classify or list",
      );
    }
    return {
      standing: this.pruneStanding(principal.id, now).map((grant) => ({
        ...grant,
      })),
      overrides: [...this.overrides.entries()]
        .filter(([, item]) => item.ownerId === principal.id)
        .map(([jobId, item]) => ({ job_id: jobId, override: item.override })),
      ...(classified === undefined ? {} : { classified }),
    };
  }

  /**
   * Owner-authenticated per-handle classification. This is the only source of
   * the structured action evidence a handle-less grant may match: the daemon
   * never derives an action id from the method, title, message or options.
   * Restricted to a live pending handle owned by the caller; immutable once set.
   */
  private classify(
    principal: PresencePrincipal,
    input: Record<string, unknown>,
  ): { handle: string; job_id: string; action_id: string } {
    const handle = input.handle;
    if (!nonEmptyString(handle)) {
      throw inputError("classify requires non-blank handle");
    }
    const actionId = input.action_id;
    if (
      !nonEmptyString(actionId) ||
      Buffer.byteLength(actionId, "utf8") > MAX_ACTION_ID_BYTES
    ) {
      throw inputError(
        `classify action_id must be a non-blank string of at most ${MAX_ACTION_ID_BYTES} bytes`,
      );
    }
    const jobId = input.job_id;
    if (jobId !== undefined && !nonEmptyString(jobId)) {
      throw inputError("classify job_id must be a non-blank string");
    }
    this.pruneExpired();
    const entry = this.pending.get(handle);
    if (entry === undefined) {
      throw new PiMeshError(
        PI_MESH_DECISION_UNKNOWN,
        "session.decisions.configure classify refused: unknown, expired or retired decision handle",
      );
    }
    if (jobId !== undefined && jobId !== entry.jobId) {
      throw new PiMeshError(
        PI_MESH_DECISION_UNKNOWN,
        "session.decisions.configure classify refused: decision handle belongs to a different job",
      );
    }
    if (
      !this.isOwner(principal, entry.job) ||
      !this.isControlPaired(entry.job.ownerId)
    ) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "session.decisions.configure classify refused: only the paired owner of the live handle may classify it",
      );
    }
    if (!this.isJobRunning(entry.jobId)) {
      this.retire(entry, "exited", false, null, null, null);
      throw new PiMeshError(
        PI_MESH_DECISION_UNKNOWN,
        "session.decisions.configure classify refused: the job is no longer running",
      );
    }
    if (entry.actionId !== undefined) {
      throw inputError(
        "session.decisions.configure classify refused: classification is immutable",
      );
    }
    entry.actionId = actionId;
    return { handle: entry.handle, job_id: entry.jobId, action_id: actionId };
  }

  /** Test-only inspection hook; not exposed on the wire. */
  pendingCount(): number {
    return this.pending.size;
  }

  /** Test-only inspection hook; not exposed on the wire. */
  receiptCount(): number {
    return this.receipts.size;
  }
}

function writeOutcome(
  intended: DecisionOutcome,
  written: boolean,
): DecisionOutcome {
  if (written) return intended;
  // A write that did not land is never replayed; the receipt records the
  // uncertainty so a reconnect can reconcile instead.
  return "write_uncertain";
}

function markWriteUncertain(receipt: DecisionReceipt): void {
  setOutcome(receipt, "write_uncertain");
}

function setOutcome(receipt: DecisionReceipt, outcome: DecisionOutcome): void {
  (receipt as { outcome: DecisionOutcome }).outcome = outcome;
}

function normalizeAnswer(entry: PendingDecision, raw: unknown): DecisionAnswer {
  if (!isRecord(raw) || typeof raw.kind !== "string") {
    throw inputError("answer must be an object with a kind");
  }
  const kind = raw.kind;
  if (kind === "cancel") {
    if ("value" in raw) {
      throw inputError("cancel answer takes no value");
    }
    return { kind: "cancel" };
  }
  if (entry.method === "select") {
    if (kind !== "choice" || typeof raw.value !== "string") {
      throw inputError("select requires { kind: 'choice', value: string }");
    }
    if (!(entry.options ?? []).includes(raw.value)) {
      throw inputError("select answer must be an exact advertised option");
    }
    return { kind: "choice", value: raw.value };
  }
  if (entry.method === "input") {
    if (kind !== "text" || typeof raw.value !== "string") {
      throw inputError("input requires { kind: 'text', value: string }");
    }
    if (Buffer.byteLength(raw.value, "utf8") > MAX_DECISION_TEXT_BYTES) {
      throw inputError(
        `input answer exceeds ${MAX_DECISION_TEXT_BYTES} UTF-8 bytes`,
      );
    }
    return { kind: "text", value: raw.value };
  }
  if (kind !== "confirm" || typeof raw.value !== "boolean") {
    throw inputError("confirm requires { kind: 'confirm', value: boolean }");
  }
  return { kind: "confirm", value: raw.value };
}
