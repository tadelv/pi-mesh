// SPDX-License-Identifier: GPL-3.0-or-later
// Server-only Pi Pocket external-session provider: one job or explicit nodes.
//
// This module is loaded by the Pocket server, never by a browser. Credentials
// stay in this process and are never returned by any method. All mesh access
// uses the existing authenticated built clients from the pi-mesh checkout:
//   - packages/control-plane/dist/client.js  (callAgent / streamAgent)
//   - packages/agent/dist/control-credentials.js

import { createHash } from "node:crypto";
import { isAbsolute, join, relative, resolve } from "node:path";
import { userInfo } from "node:os";
import { isIP } from "node:net";
import { withLedger } from "./lifecycle.mjs";
import {
  AgentSkillError,
  AgentUnreachableError,
  callAgent,
  streamAgent,
} from "../../packages/control-plane/dist/client.js";
import { loadControlCredentials } from "../../packages/agent/dist/control-credentials.js";

if (
  typeof process === "undefined" ||
  process.release?.name !== "node" ||
  process.versions?.node === undefined
) {
  throw new Error("mesh Pocket provider is server-only");
}

/** Bounds on history. Durable entries are never rewritten, only bounded here. */
const HISTORY_MAX_MESSAGES = 200;
const HISTORY_MAX_TEXT_CHARS = 4_000;
const MAX_STEER_TEXT_BYTES = 4_096;
const MAX_ID_CHARS = 256;
const NODE_LIST_CONCURRENCY = 4;
const NODE_LIST_TIMEOUT_MS = 1_000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class ProviderError extends Error {
  constructor(message) {
    super(message);
    this.name = "PocketMeshProviderError";
  }
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function required(env, name) {
  const value = env[name];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ProviderError(`${name} is required (no discovery or default)`);
  }
  return value.trim();
}

function literalIdentifier(value, name) {
  if (value.length > MAX_ID_CHARS || /[\u0000-\u001f\u007f\s]/.test(value)) {
    throw new ProviderError(`${name} is not a valid pinned identifier`);
  }
  return value;
}

function pinnedLoopbackHost(value) {
  const host =
    value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value;
  if (isIP(host) === 4 && host.startsWith("127.")) return host;
  if (isIP(host) === 6 && host === "::1") return host;
  throw new ProviderError(
    "POCKET_MESH_HOST must be a literal loopback IP (127.x.x.x or ::1); hostnames, discovery and non-loopback addresses are refused",
  );
}

function pinnedPort(value) {
  if (!/^[1-9][0-9]{0,4}$/.test(value)) {
    throw new ProviderError("POCKET_MESH_PORT must be a literal integer port");
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new ProviderError("POCKET_MESH_PORT must be between 1 and 65535");
  }
  return port;
}

function isInsideOrEqual(parent, child) {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/**
 * Resolve the isolated test HOME auth path. A production `HOME` is refused:
 * this adapter requires an explicit isolated HOME (or POCKET_MESH_HOME) so a
 * test session can never sign with the operator's production credentials.
 */
function isolatedAuthPath(env) {
  let productionHome;
  try {
    productionHome = resolve(userInfo().homedir);
  } catch {
    productionHome = undefined;
  }

  const explicitCredentials = env.POCKET_MESH_CONTROL_CREDENTIALS?.trim();
  if (explicitCredentials && explicitCredentials.length > 0) {
    if (!isAbsolute(explicitCredentials)) {
      throw new ProviderError(
        "POCKET_MESH_CONTROL_CREDENTIALS must be an absolute path",
      );
    }
    const credentials = resolve(explicitCredentials);
    if (
      productionHome !== undefined &&
      isInsideOrEqual(productionHome, credentials)
    ) {
      throw new ProviderError(
        "refusing production HOME credentials; use an isolated test HOME",
      );
    }
    return credentials;
  }

  const explicitHome = env.POCKET_MESH_HOME?.trim();
  const home =
    explicitHome && explicitHome.length > 0
      ? explicitHome
      : env.HOME?.trim() && env.HOME.trim().length > 0
        ? env.HOME.trim()
        : undefined;
  if (home === undefined) {
    throw new ProviderError(
      "an isolated test HOME is required (set POCKET_MESH_HOME or an isolated HOME); production defaults are refused",
    );
  }
  if (!isAbsolute(home)) {
    throw new ProviderError("POCKET_MESH_HOME must be an absolute path");
  }
  const resolvedHome = resolve(home);
  if (
    productionHome !== undefined &&
    isInsideOrEqual(productionHome, resolvedHome)
  ) {
    throw new ProviderError(
      "refusing production HOME credentials; use an isolated test HOME",
    );
  }
  return join(resolvedHome, ".pi-mesh", "control-credentials.json");
}

async function selectControlCredential(env, authPath) {
  let entries;
  try {
    entries = await loadControlCredentials({ path: authPath });
  } catch {
    // File and JSON errors can include the path or credential contents.
    throw new ProviderError("unable to load isolated control credentials");
  }
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new ProviderError(
      "no paired control credential in isolated test HOME",
    );
  }
  const wanted = env.POCKET_MESH_CONTROL_ID?.trim();
  if (wanted && wanted.length > 0) {
    const selected = entries.filter((entry) => entry.controlId === wanted);
    if (selected.length !== 1) {
      throw new ProviderError(
        "POCKET_MESH_CONTROL_ID does not select exactly one isolated credential",
      );
    }
    return selected[0];
  }
  if (entries.length !== 1) {
    throw new ProviderError(
      "isolated test HOME has multiple control credentials; set POCKET_MESH_CONTROL_ID to select exactly one",
    );
  }
  return entries[0];
}

