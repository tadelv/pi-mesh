// SPDX-License-Identifier: GPL-3.0-or-later
import { it, expect } from "vitest";
import { RunReports, parseRunReport } from "../src/roam-observer.js";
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
