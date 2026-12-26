// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from "node:crypto";
import {
  createLogger,
  ErrorCode,
  PiMeshError,
  type Logger,
} from "@pi-mesh/shared";
import type { PiRpcCommand, PiRpcEvent, PiRpcResponse } from "./rpc.js";
import type { PresencePrincipal, PresencePrincipalKind } from "./presence.js";
import {
  DecisionStore,
  type DialogRequest,
  type DialogResponse,
} from "./decisions.js";

/**
 * Concurrent jobs per agent. A Pi session is a full model-backed process, so
 * this is a resource bound rather than a queue depth: four is what a 2 GB
 * Raspberry Pi (the smallest target this project runs on) survives while still
 * leaving room for the agent itself.
 */
const DEFAULT_MAX_JOBS = 4;
/**
 * How long a job may exist before the peer that asked for it has learned its
 * id. Must exceed the spawn-readiness bound: acknowledgement can only happen
 * after the skill resolves, and M2-5's handler awaits the child being ready
 * (`rpc.ready`, then `get_state`). If readiness ever takes longer than this,
 * the job is reaped before its response is written - so raising one without the
 * other is the way to break this.
 */
const DEFAULT_UNACKNOWLEDGED_TTL_MS = 30_000;
const DEFAULT_MAX_RETAINED_OUTPUT_LINES = 200;
const MAX_LIVE_EVENTS = 256;
const MAX_LIVE_BYTES = 64 * 1024;
const MAX_QUEUE_MESSAGES = 64;
const MAX_QUEUE_BYTES = 64 * 1024;
/** Bytes, not just lines: one stderr chunk can be tens of KB. */
const DEFAULT_MAX_RETAINED_OUTPUT_BYTES = 32_768;
/**
 * Exited records are kept so a peer can still ask what happened to a job it
 * started (`process.stop` on an already-stopped job must succeed, AGENTS.md),
 * and evicted oldest-first beyond this so the table cannot grow without bound.
 */
const DEFAULT_MAX_RETAINED_JOBS = 64;
const DEFAULT_PEER_START_LIMIT = 6;
const DEFAULT_PEER_START_WINDOW_MS = 60_000;
/**
 * Backstop around `JobHandle.close()`.
 *
 * This is not the escalation ladder - the handle owns that (PiRpcClient's
 * `close()` is stdin EOF -> SIGTERM -> SIGKILL, each stage bounded). This only
 * stops a *misbehaving* spawner from hanging the manager forever. It must
 * therefore exceed any real handle's own budget: at 1s it fired spuriously
 * against a perfectly healthy Pi whose staged shutdown was simply slower than
 * the guess, and logged a warning about a job that was shutting down correctly.
 */
const DEFAULT_STOP_TIMEOUT_MS = 5_000;

type StopPromise = Promise<void>;
type QueueMessages = { steering: string[]; followUp: string[] };

// A bad replacement invalidates the previous snapshot, even at the same
// count. Never retain unknown fields or silently truncate pending work.
function queueMessages({
  steering,
  followUp,
}: PiRpcEvent): QueueMessages | null {
  if (
    !Array.isArray(steering) ||
    !Array.isArray(followUp) ||
    steering.length + followUp.length > MAX_QUEUE_MESSAGES ||
    !steering.every((text) => typeof text === "string") ||
    !followUp.every((text) => typeof text === "string") ||
    Buffer.byteLength(JSON.stringify({ steering, followUp })) > MAX_QUEUE_BYTES
  ) {
    return null;
  }
  return { steering: [...steering], followUp: [...followUp] };
}

/**
 * `starting` is deliberately absent: the record cannot be observed in that
 * state, because it is created and promoted to `running` in one synchronous
 * block. A state no caller can see is a state that only misleads readers.
 */
export type JobState = "running" | "stopping" | "exited";

