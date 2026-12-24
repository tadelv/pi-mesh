// SPDX-License-Identifier: GPL-3.0-or-later

import { homedir } from "node:os";
import { join } from "node:path";
import { isIPv4, isIPv6 } from "node:net";
import {
  AgentSkillError,
  AgentUnreachableError,
  callAgent,
  type AgentTarget,
  type CallOptions,
} from "./client.js";
import { ControlStore } from "./db.js";

const MAX_POLICY_BYTES = 256 * 1024;
const MAX_ANSWER_TEXT_BYTES = 4096;
const DEFAULT_TIMEOUT_MS = 10_000;
const DECISION_METHODS = new Set(["select", "input", "confirm"]);
const DECISION_OUTCOMES = new Set([
  "answered",
  "cancelled",
  "expired",
  "aborted",
  "stopped",
  "exited",
  "overflow",
  "unsupported",
  "write_uncertain",
]);
const CONFIGURE_ACTIONS = new Set([
  "set_standing",
  "clear_standing",
  "set_override",
  "clear_override",
  "classify",
  "list",
]);
const CONFIGURE_KEYS = new Set([
  "action",
  "grant",
  "grant_id",
  "job_id",
  "override",
  "handle",
  "action_id",
]);

export type DecisionAnswer =
  | { kind: "choice"; value: string }
  | { kind: "text"; value: string }
  | { kind: "confirm"; value: boolean }
  | { kind: "cancel" };

export interface PendingDecisionView {
  handle: string;
  job_id: string;
  method: "select" | "input" | "confirm";
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  defaultValue?: string;
  created_at: string;
  expires_at: string;
  authority?: "owner" | "delegate";
  answerable: boolean;
}

export interface DecisionReceiptView {
  handle: string;
  job_id: string;
  outcome: string;
  actor: { kind: "control"; id: string } | null;
  authority: "owner" | "delegate" | null;
  grant_id: string | null;
  at: string;
  pi_acknowledged: false;
}

export interface DecisionsListResult {
  decisions: PendingDecisionView[];
  receipts: DecisionReceiptView[];
}

export interface DecisionsIO {
  stdout: { write(chunk: string): unknown };
  stderr: { write(chunk: string): unknown };
  store?: ControlStore;
  stdin?: AsyncIterable<string | Uint8Array> | string;
  fetch?: typeof globalThis.fetch;
}

const decisionsUsage =
  "Usage: pi-mesh-control-plane decisions <spawn|pending|answer|policy|overseer> --agent <id> [--tls]\n" +
  "\nCommands:\n" +
  "  spawn     Call process.spawn with interactive: true\n" +
  "  pending   List pending decisions and receipts from session.decisions\n" +
  "  answer    Answer one pending decision from session.decision.respond\n" +
  "  policy    Read session.decisions.configure input as JSON from stdin\n" +
  "  overseer  Observer client (default), or one delegated answer with --delegate\n" +
  "\nTarget flags:\n" +
  "  --agent <id>      Explicit paired agent id from the control store (required)\n" +
  "  --tls             Use actual TLS (required for a non-loopback target)\n" +
  "  --timeout-ms <n>  Per-request timeout in milliseconds\n" +
  "\nEvery command refuses a non-loopback target without --tls and rejects redirects.\n";

class CliError extends Error {
  constructor(
    readonly exitCode: number,
    message: string,
  ) {
    super(message);
    this.name = "CliError";
  }
}

interface FlagSpec {
  values: readonly string[];
  booleans: readonly string[];
}
interface ParsedArgs {
  values: Map<string, string>;
  flags: Set<string>;
}