async function readConfig(env = process.env) {
  const host = pinnedLoopbackHost(required(env, "POCKET_MESH_HOST"));
  const port = pinnedPort(required(env, "POCKET_MESH_PORT"));
  const peerId = literalIdentifier(
    required(env, "POCKET_MESH_PEER_ID"),
    "POCKET_MESH_PEER_ID",
  );
  const jobId = literalIdentifier(
    required(env, "POCKET_MESH_JOB_ID"),
    "POCKET_MESH_JOB_ID",
  );
  const sessionId = literalIdentifier(
    required(env, "POCKET_MESH_SESSION_ID"),
    "POCKET_MESH_SESSION_ID",
  );
  if (!UUID_PATTERN.test(sessionId)) {
    throw new ProviderError("POCKET_MESH_SESSION_ID must be a plain UUID");
  }
  const authPath = isolatedAuthPath(env);
  const credential = await selectControlCredential(env, authPath);
  return Object.freeze({
    host,
    port,
    peerId,
    jobId,
    sessionId,
    controlId: credential.controlId,
    credential: credential.credential,
  });
}

// Stable across Pocket restarts. These are lookup keys, never grants: resolve
// each id against a fresh signed listing on the one configured node it names.
function digest(parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

function workspaceNodes() {
  let nodes;
  try {
    nodes = JSON.parse(process.env.POCKET_MESH_NODES);
  } catch {
    throw new ProviderError(
      "POCKET_MESH_NODES requires an explicit JSON array",
    );
  }
  if (!Array.isArray(nodes) || !nodes.length)
    throw new ProviderError("POCKET_MESH_NODES must be a non-empty array");
  const ids = new Set();
  return nodes.map((node) => {
    if (!isObject(node) || !Number.isInteger(node.port))
      throw new ProviderError(
        "POCKET_MESH_NODES requires a numeric port per node",
      );
    const peerId = literalIdentifier(required(node, "id"), "id");
    const controlId = literalIdentifier(
      required(node, "controlId"),
      "controlId",
    );
    if (ids.has(peerId)) throw new ProviderError("duplicate mesh node id");
    ids.add(peerId);
    return {
      peerId,
      controlId,
      scope: digest([peerId, controlId]),
      name: required(node, "name"),
      host: pinnedLoopbackHost(required(node, "host")),
      port: pinnedPort(String(node.port)),
      authPath: isolatedAuthPath({
        POCKET_MESH_CONTROL_CREDENTIALS: required(node, "credentialsPath"),
      }),
    };
  });
}

async function nodeConfig(node) {
  if (!node) throw new ProviderError("unknown mesh node or conversation id");
  const { credential } = await selectControlCredential(
    { POCKET_MESH_CONTROL_ID: node.controlId },
    node.authPath,
  );
  return { ...node, credential };
}

function selectedNode(id) {
  return nodeConfig(workspaceNodes().find((node) => node.peerId === id));
}

function conversationId(config, job) {
  return config.scope + digest([config.scope, job.job_id, job.session_id]);
}

function targetOf(config) {
  return {
    peerId: config.peerId,
    host: config.host,
    port: config.port,
    credential: config.credential,
  };
}

function callOptions(config) {
  // Never forward signed requests or sensitive answers off the pinned origin.
  return {
    controlId: config.controlId,
    redirect: "error",
    // streamAgent uses the provided fetch but does not pass redirect through.
    fetch: (url, init) => fetch(url, { ...init, redirect: "error" }),
  };
}

function assertConversationId(id, config) {
  if (typeof id !== "string" || id !== config.sessionId) {
    throw new ProviderError(
      "conversation id does not match the one pinned mesh session",
    );
  }
}

/**
 * Validate exact live job-session authority from the agent's own process.list.
 * No fallback: the configured job must be listed, bound to the pinned session,
 * running, and the sole running job claiming that session.
 */
async function listJobs(config) {
  const options = callOptions(config);
  // A local SSH forward can accept the connection but never return a reply.
  if (config.scope) options.timeoutMs = NODE_LIST_TIMEOUT_MS;
  const result = await callAgent(targetOf(config), "process.list", {}, options);
  if (!isObject(result) || !Array.isArray(result.jobs)) {
    throw new ProviderError("process.list returned a malformed job listing");
  }
  return result.jobs;
}

function uniqueRunningJob(jobs, job) {
  return (
    jobs.filter(
      (candidate) =>
        candidate?.state === "running" &&
        candidate.session_id === job.session_id,
    ).length === 1
  );
}

function verifyLiveJob(config, jobs) {
  const exact = jobs.filter(
    (job) => isObject(job) && job.job_id === config.jobId,
  );
  if (exact.length === 0) {
    throw new ProviderError(
      "pinned job is not listed by the authenticated agent (missing or not visible to this control credential)",
    );
  }
  if (exact.length > 1) {
    throw new ProviderError(
      "process.list listed the pinned job more than once",
    );
  }
  const job = exact[0];
  if (job.session_id !== config.sessionId) {
    throw new ProviderError(
      "pinned job is bound to a different session than POCKET_MESH_SESSION_ID",
    );
  }
  if (job.state !== "running") {
    throw new ProviderError(
      `pinned job is not running (state: ${String(job.state)})`,
    );
  }
  if (!uniqueRunningJob(jobs, job)) {
    throw new ProviderError(
      "pinned session is claimed by a different or ambiguous running job",
    );
  }
  return job;
}

function addressable(job) {
  return (
    isObject(job) &&
    typeof job.job_id === "string" &&
    job.job_id.length > 0 &&
    typeof job.session_id === "string" &&
    UUID_PATTERN.test(job.session_id)
  );
}

function lifecycleEnabled() {
  return (
    process.env.POCKET_MESH_NODES !== undefined &&
    process.env.POCKET_MESH_LIFECYCLE_DIR !== undefined
  );
}

function conversationNode(id) {
  return nodeConfig(
    workspaceNodes().find(
      (n) => typeof id === "string" && id.startsWith(n.scope),
    ),
  );
}

async function liveConfig(id) {
  if (lifecycleEnabled())
    return withConversation(id, ({ config, live }) => {
      if (!live) throw new ProviderError("pinned job is not running");
      return config;
    });
  if (process.env.POCKET_MESH_NODES === undefined) {
    const config = await readConfig();
    assertConversationId(id, config);
    verifyLiveJob(config, await listJobs(config));
    return config;
  }
  const node = await conversationNode(id);
  const jobs = await listJobs(node);
  const job = jobs.find(
    (j) => addressable(j) && conversationId(node, j) === id,
  );
  if (!job) throw new ProviderError("unknown mesh conversation id");
  const config = { ...node, jobId: job.job_id, sessionId: job.session_id };
  verifyLiveJob(config, jobs);
  return config;
}

function sessionInfo(config, job) {
  const cwd = job.cwd;
  if (typeof cwd !== "string" || !cwd.length)
    throw new ProviderError("pinned job has no reported cwd");
  const title =
    typeof job.project === "string" && job.project.trim() ? job.project : cwd;
  if (!config.scope) return { id: config.sessionId, title, cwd };
  return {
    id: conversationId(config, job),
    title: `${config.name}: ${title}`,
    cwd,
  };
}

// Persist an allow-list, not a process.list row: project is arbitrary text.
function validRecord(row) {
  return (
    addressable(row) &&
    Object.keys(row).length === 4 &&
    typeof row.archived === "boolean" &&
    typeof row.cwd === "string" &&
    absolutePath(row.cwd) === row.cwd &&
    literalIdentifier(row.job_id, "job id") === row.job_id
  );
}

// Only unambiguous live observations can create or replace a record. Retained
// exited jobs and session.list never seed the ledger. A successful empty job
// inventory (e.g. after a daemon restart) leaves the last observed id intact.
async function observeJobs(jobs, records, save) {
  const blocked = new Set();
  const active = new Map();
  const byJob = new Map();
  for (const job of jobs) {
    if (!isObject(job) || typeof job.job_id !== "string")
      throw new ProviderError("invalid process.list job");
    const duplicate = byJob.get(job.job_id);
    if (duplicate) {
      blocked.add(duplicate.session_id);
      blocked.add(job.session_id);
    }
    byJob.set(job.job_id, job);
    if (job.state === "exited" || job.session_id === null) continue;
    if (
      job.state !== "running" ||
      !addressable(job) ||
      active.has(job.session_id)
    )
      blocked.add(job.session_id);
    active.set(job.session_id, job);
  }
  for (const record of records.values()) {
    const exact = byJob.get(record.job_id);
    if (
      exact &&
      (exact.session_id !== record.session_id || exact.cwd !== record.cwd)
    ) {
      blocked.add(record.session_id);
      blocked.add(exact.session_id);
    }
  }
  let changed = false;
  for (const [session_id, job] of active) {
    const previous = records.get(session_id);
    if (previous && previous.cwd !== job.cwd) blocked.add(session_id);
    if (blocked.has(session_id) || previous?.job_id === job.job_id) continue;
    const record = {
      session_id,
      job_id: job.job_id,
      cwd: job.cwd,
      archived: previous?.archived ?? false,
    };
    if (!validRecord(record))
      throw new ProviderError("invalid lifecycle job metadata");
    records.set(session_id, record);
    changed = true;
  }
  if (changed) await save();
  return [...records.values()]
    .filter((r) => !blocked.has(r.session_id))
    .map((record) => ({ record, live: active.get(record.session_id) }));
}

async function withConversation(id, action) {
  if (!lifecycleEnabled())
    throw new ProviderError(
      "lifecycle requires POCKET_MESH_NODES and POCKET_MESH_LIFECYCLE_DIR",
    );
  const node = await conversationNode(id);
  return withLedger(node.scope, validRecord, async (records, save) => {
    const jobs = await listJobs(node);
    const rows = await observeJobs(jobs, records, save);
    const row = rows.find(({ record }) => conversationId(node, record) === id);
    if (!row)
      throw new ProviderError(
        "unknown, replaced or ambiguous mesh conversation id",
      );
    const config = {
      ...node,
      jobId: row.record.job_id,
      sessionId: row.record.session_id,
    };
    return action({ config, ...row, records, save, jobs });
  });
}

// session.read can pick the first of duplicate files. Check the header id and
// cwd before exposing stopped history or offering a resume. Keep no names.
async function savedSessions(config) {
  const result = await callAgent(
    targetOf(config),
    "session.list",
    {},
    { ...callOptions(config), timeoutMs: NODE_LIST_TIMEOUT_MS },
  );
  if (!Array.isArray(result?.sessions))
    throw new ProviderError("malformed session.list");
  const files = new Map();
  for (const session of result.sessions) {
    if (typeof session?.id !== "string" || typeof session.project !== "string")
      throw new ProviderError("malformed session summary");
    files.set(session.id, files.has(session.id) ? null : session.project);
  }
  return files;
}

// A header (or settings alone) also appears in session.list. Only read an
// observed, stopped session after matching its saved identity and cwd.
async function canResume(config, record, files) {
  if (files.get(record.session_id) !== record.cwd) return false;
  const entries = await durableEntries(
    { ...config, sessionId: record.session_id },
    NODE_LIST_TIMEOUT_MS,
  );
  return entries.some(
    (entry) =>
      entry?.type === "message" &&
      ["user", "assistant"].includes(entry.data?.message?.role),
  );
}

function lifecycleInfo(config, { record, live }, resumable = false) {
  return {
    ...sessionInfo(config, live ?? record),
    archived: record.archived,
    state: live ? "running" : "stopped",
    resumable,
  };
}

async function nodeSessions(node, includeStopped) {
  const config = await nodeConfig(node);
  if (lifecycleEnabled())
    return withLedger(config.scope, validRecord, async (records, save) => {
      const rows = await observeJobs(await listJobs(config), records, save);
      if (!includeStopped) return [];
      const files = rows.some((row) => !row.live)
        ? await savedSessions(config)
        : undefined;
      const sessions = [];
      for (const row of rows) {
        const resumable =
          !row.live && (await canResume(config, row.record, files));
        sessions.push(lifecycleInfo(config, row, resumable));
      }
      return sessions;
    });
  const jobs = await listJobs(config);
  return jobs
    .filter(
      (job) =>
        addressable(job) &&
        job.state === "running" &&
        uniqueRunningJob(jobs, job) &&
        jobs.filter((j) => j?.job_id === job.job_id).length === 1,
    )
    .map((job) => sessionInfo(config, job));
}

// Bound each inventory independently. A conversation only rechecks its own
// node and never queues behind another node's probe.
async function nodeInventory(includeStopped = false) {
  const nodes = workspaceNodes();
  const pending = nodes.entries();
  const results = [];
  async function worker() {
    for (const [index, node] of pending) {
      const { peerId: id, name } = node;
      try {
        const sessions = await nodeSessions(node, includeStopped);
        results[index] = { id, name, online: true, sessions };
      } catch {
        results[index] = { id, name, online: false, sessions: [] };
      }
    }
  }
  await Promise.all(nodes.slice(0, NODE_LIST_CONCURRENCY).map(worker));
  return results;
}

function isOwnerDecision(item, config) {
  return (
    isObject(item) &&
    item.job_id === config.jobId &&
    item.authority === "owner" &&
    item.answerable === true &&
    typeof item.handle === "string" &&
    UUID_PATTERN.test(item.handle) &&
    typeof item.title === "string" &&
    Date.parse(item.expires_at) > Date.now() &&
    ["select", "input", "confirm"].includes(item.method) &&
    (item.method !== "select" ||
      (Array.isArray(item.options) &&
        item.options.every((option) => typeof option === "string")))
  );
}

// A delegate can see another owner's receipts, and an owner can see a
// delegate's. Neither belongs in Pocket. Project only receipt metadata.
function visibleReceipt(raw, config) {
  if (
    !isObject(raw) ||
    raw.job_id !== config.jobId ||
    typeof raw.handle !== "string" ||
    !UUID_PATTERN.test(raw.handle) ||
    raw.grant_id !== null ||
    raw.pi_acknowledged !== false ||
    typeof raw.at !== "string" ||
    !Number.isFinite(Date.parse(raw.at))
  )
    return;
  const { handle, job_id, authority, outcome, actor, at } = raw;
  const owner =
    authority === "owner" &&
    actor?.kind === "control" &&
    actor.id === config.controlId &&
    ["answered", "cancelled", "write_uncertain"].includes(outcome);
  const retired =
    authority === null &&
    actor === null &&
    [
      "expired",
      "aborted",
      "stopped",
      "exited",
      "overflow",
      "unsupported",
      "write_uncertain",
    ].includes(outcome);
  if (!owner && !retired) return;
  return {
    handle,
    job_id,
    outcome,
    actor: owner ? { kind: "control", id: config.controlId } : null,
    authority,
    grant_id: null,
    at,
    pi_acknowledged: false,
  };
}

async function decisionSnapshot(config) {
  const result = await callAgent(
    targetOf(config),
    "session.decisions",
    { job_id: config.jobId },
    callOptions(config),
  );
  if (!Array.isArray(result?.decisions) || !Array.isArray(result.receipts)) {
    throw new ProviderError("session.decisions returned a malformed result");
  }
  return {
    decisions: result.decisions.filter((item) => isOwnerDecision(item, config)),
    receipts: result.receipts
      .map((item) => visibleReceipt(item, config))
      .filter(Boolean),
  };
}

function typedAnswer(item, answer) {
  if (isObject(answer) && Object.hasOwn(answer, "kind")) {
    const { kind, value } = answer;
    const keys = Object.keys(answer);
    if (kind === "cancel" && keys.length === 1) return { kind };
    if (
      keys.length === 2 &&
      keys.includes("value") &&
      ((item.method === "select" &&
        kind === "choice" &&
        item.options.includes(value)) ||
        (item.method === "input" &&
          kind === "text" &&
          typeof value === "string" &&
          Buffer.byteLength(value, "utf8") <= 4096) ||
        (item.method === "confirm" &&
          kind === "confirm" &&
          typeof value === "boolean"))
    )
      return { kind, value };
  }
  throw new ProviderError("invalid decision answer for this dialog");
}

// Provider diagnostics can embed request bodies, credentials and arbitrary
// hostnames. Return fixed labels only, including for known public endpoints.
function failureReason(detail) {
  const text = typeof detail === "string" ? detail : "";
  if (/\b(?:ENOTFOUND|EAI_AGAIN|getaddrinfo|DNS)\b/i.test(text)) {
    const host =
      /\b(?:ENOTFOUND|EAI_AGAIN)\s+(api\.openai\.com|chatgpt\.com|api\.anthropic\.com|openrouter\.ai|generativelanguage\.googleapis\.com)(?=\s|$)/i.exec(
        text,
      )?.[1];
    return `DNS lookup failed for ${host?.toLowerCase() ?? "the model provider"}.`;
  }
  if (/\bopenrouter_key_limit\b/i.test(text))
    return "OpenRouter API key spending limit reached. Switch providers or review the key limit.";
  if (/\b429\b|rate[ _-]?limit|too many requests/i.test(text))
    return "Provider rate limit reached.";
  if (
    /\b(?:401|403)\b|unauthori[sz]ed|authentication|api[ _-]?key|invalid[ _-]?token/i.test(
      text,
    )
  )
    return "Provider authentication failed.";
  if (/\bETIMEDOUT\b|timed? out|timeout/i.test(text))
    return "Model request timed out.";
  return "Model request failed.";
}

function modelInfo(model) {
  if (
    !isObject(model) ||
    typeof model.provider !== "string" ||
    !model.provider.trim() ||
    typeof model.id !== "string" ||
    !model.id.trim()
  )
    throw new ProviderError("expected a model provider and id");
  const { provider, id, name } = model;
  return typeof name === "string" ? { provider, id, name } : { provider, id };
}

async function readJobSkill(config, skill) {
  try {
    return await callAgent(
      targetOf(config),
      skill,
      { job_id: config.jobId },
      callOptions(config),
    );
  } catch (error) {
    if (error instanceof AgentSkillError)
      throw new AgentSkillError(error.code, `${skill} failed (${error.code})`);
    throw new ProviderError(`${skill} unavailable`);
  }
}

async function currentModel(config) {
  const status = await readJobSkill(config, "session.status");
  if (!isObject(status)) throw new ProviderError("malformed session.status");
  return status.model == null ? null : modelInfo(status.model);
}

async function modelCatalog(config) {
  const result = await readJobSkill(config, "session.models");
  if (!Array.isArray(result?.models))
    throw new ProviderError("malformed model catalog");
  return result.models.map(modelInfo);
}

function textFromContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const pieces = [];
  for (const part of content) {
    if (
      isObject(part) &&
      part.type === "text" &&
      typeof part.text === "string"
    ) {
      pieces.push(part.text);
    }
  }
  return pieces.length === 0 ? undefined : pieces.join("\n");
}