export interface JobSpec {
  readonly peerId: string;
  /**
   * The authenticated principal kind that created this job (ADR 0024). Defaults
   * to `peer` so an unlabelled/local fixture can never be promoted to a paired
   * control origin; production spawn/resume/handoff always supply it.
   */
  readonly originKind?: PresencePrincipalKind;
  readonly project: string;
  readonly cwd: string;
  readonly name: string;
  readonly sessionFile?: string;
  /**
   * A model the agent already validated against its own Pi catalog (ADR 0017).
   * Carried to the spawner, which places it in the argv it constructs - the
   * caller never supplies flags, only this bounded pair.
   */
  readonly model?: { readonly provider: string; readonly modelId: string };
  /**
   * M2 (ADR 0026): explicit opt-in to hold Pi dialogs pending instead of
   * cancelling them immediately. Only a paired control spawn may set this.
   */
  readonly interactive?: boolean;
}

export interface JobExit {
  readonly code: number | null;
  readonly signal: string | null;
  readonly at: number;
}

export interface JobRecord {
  readonly id: string;
  readonly peerId: string;
  readonly originKind: PresencePrincipalKind;
  readonly pid: number | undefined;
  readonly startedAt: number;
  readonly argv: readonly string[];
  readonly project: string;
  readonly cwd: string;
  state: JobState;
  acknowledged: boolean;
  exit?: JobExit;
  stdioClosed: boolean;
  /** Learned by the spawner once the child is ready; absent until then. */
  sessionId?: string;
  /** Whether Pi dialogs are held as pending decisions (M2). */
  readonly interactive: boolean;
}

export interface JobReporter {
  output(line: string): void;
  session(sessionId: string): void;
  exited(status: { code: number | null; signal: string | null }): void;
  event?(event: PiRpcEvent): void;
  /**
   * M2: an interactive dialog, kept off the general live stream. The manager
   * only accepts this for an interactive job; other dialogs are cancelled.
   */
  dialog?(request: DialogRequest): void;
}

export interface LiveStreamEvent {
  readonly data: PiRpcEvent;
}

class LiveJobStream implements AsyncIterableIterator<LiveStreamEvent> {
  private readonly queue: LiveStreamEvent[];
  private readonly waiters: Array<
    (result: IteratorResult<LiveStreamEvent>) => void
  > = [];
  private stopped = false;

  constructor(
    private readonly remove: () => void,
    replay: readonly LiveStreamEvent[],
  ) {
    this.queue = [...replay];
  }

  enqueue(event: LiveStreamEvent): void {
    if (this.stopped) return;
    const waiter = this.waiters.shift();
    if (waiter !== undefined) {
      waiter({ value: event, done: false });
      return;
    }
    this.queue.push(event);
    let bytes = this.queue.reduce(
      (total, item) => total + Buffer.byteLength(JSON.stringify(item.data)),
      0,
    );
    while (
      this.queue.length > MAX_LIVE_EVENTS ||
      (bytes > MAX_LIVE_BYTES && this.queue.length > 0)
    ) {
      const removed = this.queue.shift();
      if (removed !== undefined)
        bytes -= Buffer.byteLength(JSON.stringify(removed.data));
    }
  }

