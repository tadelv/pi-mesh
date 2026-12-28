// SPDX-License-Identifier: GPL-3.0-or-later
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
  publish(endpoint: string, binding: RoamExport, value: unknown) {
    this.prune();
    if (
      this.presence.roamExport(endpoint) !== binding ||
      (!this.latest.has(binding) && this.latest.size >= 128)
    )
      throw new PiMeshError(-32004, "Observation unavailable");
    const report = parseRunReport(value);
    this.latest.set(binding, { endpoint, received: this.now(), report });
  }
  read(epoch: (endpoint: string) => string | undefined) {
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
            },
          ]
        : [];
    });
  }
  close() {
    this.latest.clear();
  }
}