function parseArgs(
  args: readonly string[],
  spec: FlagSpec,
  command: string,
): ParsedArgs {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (!arg.startsWith("--")) {
      throw new CliError(2, `unexpected argument for ${command}: ${arg}`);
    }
    const equals = arg.indexOf("=");
    const key = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
    if (spec.booleans.includes(key)) {
      if (equals !== -1) {
        throw new CliError(2, `--${key} takes no value`);
      }
      if (flags.has(key)) throw new CliError(2, `duplicate option: --${key}`);
      flags.add(key);
      continue;
    }
    if (!spec.values.includes(key)) {
      throw new CliError(2, `unknown option for ${command}: --${key}`);
    }
    if (values.has(key)) throw new CliError(2, `duplicate option: --${key}`);
    let value: string;
    if (equals !== -1) {
      value = arg.slice(equals + 1);
    } else {
      const next = args[index + 1];
      if (next === undefined || next.startsWith("--")) {
        throw new CliError(2, `--${key} requires a value`);
      }
      value = next;
      index += 1;
    }
    if (value.length === 0) {
      throw new CliError(2, `--${key} requires a non-empty value`);
    }
    values.set(key, value);
  }
  return { values, flags };
}

function requiredValue(
  values: Map<string, string>,
  key: string,
  command: string,
): string {
  const value = values.get(key);
  if (value === undefined || value.trim().length === 0) {
    throw new CliError(2, `${command} requires --${key}`);
  }
  return value;
}

function optionalNonBlank(
  values: Map<string, string>,
  key: string,
  command: string,
): string | undefined {
  const value = values.get(key);
  if (value === undefined) return undefined;
  if (value.trim().length === 0) {
    throw new CliError(2, `${command} --${key} must be non-blank`);
  }
  return value;
}

function timeoutMs(values: Map<string, string>): number {
  const raw = values.get("timeout-ms");
  if (raw === undefined) return DEFAULT_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0 || value > 300_000) {
    throw new CliError(
      2,
      "--timeout-ms must be a positive integer no larger than 300000",
    );
  }
  return value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonBlank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isLiteralLoopback(host: string): boolean {
  const normalized = host.toLowerCase();
  if (normalized === "::1") return true;
  if (normalized.startsWith("127.") && isIPv4(normalized)) return true;
  if (normalized.startsWith("::ffff:127.") && isIPv6(normalized)) return true;
  return false;
}

function openStore(io: DecisionsIO): {
  store: ControlStore;
  close(): void;
} {
  if (io.store !== undefined) {
    return { store: io.store, close: () => undefined };
  }
  const database =
    process.env.PI_MESH_DB ?? join(homedir(), ".pi-mesh", "control.db");
  const store = new ControlStore(database);
  return { store, close: () => store.close() };
}

interface ResolvedTarget {
  agentId: string;
  target: AgentTarget;
  options: CallOptions;
}

function resolveTarget(
  io: DecisionsIO,
  store: ControlStore,
  values: Map<string, string>,
  flags: Set<string>,
): ResolvedTarget {
  const agentId = requiredValue(values, "agent", "decisions");
  const tls = flags.has("tls");
  const agent = store.getAgent(agentId);
  if (agent === undefined) {
    throw new CliError(1, `unknown paired agent id: ${agentId}`);
  }
  if (!tls && !isLiteralLoopback(agent.host)) {
    throw new CliError(
      1,
      `refusing non-confidential target ${agent.host}:${agent.port}: use literal loopback or --tls`,
    );
  }
  return {
    agentId,
    target: {
      peerId: agent.peer_id,
      host: agent.host,
      port: agent.port,
      credential: agent.credential,
    },
    options: {
      controlId: store.controlId(),
      ...(io.fetch === undefined ? {} : { fetch: io.fetch }),
      timeoutMs: timeoutMs(values),
      tls,
      redirect: "error",
    },
  };
}

function malformed(skill: string): AgentUnreachableError {
  return new AgentUnreachableError(
    `Agent returned a malformed ${skill} result`,
  );
}