  async next(): Promise<IteratorResult<LiveStreamEvent>> {
    const item = this.queue.shift();
    if (item !== undefined) return { value: item, done: false };
    if (this.stopped) return { value: undefined, done: true };
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  async return(): Promise<IteratorResult<LiveStreamEvent>> {
    this.stop();
    return { value: undefined, done: true };
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<LiveStreamEvent> {
    return this;
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.remove();
    for (const waiter of this.waiters.splice(0))
      waiter({ value: undefined, done: true });
  }

  close(): void {
    this.stop();
  }
}

export class JobStartTimeoutError extends Error {
  constructor() {
    super("Job did not become ready before the acceptance deadline");
    this.name = "JobStartTimeoutError";
  }
}

export interface JobHandle {
  readonly pid: number | undefined;
  readonly argv: readonly string[];
  /**
   * Whether the child's stdio has closed, meaningful only after `close()`.
   * False means "unreaped": the wait was given up on, not that the process
   * survived.
   */
  readonly stdioClosed: boolean;
  /** Optional readiness barrier for spawners that need an RPC handshake. */
  readonly ready?: Promise<void>;
  command(command: PiRpcCommand): Promise<PiRpcResponse>;
  /** Write exactly one extension_ui_response on the original pipe (M2). */
  answerDialog?(
    id: string | number,
    response: DialogResponse,
  ): boolean | Promise<boolean>;
  close(): Promise<void>;
}

/**
 * A spawner MUST call `report.exited` when the child terminates. That report is
 * the only evidence the table accepts that a child is gone, because inferring
 * termination from a quiet handle is how a live process gets forgotten.
 *
 * The consequence of breaking it is worth stating: a record whose exit is never
 * reported stays in `stopping` forever and keeps consuming a `maxJobs` slot, so
 * enough silent handles block every future spawn. M2-5 should make that
 * unreachable (PiRpcClient always emits `exit` after SIGKILL) and M2-6 should
 * decide what `process.stop` reports for a job stuck in `stopping`.
 */
export type JobSpawner = (spec: JobSpec, report: JobReporter) => JobHandle;

export interface JobManagerOptions {
  spawnJob: JobSpawner;
  maxJobs?: number;
  unacknowledgedTtlMs?: number;
  maxRetainedOutputLines?: number;
  maxRetainedOutputBytes?: number;
  maxRetainedJobs?: number;
  perPeerStartLimit?: { limit: number; windowMs: number };
  stopTimeoutMs?: number;
  logger?: Logger;
  now?: () => number;
}

/**
 * Resolve when `promise` settles, or after `ms` - whichever comes first.
 * Resolving early leaves the original promise running; callers must therefore
 * treat "resolved" as "gave up waiting", not as "done".
 */
function boundBy(
  promise: Promise<void>,
  ms: number,
  onTimeout: () => void,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      onTimeout();
      resolve();
    }, ms);
    timer.unref();
    void promise.then(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function nonNegativeInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative integer`);
  }
  return value;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer`);
  }
  return value;
}

/** The in-memory lifecycle table for locally spawned jobs. */
export class JobManager {
  private readonly spawnJob: JobSpawner;
  private readonly maxJobs: number;
  private readonly unacknowledgedTtlMs: number;
  private readonly maxRetainedOutputLines: number;
  private readonly maxRetainedOutputBytes: number;
  private readonly maxRetainedJobs: number;
  private readonly peerStartLimit: number;
  private readonly peerStartWindowMs: number;
  private readonly stopTimeoutMs: number;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly jobs = new Map<string, JobRecord>();
  private readonly handles = new Map<string, JobHandle>();
  private readonly deliveryTimers = new Map<string, NodeJS.Timeout>();
  private readonly stopPromises = new Map<string, StopPromise>();
  private readonly retainedOutput = new Map<string, string[]>();
  private readonly retainedOutputBytes = new Map<string, number>();
  private readonly liveEvents = new Map<string, LiveStreamEvent[]>();
  private readonly queues = new Map<string, QueueMessages | null>();
  private readonly settlements = new WeakMap<JobRecord, number>();
  private readonly liveSubscribers = new Map<string, Set<LiveJobStream>>();
  private readonly peerStarts = new Map<string, number[]>();
  /** Bounded volatile pending decisions and delegation policies (ADR 0026). */
  readonly decisions: DecisionStore;