function messageTimestamp(entry, message) {
  if (
    isObject(message) &&
    typeof message.timestamp === "number" &&
    Number.isFinite(message.timestamp)
  ) {
    return Math.trunc(message.timestamp);
  }
  if (typeof entry.timestamp === "string") {
    const parsed = Date.parse(entry.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function boundedHistoryEntry(entry) {
  if (!isObject(entry) || entry.type !== "message") return undefined;
  // session.read wraps each durable entry as Event { entryId, type,
  // timestamp, data }; data is the session file entry itself.
  const data = isObject(entry.data) ? entry.data : undefined;
  if (data === undefined) return undefined;
  const message = data.message;
  if (!isObject(message)) return undefined;
  const role = message.role;
  if (role !== "user" && role !== "assistant") return undefined;
  const failed = role === "assistant" && message.stopReason === "error";
  const text = failed ? "" : textFromContent(message.content);
  if (!failed && !text?.trim()) return undefined;
  const timestamp =
    messageTimestamp(data, message) ?? messageTimestamp(entry, message);
  if (timestamp === undefined) {
    throw new ProviderError(
      "session.read returned a user/assistant message without a valid timestamp",
    );
  }
  if (failed)
    return {
      role,
      text,
      timestamp,
      error: failureReason(message.errorMessage),
    };
  return {
    role,
    text:
      text.length > HISTORY_MAX_TEXT_CHARS
        ? text.slice(0, HISTORY_MAX_TEXT_CHARS)
        : text,
    timestamp,
  };
}

// Pi appends failed attempts too. Only the last assistant attempt before
// the next user message (or the durable tail) can report a failed turn.
function historyMessages(entries) {
  const messages = [];
  let pending;
  for (const raw of entries) {
    // Pi omits a retrying attempt from model context before the next reply.
    if (
      pending &&
      raw?.type === "context_edit" &&
      raw.data?.replacement === null &&
      raw.data.targetId === pending.entryId
    )
      pending = undefined;
    const role = raw?.type === "message" && raw.data?.message?.role;
    if (role !== "user" && role !== "assistant") continue;
    if (role === "user" && pending) messages.push(pending.message);
    pending = undefined;
    const parsed = boundedHistoryEntry(raw);
    if (parsed?.error) pending = { entryId: raw.entryId, message: parsed };
    else if (parsed) messages.push(parsed);
  }
  if (pending) messages.push(pending.message);
  return messages;
}

function liveMessageTimestamp(message) {
  if (!isObject(message)) return undefined;
  if (
    typeof message.timestamp === "number" &&
    Number.isFinite(message.timestamp)
  ) {
    return Math.trunc(message.timestamp);
  }
  if (typeof message.timestamp === "string") {
    const parsed = Date.parse(message.timestamp);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

// Pi reports the live UUID before creating a transcript. Only this precise
// missing-file response is empty; -32101 also covers refused reads.
async function durableEntries(config, timeoutMs) {
  let result;
  try {
    result = await callAgent(
      targetOf(config),
      "session.read",
      { id: config.sessionId },
      { ...callOptions(config), timeoutMs },
    );
  } catch (error) {
    if (
      error instanceof AgentSkillError &&
      error.code === -32101 &&
      error.message === `Unknown session id: ${config.sessionId}`
    )
      return [];
    throw error;
  }
  if (!isObject(result) || !Array.isArray(result.entries)) {
    throw new ProviderError("session.read returned a malformed result");
  }
  return result.entries;
}

/**
 * The latest durable user/assistant message timestamp BEFORE a send. The live
 * ring replay keeps old turns, so a user message_start is only this send's
 * turn when its Pi timestamp is strictly after this durable tail AND its text
 * is the exact sent text. Both timestamps come from Pi's own session/event
 * stream, so no host clock is compared.
 */
async function latestDurableTimestamp(config) {
  let latest;
  for (const raw of await durableEntries(config)) {
    const parsed = boundedHistoryEntry(raw);
    if (
      parsed !== undefined &&
      (latest === undefined || parsed.timestamp > latest)
    ) {
      latest = parsed.timestamp;
    }
  }
  return latest;
}

// An empty live settlement may still have a durable reply. Match the full
// prompt and Pi timestamp, never a truncated history row or an older answer.
async function durableReply(config, text, timestamp) {
  const entries = await durableEntries(config);
  let reply;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (entry?.type !== "message") continue;
    const message = entry.data?.message;
    if (message?.role === "assistant") reply ??= message;
    if (message?.role === "user") {
      if (
        boundedHistoryEntry(entry)?.timestamp === timestamp &&
        textFromContent(message.content) === text
      )
        return reply;
      break;
    }
  }
}

function anchorKey(config) {
  return digest([
    config.peerId,
    config.controlId,
    config.jobId,
    config.sessionId,
  ]);
}

/** Per-session sent-message anchor; in-memory only, never persisted. */
const sendAnchors = new Map();

function absolutePath(path) {
  if (
    typeof path !== "string" ||
    !isAbsolute(path) ||
    path.includes("\0") ||
    path.split("/").includes("..")
  )
    throw new ProviderError(
      "expected an absolute workspace path without traversal",
    );
  return path;
}

function directoryInfo(value) {
  if (typeof value?.name !== "string" || !value.name.length)
    throw new ProviderError("malformed workspace directory");
  return { name: value.name, path: absolutePath(value.path) };
}

function validateMessage(text) {
  if (typeof text !== "string") {
    throw new ProviderError("message text must be a string");
  }
  if (text.trim().length === 0) {
    throw new ProviderError("message text must be non-blank");
  }
  if (Buffer.byteLength(text, "utf8") > MAX_STEER_TEXT_BYTES) {
    throw new ProviderError("message text exceeds 4096 UTF-8 bytes");
  }
}

// A lost response or unconfirmed post-write state must not cause another
// mutation. Only a coded refusal of the write itself is a known rejection.
async function writeOnce(config, skill, input, confirm) {
  let result;
  try {
    result = await callAgent(
      targetOf(config),
      skill,
      input,
      callOptions(config),
    );
  } catch (error) {
    if (error instanceof AgentSkillError) {
      if (
        (skill === "process.spawn" || skill === "session.resume") &&
        error.code === -32104
      )
        throw Object.assign(new ProviderError("Session limit reached"), {
          code: "SESSION_LIMIT",
        });
      // Pi may already have accepted the prompt when its reply is invalid.
      if (skill === "session.enqueue" && error.code === -32603)
        throw new AgentSkillError(
          error.code,
          `${skill} outcome unknown; do not retry`,
        );
      if (
        [
          "session.set_model",
          "session.enqueue",
          "session.resume",
          "process.stop",
        ].includes(skill)
      )
        throw new AgentSkillError(
          error.code,
          `${skill} refused (${error.code})`,
        );
      throw error;
    }
    throw new ProviderError(`${skill} outcome unknown; do not retry`);
  }
  try {
    return await confirm(result);
  } catch {
    throw new ProviderError(`${skill} outcome unknown; do not retry`);
  }
}

async function confirmStart(config, result, cwd, records, save) {
  if (!addressable(result)) throw new ProviderError("invalid job identity");
  const jobs = await listJobs(config);
  const job = verifyLiveJob(
    { ...config, jobId: result.job_id, sessionId: result.session_id },
    jobs,
  );
  if (job.cwd !== cwd)
    throw new ProviderError("job does not match the selected directory");
  if (!records) return sessionInfo(config, job);
  const rows = await observeJobs(jobs, records, save);
  const row = rows.find((row) => row.live === job);
  if (!row) throw new ProviderError("ambiguous job");
  return lifecycleInfo(config, row);
}

/** The Pocket-facing external-session provider (server-only). */
const provider = {
  // Reuse the same authenticated, pinned queue read while no tab is open.
  backgroundQueue: true,
  async workspaces() {
    return {
      nodes: (await nodeInventory()).map(({ id, name, online }) => ({
        id,
        name,
        online,
      })),
    };
  },

  async directories(node, path) {
    const config = await selectedNode(node);
    const input = path === undefined ? {} : { path: absolutePath(path) };
    const result = await callAgent(
      targetOf(config),
      "workspace.list",
      input,
      callOptions(config),
    );
    if (!Array.isArray(result?.directories))
      throw new ProviderError("workspace.list returned a malformed result");
    return { directories: result.directories.map(directoryInfo) };
  },

  async createDirectory(node, parent, name) {
    const config = await selectedNode(node);
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name === "." ||
      name === ".." ||
      /[\/\0]/.test(name)
    )
      throw new ProviderError("expected a single directory name");
    return writeOnce(
      config,
      "workspace.create",
      { parent: absolutePath(parent), name },
      (result) => {
        const directory = directoryInfo(result?.directory);
        if (directory.name !== name || directory.path !== join(parent, name))
          throw new ProviderError("unexpected created directory");
        return { directory };
      },
    );
  },

  async startSession(node, path) {
    const config = await selectedNode(node);
    const input = { project: absolutePath(path), cwd: path, interactive: true };
    const start = (records, save) =>
      writeOnce(config, "process.spawn", input, (result) =>
        confirmStart(config, result, path, records, save),
      );
    return lifecycleEnabled()
      ? withLedger(config.scope, validRecord, start)
      : start();
  },

  async list() {
    if (process.env.POCKET_MESH_NODES !== undefined) {
      const results = await nodeInventory(true);
      if (!results.some((node) => node.online))
        throw new ProviderError("no mesh node available");
      return results.flatMap((node) => node.sessions);
    }
    const config = await readConfig();
    return [sessionInfo(config, verifyLiveJob(config, await listJobs(config)))];
  },

  async archive(id, archived) {
    if (typeof archived !== "boolean")
      throw new ProviderError("archived must be a boolean");
    return withConversation(id, async ({ record, save }) => {
      if (record.archived === archived) return;
      record.archived = archived;
      await save();
    });
  },

  async stop(id) {
    return withConversation(id, async ({ config, record, live, jobs }) => {
      const exited = (listing) => {
        const exact = listing.filter((j) => j?.job_id === config.jobId);
        return (
          exact.length === 1 &&
          exact[0].state === "exited" &&
          exact[0].session_id === config.sessionId &&
          exact[0].cwd === record.cwd
        );
      };
      if (!live) {
        if (exited(jobs)) return;
        throw new ProviderError("job exit not confirmed");
      }
      return writeOnce(
        config,
        "process.stop",
        { job_id: config.jobId },
        async (result) => {
          if (
            result?.job_id !== config.jobId ||
            result.state !== "exited" ||
            !exited(await listJobs(config))
          )
            throw new ProviderError("job exit not confirmed");
          sendAnchors.delete(anchorKey(config));
        },
      );
    });
  },

  async resume(id, options) {
    if (options?.acknowledgeConcurrentWriters !== true)
      throw new ProviderError(
        "resume requires acknowledgeConcurrentWriters: true",
      );
    return withConversation(
      id,
      async ({ config, record, live, records, save, jobs }) => {
        if (
          live ||
          !(await canResume(config, record, await savedSessions(config)))
        )
          throw new ProviderError("session is not resumable");
        const input = {
          session_id: config.sessionId,
          acknowledge_concurrent_writers: true,
          interactive: true,
        };
        return writeOnce(config, "session.resume", input, (result) => {
          if (
            result?.session_id !== config.sessionId ||
            result.job_id === config.jobId ||
            jobs.some((j) => j.job_id === result.job_id)
          )
            throw new ProviderError("invalid resume identity");
          return confirmStart(config, result, record.cwd, records, save);
        });
      },
    );
  },

  async history(id) {
    const entries = lifecycleEnabled()
      ? await withConversation(id, async ({ config, record, live }) => {
          if (live) return durableEntries(config);
          const cwd = (await savedSessions(config)).get(config.sessionId);
          if (cwd !== undefined && cwd !== record.cwd)
            throw new ProviderError("ambiguous or mismatched saved session");
          const entries = await durableEntries(config);
          if (cwd === undefined && entries.length)
            throw new ProviderError("unconfirmed saved session");
          return entries;
        })
      : await durableEntries(await liveConfig(id));
    return historyMessages(entries).slice(-HISTORY_MAX_MESSAGES);
  },

  async models(id) {
    const config = await liveConfig(id);
    return {
      current: await currentModel(config),
      models: await modelCatalog(config),
    };
  },

  async setModel(id, choice) {
    const config = await liveConfig(id);
    const { provider, id: model_id } = modelInfo(choice);
    const matches = (model) =>
      model?.provider === provider && model.id === model_id;
    if (!(await modelCatalog(config)).some(matches))
      throw new ProviderError("model is not in this job's catalog");
    return writeOnce(
      config,
      "session.set_model",
      { job_id: config.jobId, provider, model_id },
      async () => {
        const current = await currentModel(config);
        if (!matches(current))
          throw new ProviderError("model change not confirmed");
        return { current };
      },
    );
  },

  async decisions(id) {
    return decisionSnapshot(await liveConfig(id));
  },

  async answer(id, handle, answer) {
    const config = await liveConfig(id);
    const { decisions } = await decisionSnapshot(config);
    const matches = decisions.filter((item) => item.handle === handle);
    if (matches.length !== 1) {
      throw new ProviderError("expected exactly one pending owner decision");
    }
    const input = {
      job_id: config.jobId,
      handle,
      answer: typedAnswer(matches[0], answer),
    };
    try {
      const result = await callAgent(
        targetOf(config),
        "session.decision.respond",
        input,
        callOptions(config),
      );
      const receipt = visibleReceipt(result?.receipt, config);
      if (receipt?.handle === handle && receipt.authority === "owner")
        return { receipt };
    } catch (error) {
      if (error instanceof AgentSkillError) {
        throw new AgentSkillError(
          error.code,
          `decision answer refused (${error.code})`,
        );
      }
      if (!(error instanceof AgentUnreachableError)) throw error;
    }
    // Missing or invalid ACK: read once with the same credential and job,
    // even if the job has since exited. Never repeat the write.
    const snapshot = await decisionSnapshot(config).catch(() => undefined);
    const receipts = snapshot?.receipts.filter(
      (item) => item.handle === handle,
    );
    if (receipts?.length === 1) return { receipt: receipts[0] };
    throw new ProviderError("decision outcome unknown; do not retry");
  },

  async abort(id) {
    const config = await liveConfig(id);
    const response = await callAgent(
      targetOf(config),
      "session.abort",
      { job_id: config.jobId },
      callOptions(config),
    );
    if (response?.success !== true) {
      throw new ProviderError("session.abort was not acknowledged");
    }
  },

  async queue(id) {
    const result = await readJobSkill(await liveConfig(id), "session.queue");
    const strings = (list) =>
      Array.isArray(list) && list.every((item) => typeof item === "string");
    if (
      typeof result?.busy !== "boolean" ||
      (result.revision !== undefined &&
        (!Number.isSafeInteger(result.revision) || result.revision < 0)) ||
      !strings(result.steering) ||
      !strings(result.followUp)
    )
      throw new ProviderError("session.queue returned a malformed result");
    const { busy, steering, followUp, revision } = result;
    return {
      busy,
      steering,
      followUp,
      ...(revision !== undefined && { revision }),
    };
  },

  async enqueue(id, mode, message) {
    if (mode !== "steer" && mode !== "followUp")
      throw new ProviderError("expected queue mode steer or followUp");
    validateMessage(message);
    const config = await liveConfig(id);
    // Never call send or change its anchor, even if Pi raced to idle.
    return writeOnce(
      config,
      "session.enqueue",
      { job_id: config.jobId, mode, message },
      (result) => {
        if (!["queued", "started", "handled"].includes(result?.disposition))
          throw new ProviderError("invalid enqueue disposition");
        return { disposition: result.disposition };
      },
    );
  },

  async send(id, text) {
    validateMessage(text);
    const config = await liveConfig(id);
    // Record the durable tail BEFORE steering so the live ring replay cannot
    // smuggle an older turn past the boundary.
    const baselineTimestamp = await latestDurableTimestamp(config);
    const key = anchorKey(config);
    const anchor = { text, baselineTimestamp };
    sendAnchors.set(key, anchor);
    try {
      // Exactly one session.steer. No retry, no local spawn, no fallback path.
      const response = await callAgent(
        targetOf(config),
        "session.steer",
        { job_id: config.jobId, message: text },
        callOptions(config),
      );
      if (isObject(response) && response.success === false) {
        throw new ProviderError(failureReason(response.error));
      }
    } catch (error) {
      if (sendAnchors.get(key) === anchor) sendAnchors.delete(key);
      if (error instanceof AgentSkillError)
        throw new AgentSkillError(
          error.code,
          `session.steer refused (${error.code}): ${failureReason(error.message)}`,
        );
      if (error instanceof ProviderError) throw error;
      throw new ProviderError("session.steer outcome unknown; do not retry");
    }
  },

  async *stream(id, signal) {
    if (signal?.aborted) return;
    const config = await liveConfig(id);
    if (signal?.aborted) return;
    const frames = streamAgent(
      targetOf(config),
      "session.stream",
      { id: config.sessionId },
      callOptions(config),
      signal,
    );
    const anchor = sendAnchors.get(anchorKey(config));
    let replyTo;
    let sawMessage = false;
    let sawText = false;
    let finalMessage;
    try {
      for await (const frame of frames) {
        if (signal?.aborted) return;
        if (frame.kind === "task") {
          // The task frame is written before any source discriminator; skip it.
          continue;
        }
        if (frame.kind !== "message") {
          throw new ProviderError("session.stream returned an unknown frame");
        }
        sawMessage = true;
        const value = frame.value;
        if (!isObject(value)) {
          throw new ProviderError(
            "session.stream message frame is not an object",
          );
        }
        if (value.source === "file") {
          throw new ProviderError(
            "session.stream returned durable file replay; refusing to present replay as live output",
          );
        }
        if (value.source !== "live") {
          throw new ProviderError(
            "session.stream message frame has no live source discriminator",
          );
        }
        const eventJobId = value.job_id ?? value.jobId;
        if (eventJobId !== undefined && eventJobId !== config.jobId) {
          throw new ProviderError(
            "session.stream event belongs to a different job",
          );
        }
        const eventSessionId = value.session_id ?? value.sessionId;
        if (
          eventSessionId !== undefined &&
          eventSessionId !== config.sessionId
        ) {
          throw new ProviderError(
            "session.stream event belongs to a different session",
          );
        }
        if (anchor === undefined) {
          throw new ProviderError(
            "refusing live session stream without a recorded send anchor",
          );
        }
        const type = value.type;
        if (replyTo === undefined) {
          // The job ring replays older turns before the current one. Only a
          // user message_start with the exact sent text AND a Pi timestamp
          // strictly after the pre-send durable tail opens the turn.
          if (type === "message_start" && isObject(value.message)) {
            const message = value.message;
            const timestamp = liveMessageTimestamp(message);
            const afterBaseline =
              timestamp !== undefined &&
              (anchor.baselineTimestamp === undefined ||
                timestamp > anchor.baselineTimestamp);
            if (message.role === "user") {
              if (
                timestamp !== undefined &&
                anchor.baselineTimestamp !== undefined &&
                timestamp <= anchor.baselineTimestamp
              ) {
                // Stale replay: identical text is not enough without a new
                // Pi timestamp.
                continue;
              }
              const text = textFromContent(message.content);
              if (afterBaseline && text === anchor.text) {
                replyTo = message;
                continue;
              }
              if (afterBaseline) {
                throw new ProviderError(
                  "live user message_start does not match the sent-message anchor (timestamp+text)",
                );
              }
              continue;
            }
            if (message.role === "assistant" && afterBaseline) {
              throw new ProviderError(
                "live assistant turn began without the sent user message anchor",
              );
            }
          }
          // Stale turn_start / turn_end / agent_settled / message_update
          // before the anchor are ignored, never emitted and never an end.
          continue;
        }
        if (type === "message_start" && value.message?.role === "user") {
          // Pi can consume queued input within this same run. Match a sparse
          // final reply to the latest observed user, not the original send.
          replyTo = value.message;
          finalMessage = undefined;
          sawText = false;
        } else if (type === "message_update") {
          const update = value.assistantMessageEvent;
          if (
            isObject(update) &&
            update.type === "text_delta" &&
            typeof update.delta === "string"
          ) {
            if (update.delta.length > 0) {
              finalMessage = undefined;
              if (update.delta.trim()) sawText = true;
              yield { type: "delta", text: update.delta };
            }
          } else if (update?.type === "error") {
            finalMessage = update.error;
          }
        } else if (type === "message_end" || type === "turn_end") {
          if (value.message?.role === "assistant") finalMessage = value.message;
        } else if (
          type === "auto_retry_start" ||
          (type === "agent_end" && value.willRetry === true)
        ) {
          finalMessage = undefined;
          sawText = false;
        } else if (type === "auto_retry_end" && value.success === false) {
          finalMessage = {
            stopReason: "error",
            errorMessage: value.finalError,
          };
        } else if (type === "agent_end" || type === "agent_settled") {
          if (Array.isArray(value.messages)) {
            const last = value.messages.findLast(
              (m) => m?.role === "assistant" || m?.role === "user",
            );
            if (last?.role === "assistant") finalMessage = last;
          }
          // Even a non-retrying low-level run can be followed by automatic
          // work. Only agent_settled closes the session-level run.
          if (type === "agent_end") continue;
          if (
            !sawText &&
            finalMessage?.stopReason !== "error" &&
            !textFromContent(finalMessage?.content)?.trim()
          ) {
            const text = textFromContent(replyTo.content);
            const timestamp = liveMessageTimestamp(replyTo);
            if (text !== undefined && timestamp !== undefined)
              finalMessage = await durableReply(config, text, timestamp);
            if (signal?.aborted) return;
          }
          if (finalMessage?.stopReason === "error") {
            yield {
              type: "error",
              message: failureReason(finalMessage.errorMessage),
            };
            return;
          }
          if (!sawText) {
            const text = textFromContent(finalMessage?.content);
            if (!text?.trim()) {
              yield {
                type: "error",
                message: "No assistant text was received.",
              };
              return;
            }
            yield { type: "delta", text };
          }
          yield { type: "end" };
          return;
        }
        // Non-text live events (thinking/tool/turn bookkeeping) are ignored.
      }
      if (signal?.aborted) return;
      if (!sawMessage) {
        throw new ProviderError(
          "session.stream ended without a live message frame",
        );
      }
      if (replyTo === undefined) {
        throw new ProviderError(
          "live session stream ended without the sent user message anchor (missing or unmatched)",
        );
      }
      throw new ProviderError(
        "live session stream closed before the agent finished",
      );
    } finally {
      await frames.return?.().catch(() => undefined);
    }
  },
};

export default provider;