function validateDecision(value: unknown, skill: string): PendingDecisionView {
  if (!isPlainObject(value)) throw malformed(skill);
  if (
    !isNonBlank(value.handle) ||
    !isNonBlank(value.job_id) ||
    typeof value.method !== "string" ||
    !DECISION_METHODS.has(value.method) ||
    typeof value.title !== "string" ||
    typeof value.created_at !== "string" ||
    typeof value.expires_at !== "string" ||
    (value.authority !== undefined &&
      value.authority !== "owner" &&
      value.authority !== "delegate") ||
    typeof value.answerable !== "boolean"
  ) {
    throw malformed(skill);
  }
  for (const key of ["message", "placeholder", "defaultValue"] as const) {
    if (value[key] !== undefined && typeof value[key] !== "string") {
      throw malformed(skill);
    }
  }
  if (
    value.options !== undefined &&
    (!Array.isArray(value.options) ||
      !value.options.every((option) => typeof option === "string"))
  ) {
    throw malformed(skill);
  }
  return value as unknown as PendingDecisionView;
}

function validateReceipt(value: unknown, skill: string): DecisionReceiptView {
  if (!isPlainObject(value)) throw malformed(skill);
  if (
    !isNonBlank(value.handle) ||
    !isNonBlank(value.job_id) ||
    typeof value.outcome !== "string" ||
    !DECISION_OUTCOMES.has(value.outcome) ||
    (value.actor !== null &&
      (!isPlainObject(value.actor) ||
        value.actor.kind !== "control" ||
        typeof value.actor.id !== "string")) ||
    (value.authority !== null &&
      value.authority !== "owner" &&
      value.authority !== "delegate") ||
    (value.grant_id !== null && typeof value.grant_id !== "string") ||
    typeof value.at !== "string" ||
    value.pi_acknowledged !== false
  ) {
    throw malformed(skill);
  }
  return value as unknown as DecisionReceiptView;
}

function validateDecisionsResult(value: unknown): DecisionsListResult {
  const skill = "session.decisions";
  if (
    !isPlainObject(value) ||
    !Array.isArray(value.decisions) ||
    !Array.isArray(value.receipts)
  ) {
    throw malformed(skill);
  }
  return {
    decisions: value.decisions.map((item) => validateDecision(item, skill)),
    receipts: value.receipts.map((item) => validateReceipt(item, skill)),
  };
}

function validateRespondResult(value: unknown): DecisionReceiptView {
  const skill = "session.decision.respond";
  if (!isPlainObject(value)) throw malformed(skill);
  return validateReceipt(value.receipt, skill);
}

function validateConfigureResult(value: unknown): {
  standing: unknown[];
  overrides: unknown[];
  classified?: { handle: string; job_id: string; action_id: string };
} {
  const skill = "session.decisions.configure";
  if (
    !isPlainObject(value) ||
    !Array.isArray(value.standing) ||
    !Array.isArray(value.overrides)
  ) {
    throw malformed(skill);
  }
  if (value.classified !== undefined) {
    if (
      !isPlainObject(value.classified) ||
      !isNonBlank(value.classified.handle) ||
      !isNonBlank(value.classified.job_id) ||
      !isNonBlank(value.classified.action_id)
    ) {
      throw malformed(skill);
    }
  }
  return {
    standing: value.standing,
    overrides: value.overrides,
    ...(value.classified === undefined
      ? {}
      : {
          classified: value.classified as unknown as {
            handle: string;
            job_id: string;
            action_id: string;
          },
        }),
  };
}

function validateSpawnResult(value: unknown): {
  job_id: string;
  session_id: string;
  pid: number | null;
} {
  const skill = "process.spawn";
  if (
    !isPlainObject(value) ||
    typeof value.job_id !== "string" ||
    typeof value.session_id !== "string" ||
    (typeof value.pid !== "number" && value.pid !== null)
  ) {
    throw malformed(skill);
  }
  return {
    job_id: value.job_id,
    session_id: value.session_id,
    pid: value.pid,
  };
}

