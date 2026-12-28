// SPDX-License-Identifier: GPL-3.0-or-later
import { PiMeshError } from "@pi-mesh/shared";
import { it, expect, vi } from "vitest";
import {
  RunReports,
  parseRunReport,
  observedRuns,
  observationRows,
} from "../src/roam-observer.js";
import { SessionPresence } from "../src/presence.js";
const report = {
  main: "1",
  worker: "running",
  runs: [
    { id: "1", state: "idle", activity: 10, started: 0 },
    { id: "12", state: "busy", activity: 11, started: 10 },
  ],
};
it("expires shared worker and turn observations independently of chat, with no inheritance on re-export", () => {
  let now = 0;
  const p = new SessionPresence({ now: () => now });
  const table = new RunReports(p, () => now);
  const register = () =>
    p.register("id", "proof", "secondary", {
      sessionId: "session",
      endpointEpoch: "epoch",
    });
  const rows = () => table.read(() => "epoch");
  register();
  const binding = p.roamExport("id")!;
  expect(rows(), "chat lease alone is not consent").toEqual([]);
  table.publish("id", binding, report);
  now = 14999;
  expect(rows()).toEqual([
    { endpoint: "id", session: "session", ageMs: 14999, report },
  ]);
  expect(
    table.read(() => "other"),
    "wrong broker epoch suppresses report",
  ).toEqual([]);
  now++;
  expect(rows(), "15 second expiry").toEqual([]);
  table.publish("id", binding, report);
  expect(rows()).toHaveLength(1);
  p.withdraw("id", "proof", "secondary");
  register();
  expect(rows(), "new generation has no share").toEqual([]);
  expect(
    () => table.publish("id", binding, report),
    "withdrawal during publish",
  ).toThrow("unavailable");
});
it("rejects private details and incomplete or ambiguous observation rows", () => {
  expect(parseRunReport(report)).toEqual(report);
  for (const runs of [
    [...report.runs, report.runs[0]],
    [{ ...report.runs[0], name: "private" }],
    [{ ...report.runs[0], activity: -1 }],
    [{ ...report.runs[0], state: "completed" }],
    Array(65).fill(report.runs[0]),
  ])
    expect(() => parseRunReport({ ...report, runs })).toThrow(
      "Invalid Roam observation",
    );
  expect(() => parseRunReport({ ...report, details: "private" })).toThrow(
    "Invalid Roam observation",
  );
});
it("evaluates only supported snapshot warnings using the source clock", () => {
  const source = 1_800_000_000_000;
  const evaluate = (
    duration: number,
    silent: number,
    worker = "running",
    state = "busy",
    clock: number | undefined = source,
  ) =>
    observedRuns(
      {
        worker,
        main: "1",
        runs: [
          {
            id: "12",
            state,
            started: source - duration,
            activity: source - silent,
          },
        ],
      },
      clock,
    )[0]!.warnings;
  const now = vi.spyOn(Date, "now");
  try {
    for (const skew of [-86400000, 86400000]) {
      now.mockReturnValue(source + skew);
      expect(
        evaluate(1800000, 300000),
        "clock skew cannot cross either exact threshold",
      ).toEqual([]);
      expect(
        evaluate(1800000, 300001),
        "only stale at five minutes plus one",
      ).toEqual([expect.stringContaining("does not prove a stall")]);
      expect(
        evaluate(1800001, 5),
        "recent activity suppresses stale but not long",
      ).toEqual([expect.stringContaining("Long run")]);
      expect(
        evaluate(1800001, 300001),
        "both source thresholds exceeded",
      ).toHaveLength(2);
    }
  } finally {
    now.mockRestore();
  }
  for (const [duration, silent] of [
    [source, 10],
    [-1, 0],
    [2000000, -1],
    [2000000, 2100000],
  ] as const)
    expect(evaluate(duration, silent), "inconsistent source time").toEqual([]);
  expect(evaluate(2000000, 400000, "not running")).toEqual([]);
  expect(evaluate(2000000, 400000, "running", "idle")).toEqual([]);
  expect(
    observedRuns(report)[1]?.warnings,
    "no clock from a legacy publisher",
  ).toEqual([]);
});
it("negotiates v1 only after an explicit unsupported request, never malformed evidence or lost access", async () => {
  const row = { endpoint: "id", session: "session", ageMs: 10, report };
  const legacy = vi
    .fn()
    .mockRejectedValueOnce(new PiMeshError(-32602, "legacy"))
    .mockResolvedValueOnce({ observations: [row] });
  expect(await observationRows(legacy)).toEqual([row]);
  expect(legacy.mock.calls).toEqual([[{ version: 2 }], [{}]]);
  for (const error of [new PiMeshError(-32100, "denied"), Error("timeout")]) {
    const read = vi.fn().mockRejectedValue(error);
    await expect(observationRows(read)).rejects.toBe(error);
    expect(
      read,
      "no fallback on denied or malformed observation",
    ).toHaveBeenCalledTimes(1);
  }
  const timed = { ...row, observedAt: 123 };
  expect(
    await observationRows(async () => ({ version: 2, observations: [timed] })),
  ).toEqual([timed]);
  for (const value of [
    { observations: [timed] },
    { version: 2, observations: [{ ...timed, text: "private" }] },
    ...[null, 0, -1, 0.5, "1", 8640000000000001].map((observedAt) => ({
      version: 2,
      observations: [{ ...row, observedAt }],
    })),
  ]) {
    const read = vi.fn().mockResolvedValue(value);
    await expect(observationRows(read)).rejects.toThrow(
      "Invalid Roam observation",
    );
    expect(
      read,
      "no fallback on denied or malformed observation",
    ).toHaveBeenCalledTimes(1);
  }
});

it("source time cannot extend snapshot lifetime or transfer it to another export", () => {
  let now = 0;
  const presence = new SessionPresence({ now: () => now });
  const table = new RunReports(presence, () => now);
  const register = () =>
    presence.register("id", "proof", "secondary", {
      sessionId: "session",
      endpointEpoch: "epoch",
    });
  register();
  const binding = presence.roamExport("id")!;
  const rows = () => table.read(() => "epoch", 2);
  const stamp = 8640000000000000;
  table.publish("id", binding, report, stamp);
  expect(rows()[0]?.observedAt).toBe(stamp);
  now = 14999;
  expect(() => table.publish("id", binding, report, 0)).toThrow(
    "Invalid Roam observation",
  );
  expect(rows()[0]?.ageMs).toBe(14999);
  now++;
  expect(rows(), "source clock cannot prolong a share").toEqual([]);
  table.publish("id", binding, report, stamp);
  expect(rows()).toHaveLength(1);
  presence.withdraw("id", "proof", "secondary");
  register();
  expect(rows(), "source clock cannot bypass export generation").toEqual([]);
});
