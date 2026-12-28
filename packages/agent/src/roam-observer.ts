// SPDX-License-Identifier: GPL-3.0-or-later
import { evaluateRules, DEFAULT_RULES } from "@pi-mesh/runs/rules";
import { PiMeshError } from "@pi-mesh/shared";
import type { RoamExport, SessionPresence } from "./presence.js";

function invalid(): never {
  throw new PiMeshError(-32602, "Invalid Roam observation");
}
function object(v: unknown, keys: string[]) {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !keys.includes(k))
  )
    return invalid();
  return v as Record<string, unknown>;
}
function conversation(v: unknown) {
  if (typeof v !== "string" || !/^[1-9]\d{0,19}$/.test(v)) return invalid();
  return v;
}
function time(v: unknown) {
  if (
    typeof v !== "number" ||
    !Number.isSafeInteger(v) ||
    v < 0 ||
    v > 8640000000000000
  )
    return invalid();
  return v;
}
function choice(v: unknown, choices: string[]) {
  if (typeof v !== "string" || !choices.includes(v)) return invalid();
  return v;
}

/** A narrow wire projection, not a generic stock run record or tool result. */
export function parseRunReport(value: unknown) {
  const data = object(value, ["main", "worker", "runs"]);
  const main = conversation(data.main);
  const worker = choice(data.worker, [
    "starting",
    "running",
    "stopping",
    "failed",
    "not running",
    "unknown",
  ]);
  if (!Array.isArray(data.runs) || data.runs.length > 64) return invalid();
  const seen = new Set<string>();
  const runs = data.runs.map((value) => {
    const row = object(value, ["id", "activity", "state", "started"]);
    const id = conversation(row.id);
    if (seen.has(id)) return invalid();
    seen.add(id);
    return {
      id,
      activity: time(row.activity),
      started: time(row.started),
      state: choice(row.state, ["busy", "idle", "stopped", "failed"]),
    };
  });
  return { main, worker, runs };
}

export class RunReports {
  private readonly latest = new Map<
    RoamExport,
    {
      endpoint: string;
      received: number;
      observedAt?: number;
      report: ReturnType<typeof parseRunReport>;
    }
  >();
  constructor(
    private readonly presence: SessionPresence,
    private readonly now = () => performance.now(),
  ) {}
  private prune() {
    for (const [binding, row] of this.latest)
      if (
        this.now() - row.received >= 15000 ||
        this.presence.roamExport(row.endpoint) !== binding
      )
        this.latest.delete(binding);
  }
  publish(
    endpoint: string,
    binding: RoamExport,
    value: unknown,
    observedAt?: unknown,
  ) {
    this.prune();
    if (
      this.presence.roamExport(endpoint) !== binding ||
      (!this.latest.has(binding) && this.latest.size >= 128)
    )
      throw new PiMeshError(-32004, "Observation unavailable");
    const report = parseRunReport(value);
    this.latest.set(binding, {
      endpoint,
      received: this.now(),
      report,
      ...sourceClock(observedAt),
    });
  }
  read(epoch: (endpoint: string) => string | undefined, version: 1 | 2 = 1) {
    this.prune();
    return [...this.latest].flatMap(([binding, row]) => {
      const ageMs = Math.floor(this.now() - row.received);
      return ageMs < 15000 && epoch(row.endpoint) === binding.endpointEpoch
        ? [
            {
              session: binding.sessionId,
              endpoint: row.endpoint,
              ageMs,
              report: row.report,
              ...(version === 2 && row.observedAt
                ? { observedAt: row.observedAt }
                : {}),
            },
          ]
        : [];
    });
  }
  close() {
    this.latest.clear();
  }
}

function sourceClock(value: unknown) {
  if (value === undefined) return {};
  const observedAt = time(value);
  if (!observedAt) return invalid();
  return { observedAt };
}
export async function observationRows(
  read: (input: { version: 2 } | Record<string, never>) => Promise<unknown>,
) {
  let versioned = true;
  let response: unknown;
  try {
    response = await read({ version: 2 });
  } catch (error) {
    if (!(error instanceof PiMeshError) || error.code !== -32602) throw error;
    versioned = false;
    response = await read({});
  }
  const envelope = object(
    response,
    versioned ? ["observations", "version"] : ["observations"],
  );
  if (versioned && envelope.version !== 2) return invalid();
  const rows = envelope.observations;
  if (!Array.isArray(rows) || rows.length > 128) return invalid();
  return rows.map((value) => {
    const row = object(
      value,
      versioned
        ? ["session", "endpoint", "ageMs", "report", "observedAt"]
        : ["session", "endpoint", "ageMs", "report"],
    );
    return {
      session: row.session,
      endpoint: row.endpoint,
      ageMs: row.ageMs,
      report: parseRunReport(row.report),
      ...sourceClock(row.observedAt),
    };
  });
}
export function activityWarnings(
  id: string,
  startedAt: number,
  lastActivity: number,
  now: number,
) {
  if (
    startedAt <= 0 ||
    startedAt > now ||
    lastActivity > now ||
    lastActivity < 0
  )
    return [];
  const lastUpdate = Math.max(startedAt, lastActivity);
  return evaluateRules(
    [
      {
        runId: id,
        runDir: "",
        state: "running",
        startedAt,
        lastUpdate,
        statusAgeMs: now - lastUpdate,
        steps: [],
      },
    ],
    DEFAULT_RULES,
    now,
  )
    .filter((f) => f.rule === "run-stale" || f.rule === "run-long")
    .map((f) =>
      f.rule === "run-stale"
        ? `Check activity: no newer entry for ${Math.floor((now - lastUpdate) / 60000)} min. This does not prove a stall.`
        : `Long run: ${Math.floor((now - startedAt) / 60000)} min at observation.`,
    );
}
export function observedRuns(
  report: ReturnType<typeof parseRunReport>,
  observedAt?: number,
) {
  return report.runs.map((run) => ({
    ...run,
    warnings:
      observedAt &&
      report.worker === "running" &&
      run.state === "busy" &&
      (!run.activity || run.activity >= run.started)
        ? activityWarnings(run.id, run.started, run.activity, observedAt)
        : [],
  }));
}