function parseTypedAnswer(raw: string): DecisionAnswer {
  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    throw new CliError(2, "--answer must be a JSON object with kind and value");
  }
  if (!isPlainObject(value)) {
    throw new CliError(2, "--answer must be a JSON object with kind and value");
  }
  for (const key of Object.keys(value)) {
    if (key !== "kind" && key !== "value") {
      throw new CliError(2, `answer rejects unexpected field: ${key}`);
    }
  }
  const kind = value.kind;
  if (kind === "cancel") {
    if ("value" in value) {
      throw new CliError(2, "cancel answer takes no value");
    }
    return { kind: "cancel" };
  }
  if (kind === "confirm") {
    if (typeof value.value !== "boolean") {
      throw new CliError(2, "confirm answer requires a boolean value");
    }
    return { kind: "confirm", value: value.value };
  }
  if (kind === "choice") {
    if (typeof value.value !== "string") {
      throw new CliError(2, "choice answer requires a string value");
    }
    return { kind: "choice", value: value.value };
  }
  if (kind === "text") {
    if (typeof value.value !== "string") {
      throw new CliError(2, "text answer requires a string value");
    }
    if (Buffer.byteLength(value.value, "utf8") > MAX_ANSWER_TEXT_BYTES) {
      throw new CliError(
        2,
        `text answer exceeds ${MAX_ANSWER_TEXT_BYTES} UTF-8 bytes`,
      );
    }
    return { kind: "text", value: value.value };
  }
  throw new CliError(2, "answer kind must be choice, text, confirm or cancel");
}

function answerMethodMismatch(
  decision: PendingDecisionView,
  answer: DecisionAnswer,
): string | undefined {
  if (answer.kind === "cancel") return undefined;
  if (decision.method === "select") {
    if (answer.kind !== "choice") {
      return "select decision requires { kind: 'choice', value }";
    }
    if (!(decision.options ?? []).includes(answer.value)) {
      return "choice answer is not an exact advertised option";
    }
    return undefined;
  }
  if (decision.method === "input") {
    return answer.kind === "text"
      ? undefined
      : "input decision requires { kind: 'text', value }";
  }
  return answer.kind === "confirm"
    ? undefined
    : "confirm decision requires { kind: 'confirm', value: boolean }";
}

function parsePolicyInput(text: string): Record<string, unknown> {
  if (text.trim().length === 0) {
    throw new CliError(2, "policy expects a JSON object on stdin");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_POLICY_BYTES) {
    throw new CliError(2, `policy stdin exceeds ${MAX_POLICY_BYTES} bytes`);
  }
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new CliError(2, "policy stdin is not valid JSON");
  }
  if (!isPlainObject(value)) {
    throw new CliError(2, "policy stdin must be a JSON object");
  }
  for (const key of Object.keys(value)) {
    if (!CONFIGURE_KEYS.has(key)) {
      throw new CliError(2, `policy rejects field: ${key}`);
    }
  }
  if (
    typeof value.action !== "string" ||
    !CONFIGURE_ACTIONS.has(value.action)
  ) {
    throw new CliError(
      2,
      "policy action must be set_standing, clear_standing, set_override, clear_override, classify or list",
    );
  }
  if (value.action === "set_standing" && !isPlainObject(value.grant)) {
    throw new CliError(2, "set_standing requires a grant object");
  }
  if (value.action === "clear_standing" && !isNonBlank(value.grant_id)) {
    throw new CliError(2, "clear_standing requires a non-blank grant_id");
  }
  if (
    value.action === "set_override" &&
    (!isNonBlank(value.job_id) || !isPlainObject(value.override))
  ) {
    throw new CliError(
      2,
      "set_override requires a non-blank job_id and an override object",
    );
  }
  if (value.action === "clear_override" && !isNonBlank(value.job_id)) {
    throw new CliError(2, "clear_override requires a non-blank job_id");
  }
  if (
    value.action === "classify" &&
    (!isNonBlank(value.handle) ||
      !isNonBlank(value.action_id) ||
      Buffer.byteLength(value.action_id, "utf8") > 128)
  ) {
    throw new CliError(
      2,
      "classify requires a non-blank handle and an action_id of at most 128 UTF-8 bytes",
    );
  }
  if (
    value.action === "classify" &&
    value.job_id !== undefined &&
    !isNonBlank(value.job_id)
  ) {
    throw new CliError(2, "classify job_id must be non-blank when supplied");
  }
  return value;
}