  constructor(options: JobManagerOptions) {
    this.spawnJob = options.spawnJob;
    this.maxJobs = positiveInteger(
      options.maxJobs ?? DEFAULT_MAX_JOBS,
      "maxJobs",
    );
    this.unacknowledgedTtlMs = positiveInteger(
      options.unacknowledgedTtlMs ?? DEFAULT_UNACKNOWLEDGED_TTL_MS,
      "unacknowledgedTtlMs",
    );
    this.maxRetainedOutputLines = nonNegativeInteger(
      options.maxRetainedOutputLines ?? DEFAULT_MAX_RETAINED_OUTPUT_LINES,
      "maxRetainedOutputLines",
    );
    this.maxRetainedOutputBytes = nonNegativeInteger(
      options.maxRetainedOutputBytes ?? DEFAULT_MAX_RETAINED_OUTPUT_BYTES,
      "maxRetainedOutputBytes",
    );
    this.maxRetainedJobs = positiveInteger(
      options.maxRetainedJobs ?? DEFAULT_MAX_RETAINED_JOBS,
      "maxRetainedJobs",
    );
    const peerLimit = options.perPeerStartLimit ?? {
      limit: DEFAULT_PEER_START_LIMIT,
      windowMs: DEFAULT_PEER_START_WINDOW_MS,
    };
    this.peerStartLimit = positiveInteger(
      peerLimit.limit,
      "perPeerStartLimit.limit",
    );
    this.peerStartWindowMs = positiveInteger(
      peerLimit.windowMs,
      "perPeerStartLimit.windowMs",
    );
    this.stopTimeoutMs = positiveInteger(
      options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
      "stopTimeoutMs",
    );
    this.logger = options.logger ?? createLogger({ name: "jobs" });
    this.now = options.now ?? Date.now;
    this.decisions = new DecisionStore({
      now: this.now,
      write: (jobId, piRequestId, response) => {
        const handle = this.handles.get(jobId);
        return handle?.answerDialog?.(piRequestId, response) ?? false;
      },
      isJobRunning: (jobId) => this.jobs.get(jobId)?.state === "running",
    });
  }

  start(spec: JobSpec): JobRecord {
    this.evictExited();
    const active = [...this.jobs.values()].filter(
      (job) => job.state !== "exited",
    ).length;
    if (active >= this.maxJobs) {
      throw new PiMeshError(
        ErrorCode.TooManyJobs,
        "Maximum concurrent jobs exceeded",
      );
    }

    const now = this.now();
    const starts = (this.peerStarts.get(spec.peerId) ?? []).filter(
      (at) => at + this.peerStartWindowMs > now,
    );
    if (starts.length === 0) this.peerStarts.delete(spec.peerId);
    // Containment, not anti-abuse: `peerId` is a routing label that any member
    // can claim or rotate (ADR 0008 decision 3), so this bounds a runaway
    // loop's churn, not a determined peer. `maxJobs` is what actually bounds
    // concurrency.
    if (starts.length >= this.peerStartLimit) {
      throw new PiMeshError(
        ErrorCode.TooManyJobs,
        "Per-peer job start rate exceeded",
      );
    }

    const id = randomUUID();
    const current: { record?: JobRecord } = {};
    let earlyExit: { code: number | null; signal: string | null } | undefined;
    // A dialog can arrive during spawnJob, before the record exists (the same
    // ordering hazard `earlyExit` covers). Buffer it and open it once the
    // record and handle are in the maps instead of silently dropping it.
    const earlyDialogs: DialogRequest[] = [];
    const openDialog = (record: JobRecord, request: DialogRequest): void => {
      if (!record.interactive) return;
      this.decisions.open(
        {
          id: record.id,
          ownerId: record.peerId,
          originKind: record.originKind,
          project: record.project,
          cwd: record.cwd,
          nodeId: this.decisions.currentNodeId(),
          state: record.state,
        },
        request,
      );
    };
    const report: JobReporter = {
      output: (line) => {
        const record = current.record;
        if (record === undefined) return;
        const lines = this.retainedOutput.get(record.id);
        if (lines === undefined) return;
        if (
          this.maxRetainedOutputLines === 0 ||
          this.maxRetainedOutputBytes === 0
        )
          return;
        lines.push(line);
        let bytes =
          (this.retainedOutputBytes.get(record.id) ?? 0) + line.length;
        while (
          lines.length > this.maxRetainedOutputLines ||
          (bytes > this.maxRetainedOutputBytes && lines.length > 1)
        ) {
          bytes -= (lines.shift() ?? "").length;
        }
        this.retainedOutputBytes.set(record.id, Math.max(bytes, 0));
      },
      session: (sessionId) => {
        const record = current.record;
        if (record === undefined) return;
        record.sessionId = sessionId;
      },
      event: (event) => {
        const record = current.record;
        if (record === undefined) return;
        // ADR 0028: pending input never enters the public replay or tail.
        if (event.type === "queue_update") {
          if (
            record.state === "running" &&
            record.originKind === "control" &&
            this.jobs.has(record.id)
          ) {
            this.queues.set(record.id, queueMessages(event));
          }
          return;
        }
        // ADR 0032: a whole turn may fit between two idle queue reads.
        if (event.type === "agent_settled" && record.state === "running") {
          this.settlements.set(record, (this.settlements.get(record) ?? 0) + 1);
        }
        this.publishLiveEvent(record.id, event);
      },
      dialog: (request) => {
        const record = current.record;
        if (record === undefined) {
          earlyDialogs.push(request);
          return;
        }
        // Dialogs are never published on the general live stream; only the
        // owner (or explicit delegate) lists them through session.decisions.
        openDialog(record, request);
      },
      exited: (status) => {
        const record = current.record;
        if (record === undefined) {
          earlyExit = status;
          return;
        }
        this.markExited(record, status);
      },
    };

    const handle = this.spawnJob(spec, report);
    const record: JobRecord = {
      id,
      peerId: spec.peerId,
      originKind: spec.originKind ?? "peer",
      pid: handle.pid,
      startedAt: now,
      argv: handle.argv,
      project: spec.project,
      cwd: spec.cwd,
      state: "running",
      acknowledged: false,
      stdioClosed: false,
      interactive: spec.interactive === true,
    };
    current.record = record;
    this.jobs.set(id, record);
    this.handles.set(id, handle);
    this.retainedOutput.set(id, []);
    this.retainedOutputBytes.set(id, 0);
    this.liveEvents.set(id, []);
    this.liveSubscribers.set(id, new Set());
    starts.push(now);
    this.peerStarts.set(spec.peerId, starts);
    if (earlyExit !== undefined) this.markExited(record, earlyExit);
    for (const request of earlyDialogs) openDialog(record, request);

    if (earlyExit === undefined) {
      const timer = setTimeout(() => {
        this.deliveryTimers.delete(id);
        if (!record.acknowledged && record.state !== "exited") {
          void this.stop(id).catch((error: unknown) => {
            this.logger.error("Unable to reap unacknowledged job", {
              id,
              error: String(error),
            });
          });
        }
      }, this.unacknowledgedTtlMs);
      timer.unref();
      this.deliveryTimers.set(id, timer);
    }
    return record;
  }