async function readStdin(input: DecisionsIO["stdin"]): Promise<string> {
  if (typeof input === "string") return input;
  const stream = input ?? process.stdin;
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of stream) {
    const buffer =
      typeof chunk === "string"
        ? Buffer.from(chunk, "utf8")
        : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_POLICY_BYTES) {
      throw new CliError(2, `policy stdin exceeds ${MAX_POLICY_BYTES} bytes`);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function writeJson(io: DecisionsIO, value: unknown): void {
  io.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
}

function isAuthorizationRefusal(error: unknown): error is AgentSkillError {
  return (
    error instanceof AgentSkillError &&
    (error.code === -32100 || error.code === -32102)
  );
}

/**
 * Reconcile an ambiguous submission (lost or invalid acknowledgement) with ONE
 * read-only receipt lookup on the SAME target. Never replays the write and
 * never infers a winner from the pending list: only a receipt for this exact
 * handle (and job, when known) establishes an outcome.
 */
async function reconcileLostAck(
  resolved: ResolvedTarget,
  handle: string,
  jobId: string | undefined,
): Promise<{ receipt?: DecisionReceiptView; failure?: string }> {
  try {
    const listed = validateDecisionsResult(
      await callAgent<unknown>(
        resolved.target,
        "session.decisions",
        jobId === undefined ? {} : { job_id: jobId },
        resolved.options,
      ),
    );
    const match = listed.receipts.find(
      (item) =>
        item.handle === handle &&
        (jobId === undefined || item.job_id === jobId),
    );
    if (match === undefined) {
      return {
        failure:
          "no receipt for this handle exists on the agent; the single write's outcome cannot be established",
      };
    }
    return { receipt: match };
  } catch (error) {
    return {
      failure: `receipt reconciliation failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

const LOST_ACK_NOTE =
  "the submission's acknowledgement was lost; this receipt was read back from the agent without replaying the write";
const UNKNOWN_ACK_NOTE =
  "the submission's acknowledgement was lost and the outcome could not be established; the write was not retried and no winner is inferred";

export async function runDecisions(
  argv: string[],
  io: DecisionsIO,
): Promise<number> {
  const command = argv[0];
  if (command === undefined || command === "help") {
    io.stdout.write(decisionsUsage);
    return 0;
  }
  try {
    switch (command) {
      case "spawn":
        return await spawnDecision(argv.slice(1), io);
      case "pending":
        return await pendingDecision(argv.slice(1), io);
      case "answer":
        return await answerDecision(argv.slice(1), io);
      case "policy":
        return await policyDecision(argv.slice(1), io);
      case "overseer":
        return await overseerDecision(argv.slice(1), io);
      default:
        io.stderr.write(decisionsUsage);
        return 2;
    }
  } catch (error) {
    if (error instanceof CliError) {
      io.stderr.write(`${error.message}\n`);
      return error.exitCode;
    }
    if (error instanceof AgentSkillError) {
      io.stderr.write(
        `${JSON.stringify({
          error: "agent_refusal",
          code: error.code,
          message: error.message,
        })}\n`,
      );
      return 1;
    }
    if (error instanceof AgentUnreachableError) {
      io.stderr.write(
        `${JSON.stringify({
          error: "agent_unreachable",
          message: error.message,
        })}\n`,
      );
      return 1;
    }
    const message = error instanceof Error ? error.message : String(error);
    io.stderr.write(`${JSON.stringify({ error: "cli_error", message })}\n`);
    return 1;
  }
}

async function spawnDecision(args: string[], io: DecisionsIO): Promise<number> {
  const parsed = parseArgs(
    args,
    {
      values: [
        "agent",
        "project",
        "prompt",
        "cwd",
        "model-provider",
        "model-id",
        "timeout-ms",
      ],
      booleans: ["tls"],
    },
    "decisions spawn",
  );
  const project = requiredValue(parsed.values, "project", "decisions spawn");
  const prompt = requiredValue(parsed.values, "prompt", "decisions spawn");
  const cwd = optionalNonBlank(parsed.values, "cwd", "decisions spawn");
  const provider = parsed.values.get("model-provider");
  const modelId = parsed.values.get("model-id");
  if ((provider === undefined) !== (modelId === undefined)) {
    throw new CliError(
      2,
      "decisions spawn requires both --model-provider and --model-id",
    );
  }
  requiredValue(parsed.values, "agent", "decisions spawn");
  const input: Record<string, unknown> = {
    project,
    prompt,
    interactive: true,
  };
  if (cwd !== undefined) input.cwd = cwd;
  if (provider !== undefined && modelId !== undefined) {
    input.model = { provider, model_id: modelId };
  }
  const opened = openStore(io);
  try {
    const resolved = resolveTarget(
      io,
      opened.store,
      parsed.values,
      parsed.flags,
    );
    const result = await callAgent<unknown>(
      resolved.target,
      "process.spawn",
      input,
      resolved.options,
    );
    writeJson(io, {
      status: "spawned",
      agent_id: resolved.agentId,
      ...validateSpawnResult(result),
    });
    return 0;
  } finally {
    opened.close();
  }
}

async function pendingDecision(
  args: string[],
  io: DecisionsIO,
): Promise<number> {
  const parsed = parseArgs(
    args,
    { values: ["agent", "job", "timeout-ms"], booleans: ["tls"] },
    "decisions pending",
  );
  const job = optionalNonBlank(parsed.values, "job", "decisions pending");
  requiredValue(parsed.values, "agent", "decisions pending");
  const opened = openStore(io);
  try {
    const resolved = resolveTarget(
      io,
      opened.store,
      parsed.values,
      parsed.flags,
    );
    const result = validateDecisionsResult(
      await callAgent<unknown>(
        resolved.target,
        "session.decisions",
        job === undefined ? {} : { job_id: job },
        resolved.options,
      ),
    );
    writeJson(io, {
      status: "pending",
      agent_id: resolved.agentId,
      decisions: result.decisions,
      receipts: result.receipts,
    });
    return 0;
  } finally {
    opened.close();
  }
}

async function answerDecision(
  args: string[],
  io: DecisionsIO,
): Promise<number> {
  const parsed = parseArgs(
    args,
    {
      values: ["agent", "handle", "job", "answer", "timeout-ms"],
      booleans: ["tls"],
    },
    "decisions answer",
  );
  const handle = requiredValue(parsed.values, "handle", "decisions answer");
  const answer = parseTypedAnswer(
    requiredValue(parsed.values, "answer", "decisions answer"),
  );
  const job = optionalNonBlank(parsed.values, "job", "decisions answer");
  requiredValue(parsed.values, "agent", "decisions answer");
  const opened = openStore(io);
  try {
    const resolved = resolveTarget(
      io,
      opened.store,
      parsed.values,
      parsed.flags,
    );
    let receipt: DecisionReceiptView;
    try {
      receipt = validateRespondResult(
        await callAgent<unknown>(
          resolved.target,
          "session.decision.respond",
          {
            handle,
            answer,
            ...(job === undefined ? {} : { job_id: job }),
          },
          resolved.options,
        ),
      );
    } catch (error) {
      if (!(error instanceof AgentUnreachableError)) throw error;
      const reconciled = await reconcileLostAck(resolved, handle, job);
      if (reconciled.receipt !== undefined) {
        const unknownWrite = reconciled.receipt.outcome === "write_uncertain";
        writeJson(io, {
          status: unknownWrite ? "unknown_write" : "resolved",
          agent_id: resolved.agentId,
          receipt: reconciled.receipt,
          reconciled: true,
          note: LOST_ACK_NOTE,
        });
        return unknownWrite ? 4 : 0;
      }
      writeJson(io, {
        status: "unknown_write",
        agent_id: resolved.agentId,
        handle,
        ...(job === undefined ? {} : { job_id: job }),
        reason: reconciled.failure,
        note: UNKNOWN_ACK_NOTE,
      });
      return 4;
    }
    const unknownWrite = receipt.outcome === "write_uncertain";
    writeJson(io, {
      status: unknownWrite ? "unknown_write" : "resolved",
      agent_id: resolved.agentId,
      receipt,
    });
    return unknownWrite ? 4 : 0;
  } finally {
    opened.close();
  }
}

async function policyDecision(
  args: string[],
  io: DecisionsIO,
): Promise<number> {
  const parsed = parseArgs(
    args,
    { values: ["agent", "timeout-ms"], booleans: ["tls"] },
    "decisions policy",
  );
  requiredValue(parsed.values, "agent", "decisions policy");
  const input = parsePolicyInput(await readStdin(io.stdin));
  const opened = openStore(io);
  try {
    const resolved = resolveTarget(
      io,
      opened.store,
      parsed.values,
      parsed.flags,
    );
    const result = validateConfigureResult(
      await callAgent<unknown>(
        resolved.target,
        "session.decisions.configure",
        input,
        resolved.options,
      ),
    );
    writeJson(io, {
      status: "configured",
      agent_id: resolved.agentId,
      standing: result.standing,
      overrides: result.overrides,
      ...(result.classified === undefined
        ? {}
        : { classified: result.classified }),
    });
    return 0;
  } finally {
    opened.close();
  }
}

async function overseerDecision(
  args: string[],
  io: DecisionsIO,
): Promise<number> {
  const parsed = parseArgs(
    args,
    {
      values: ["agent", "job", "handle", "answer", "timeout-ms"],
      booleans: ["tls", "delegate"],
    },
    "decisions overseer",
  );
  const delegate = parsed.flags.has("delegate");
  const job = optionalNonBlank(parsed.values, "job", "decisions overseer");
  const rawHandle = parsed.values.get("handle");
  const rawAnswer = parsed.values.get("answer");
  if (!delegate) {
    if (rawHandle !== undefined || rawAnswer !== undefined) {
      throw new CliError(
        2,
        "overseer observes by default; answer requires --delegate with --handle, --job and --answer",
      );
    }
    requiredValue(parsed.values, "agent", "decisions overseer");
    const opened = openStore(io);
    try {
      const resolved = resolveTarget(
        io,
        opened.store,
        parsed.values,
        parsed.flags,
      );
      const result = validateDecisionsResult(
        await callAgent<unknown>(
          resolved.target,
          "session.decisions",
          job === undefined ? {} : { job_id: job },
          resolved.options,
        ),
      );
      const escalations = result.decisions.filter(
        (decision) => decision.answerable !== true,
      );
      writeJson(io, {
        status: "observing",
        delegation: "observer",
        agent_id: resolved.agentId,
        decisions: result.decisions,
        receipts: result.receipts,
        escalations,
      });
      return 0;
    } finally {
      opened.close();
    }
  }
  const handle = requiredValue(parsed.values, "handle", "overseer --delegate");
  const delegateJob = requiredValue(
    parsed.values,
    "job",
    "overseer --delegate",
  );
  const answer = parseTypedAnswer(
    requiredValue(parsed.values, "answer", "overseer --delegate"),
  );
  const opened = openStore(io);
  try {
    const resolved = resolveTarget(
      io,
      opened.store,
      parsed.values,
      parsed.flags,
    );
    let listed: DecisionsListResult;
    try {
      listed = validateDecisionsResult(
        await callAgent<unknown>(
          resolved.target,
          "session.decisions",
          { job_id: delegateJob },
          resolved.options,
        ),
      );
    } catch (error) {
      if (isAuthorizationRefusal(error)) {
        writeJson(io, {
          status: "escalated",
          agent_id: resolved.agentId,
          code: error.code,
          reason: error.message,
          decisions: [],
          receipts: [],
        });
        return 3;
      }
      throw error;
    }
    const decision = listed.decisions.find(
      (item) => item.handle === handle && item.job_id === delegateJob,
    );
    if (decision === undefined) {
      writeJson(io, {
        status: "escalated",
        agent_id: resolved.agentId,
        reason:
          "no pending decision matches the supplied handle and job; nothing was sent",
        decisions: listed.decisions,
        receipts: listed.receipts,
      });
      return 3;
    }
    if (decision.authority !== "delegate") {
      writeJson(io, {
        status: "escalated",
        agent_id: resolved.agentId,
        reason:
          decision.authority === "owner"
            ? "decision belongs to the owner; delegated answering is refused and owner review is required"
            : "pending decision did not state a delegate authority; owner review is required",
        decision,
        decisions: listed.decisions,
        receipts: listed.receipts,
      });
      return 3;
    }
    if (decision.answerable !== true) {
      writeJson(io, {
        status: "escalated",
        agent_id: resolved.agentId,
        reason:
          "decision is not delegated as answerable; owner review is required",
        decision,
        decisions: listed.decisions,
        receipts: listed.receipts,
      });
      return 3;
    }
    const mismatch = answerMethodMismatch(decision, answer);
    if (mismatch !== undefined) {
      writeJson(io, {
        status: "escalated",
        agent_id: resolved.agentId,
        reason: mismatch,
        decision,
        decisions: listed.decisions,
        receipts: listed.receipts,
      });
      return 3;
    }
    let receipt: DecisionReceiptView;
    try {
      receipt = validateRespondResult(
        await callAgent<unknown>(
          resolved.target,
          "session.decision.respond",
          { handle, answer, job_id: delegateJob },
          resolved.options,
        ),
      );
    } catch (error) {
      if (isAuthorizationRefusal(error)) {
        writeJson(io, {
          status: "escalated",
          agent_id: resolved.agentId,
          code: error.code,
          reason: error.message,
          decision,
          decisions: listed.decisions,
          receipts: listed.receipts,
        });
        return 3;
      }
      if (!(error instanceof AgentUnreachableError)) throw error;
      const reconciled = await reconcileLostAck(resolved, handle, delegateJob);
      if (reconciled.receipt !== undefined) {
        const unknownWrite = reconciled.receipt.outcome === "write_uncertain";
        writeJson(io, {
          status: unknownWrite ? "unknown_write" : "resolved",
          agent_id: resolved.agentId,
          receipt: reconciled.receipt,
          reconciled: true,
          note: LOST_ACK_NOTE,
        });
        return unknownWrite ? 4 : 0;
      }
      writeJson(io, {
        status: "unknown_write",
        agent_id: resolved.agentId,
        handle,
        job_id: delegateJob,
        reason: reconciled.failure,
        note: UNKNOWN_ACK_NOTE,
      });
      return 4;
    }
    if (receipt.outcome === "write_uncertain") {
      writeJson(io, {
        status: "unknown_write",
        agent_id: resolved.agentId,
        receipt,
        note: "the single write may or may not have reached Pi; do not replay; reconcile the receipt",
      });
      return 4;
    }
    writeJson(io, {
      status: "resolved",
      agent_id: resolved.agentId,
      receipt,
    });
    return 0;
  } finally {
    opened.close();
  }
}