  async startReady(
    spec: JobSpec,
    acceptanceTimeoutMs?: number,
  ): Promise<JobRecord> {
    const record = this.start(spec);
    const handle = this.handles.get(record.id);
    let timer: NodeJS.Timeout | undefined;
    try {
      const ready = handle?.ready ?? Promise.resolve();
      if (acceptanceTimeoutMs === undefined) {
        await ready;
      } else {
        if (!Number.isInteger(acceptanceTimeoutMs) || acceptanceTimeoutMs < 0) {
          throw new RangeError(
            "acceptanceTimeoutMs must be a non-negative integer",
          );
        }
        await Promise.race([
          ready,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new JobStartTimeoutError()),
              acceptanceTimeoutMs,
            );
            timer.unref();
          }),
        ]);
      }
      return record;
    } catch (error) {
      await this.stop(record.id).catch(() => undefined);
      this.remove(record.id);
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  private remove(id: string): void {
    this.clearDeliveryTimer(id);
    this.jobs.delete(id);
    this.handles.delete(id);
    this.stopPromises.delete(id);
    this.retainedOutput.delete(id);
    this.retainedOutputBytes.delete(id);
    this.liveEvents.delete(id);
    this.queues.delete(id);
    this.closeLiveStreams(id);
    this.liveSubscribers.delete(id);
  }

  /** Return the live RPC tail for a currently running session, if any. */
  liveStream(
    sessionId: string,
  ): AsyncIterableIterator<LiveStreamEvent> | undefined {
    const record = [...this.jobs.values()].find(
      (job) => job.state === "running" && job.sessionId === sessionId,
    );
    if (record === undefined) return undefined;
    const subscribers = this.liveSubscribers.get(record.id);
    const replay = this.liveEvents.get(record.id);
    if (subscribers === undefined || replay === undefined) return undefined;
    const stream = new LiveJobStream(() => subscribers.delete(stream), replay);
    subscribers.add(stream);
    return stream;
  }

  private publishLiveEvent(id: string, event: PiRpcEvent): void {
    const withoutEntryId = { ...event };
    delete withoutEntryId.entryId;
    const live: LiveStreamEvent = {
      data: { ...withoutEntryId, source: "live" },
    };
    const ring = this.liveEvents.get(id);
    if (ring === undefined) return;
    ring.push(live);
    let bytes = ring.reduce(
      (total, item) => total + Buffer.byteLength(JSON.stringify(item.data)),
      0,
    );
    while (
      ring.length > MAX_LIVE_EVENTS ||
      (bytes > MAX_LIVE_BYTES && ring.length > 0)
    ) {
      const removed = ring.shift();
      if (removed !== undefined)
        bytes -= Buffer.byteLength(JSON.stringify(removed.data));
    }
    for (const subscriber of this.liveSubscribers.get(id) ?? [])
      subscriber.enqueue(live);
  }

  private closeLiveStreams(id: string): void {
    for (const stream of this.liveSubscribers.get(id) ?? []) stream.close();
  }

  acknowledge(id: string): boolean {
    const record = this.jobs.get(id);
    if (record === undefined) return false;
    record.acknowledged = true;
    this.clearDeliveryTimer(id);
    return true;
  }

  acknowledgeResult(result: unknown): void {
    for (const id of jobIdsIn(result)) this.acknowledge(id);
  }

  /**
   * Retained output for a job, oldest first, capped at
   * `maxRetainedOutputLines`. This is what lets a failed spawn be explained
   * with the child's own words instead of a generic error.
   */
  output(id: string): readonly string[] {
    return this.retainedOutput.get(id) ?? [];
  }

  get(id: string): JobRecord | undefined {
    return this.jobs.get(id);
  }

  list(): JobRecord[] {
    return [...this.jobs.values()].reverse();
  }

  async send(id: string, command: PiRpcCommand): Promise<PiRpcResponse> {
    const record = this.jobs.get(id);
    const handle = this.handles.get(id);
    if (
      record === undefined ||
      handle === undefined ||
      record.state === "exited"
    ) {
      throw new PiMeshError(ErrorCode.UnknownJob, `Unknown job: ${id}`);
    }
    // ADR 0026: abort retires pending handles (cancel on the original pipe) but
    // RETAINS owner overrides until stop, exit or explicit owner removal. An
    // emergency peer abort must not silently restore standing delegation for
    // the still-running job.
    if (command.type === "abort") {
      this.decisions.retireJob(id, "aborted", true, false);
    }
    return handle.command(command);
  }

  /** ADR 0028: Pi reports only a count in get_state, not the queue text. */
  async queueSnapshot(
    id: string,
    principal: PresencePrincipal,
  ): Promise<QueueMessages & { busy: boolean; revision: number }> {
    const job = this.jobs.get(id);
    if (job === undefined) {
      throw new PiMeshError(ErrorCode.UnknownJob, "Unknown job");
    }
    if (
      principal.kind !== "control" ||
      job.originKind !== "control" ||
      job.peerId !== principal.id
    ) {
      throw new PiMeshError(
        ErrorCode.Unauthorized,
        "Queue access requires the job's paired owner",
      );
    }
    if (job.state !== "running") {
      throw new PiMeshError(ErrorCode.JobNotRunning, "Job is not running");
    }
    const previous = this.queues.get(id);
    const response = await this.send(id, { type: "get_state" });
    if (job.state !== "running" || this.jobs.get(id) !== job) {
      throw new PiMeshError(ErrorCode.JobNotRunning, "Job is not running");
    }
    const state = asObject(response.data);
    const latest = this.queues.get(id);
    // Only a fresh zero count can confirm empty before the first event.
    const messages =
      latest === undefined ? { steering: [], followUp: [] } : latest;
    if (
      response.type !== "response" ||
      response.command !== "get_state" ||
      response.success !== true ||
      !job.sessionId ||
      state?.sessionId !== job.sessionId ||
      typeof state.isStreaming !== "boolean" ||
      messages === null ||
      state.pendingMessageCount !==
        messages.steering.length + messages.followUp.length
    ) {
      // A stale snapshot must not become credible again just because its
      // count recurs. Don't discard an event that raced the state read.
      if (latest !== undefined && latest === previous) {
        this.queues.set(id, null);
      }
      throw new PiMeshError(
        -32603,
        "Pi queue snapshot unavailable or inconsistent",
      );
    }
    return {
      busy: state.isStreaming,
      revision: this.settlements.get(job) ?? 0,
      steering: [...messages.steering],
      followUp: [...messages.followUp],
    };
  }

  async stop(id: string): Promise<JobRecord> {
    const record = this.jobs.get(id);
    if (record === undefined) {
      throw new PiMeshError(ErrorCode.UnknownJob, `Unknown job: ${id}`);
    }
    if (record.state === "exited") return record;
    const existing = this.stopPromises.get(id);
    if (existing !== undefined) {
      await existing;
      return record;
    }

    record.state = "stopping";
    this.queues.delete(id);
    this.clearDeliveryTimer(id);
    this.closeLiveStreams(id);
    // Retire pending decisions and try one cancel while Pi's stdin is still
    // writable, before the handle is closed.
    this.decisions.retireJob(id, "stopped", true);
    const handle = this.handles.get(id);
    if (handle === undefined) return record;
    const close = Promise.resolve()
      .then(() => handle.close())
      .then(
        () => {
          record.stdioClosed = handle.stdioClosed;
        },
        (error: unknown) => {
          this.logger.error("Job close failed", { id, error: String(error) });
        },
      );
    let timedOut = false;
    // The BOUNDED promise is what gets stored. Storing the raw close() here is
    // the bug this replaced: every other caller reaches the handle through this
    // map, so an unbounded promise made the first stop() return on time while
    // leaving the second stop() - and shutdown() with it - waiting forever on a
    // handle that never settles. That is the same shape as M1's server.stop()
    // hang, and it is exactly the case stopTimeoutMs claims to cover.
    const bounded = boundBy(close, this.stopTimeoutMs, () => {
      timedOut = true;
    });
    this.stopPromises.set(id, bounded);
    await bounded;
    if (timedOut) {
      // A close that finishes after this bound still updates stdioClosed above.
      // Keeping the record in stopping is intentional: only the reporter's exit
      // event is evidence that the child terminated.
      this.logger.warn("Job close exceeded stop deadline", {
        id,
        pid: record.pid,
      });
    }
    return record;
  }

  async shutdown(): Promise<void> {
    for (const timer of this.deliveryTimers.values()) clearTimeout(timer);
    this.deliveryTimers.clear();
    await Promise.all(
      [...this.jobs.values()]
        .filter((record) => record.state !== "exited")
        .map((record) => this.stop(record.id)),
    );
    // Say so when this was not clean. Resolving silently would let "shutdown
    // finished" and "two children are still running" look identical to the
    // caller, and the DoD reads better than it deserves. The honest scope is
    // "no direct child": a descendant that inherited an fd survives regardless
    // (ADR 0008, Consequences).
    const survivors = [...this.jobs.values()]
      .filter((record) => record.state !== "exited")
      .map((record) => ({ id: record.id, pid: record.pid }));
    if (survivors.length > 0) {
      this.logger.warn("Jobs still running after shutdown", {
        jobs: survivors,
      });
    }
  }

  private markExited(
    record: JobRecord,
    status: { code: number | null; signal: string | null },
  ): void {
    record.state = "exited";
    this.queues.delete(record.id);
    record.exit = { code: status.code, signal: status.signal, at: this.now() };
    this.clearDeliveryTimer(record.id);
    this.closeLiveStreams(record.id);
    // Exit retires any pending decision; nothing can be written any more.
    this.decisions.retireJob(record.id, "exited", false);
    const handle = this.handles.get(record.id);
    if (handle !== undefined) record.stdioClosed = handle.stdioClosed;
  }

  private clearDeliveryTimer(id: string): void {
    const timer = this.deliveryTimers.get(id);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.deliveryTimers.delete(id);
    }
  }

  /**
   * Drop records for jobs that have already exited, so the table cannot grow
   * without bound over a long-lived agent.
   *
   * Consequence worth knowing: once a new job starts, a previously exited job
   * is gone and `stop()` on its id reports UnknownJob rather than "already
   * exited". M2-6's `process.stop` should decide whether that distinction
   * matters to a peer before relying on it.
   */
  /**
   * Drop the oldest exited records once the table is at its retention bound.
   *
   * Exited records are kept rather than dropped immediately, because
   * `process.stop` on a job that has already stopped must succeed rather than
   * reporting that a job the peer really did start never existed (AGENTS.md:
   * idempotent control commands). Eviction is oldest-first, and only ever of
   * records that have already exited, so it can never orphan a live child.
   *
   * An exited-but-unreported job is NOT evicted and NOT counted as finished:
   * the sole evidence that a child is gone is the spawner's exit report, and
   * treating a quiet handle as dead is how a live process gets forgotten.
   */
  private evictExited(): void {
    while (this.jobs.size >= this.maxRetainedJobs) {
      const oldest = [...this.jobs.values()].find(
        (record) => record.state === "exited",
      );
      if (oldest === undefined) return;
      this.jobs.delete(oldest.id);
      this.handles.delete(oldest.id);
      this.stopPromises.delete(oldest.id);
      this.retainedOutput.delete(oldest.id);
      this.retainedOutputBytes.delete(oldest.id);
      this.clearDeliveryTimer(oldest.id);
    }
  }
}

export function jobIdsIn(result: unknown): string[] {
  const ids: string[] = [];
  // The documented output of `process.spawn` is `{ job_id, pid, session_id }`
  // (docs/PROTOCOL.md, skill table). Accepting anything else - a `{ job: { id } }`
  // convention that no document declares - is how a DELIVERED spawn result goes
  // unacknowledged: the job is then reaped at its deadline while every test
  // still passes, because the disconnect test expects reaping. One shape, the
  // documented one, pinned by a test.
  const fromSkillOutput = (value: unknown): void => {
    const jobId = asObject(value)?.job_id;
    if (typeof jobId === "string" && jobId.length > 0) ids.push(jobId);
  };
  fromSkillOutput(result);
  // The unary path wraps a skill's output in an A2A message, so a real response
  // carries it at message.parts[].data.result rather than at the top level.
  const readMessage = (message: Record<string, unknown> | undefined): void => {
    const parts = message?.parts;
    if (!Array.isArray(parts)) return;
    for (const part of parts) {
      fromSkillOutput(asObject(asObject(part)?.data)?.result);
    }
  };
  readMessage(asObject(asObject(result)?.message));
  const task = asObject(asObject(result)?.task);
  readMessage(asObject(asObject(asObject(task)?.status)?.message));
  return [...new Set(ids)];
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Record<string, unknown>;
}
