// SPDX-License-Identifier: GPL-3.0-or-later
import { it, expect } from "vitest";
import { RoamReturns } from "../src/roam-returns.js";
import { SessionPresence } from "../src/presence.js";

it("pins simultaneous reply addresses to peer, both endpoints and generation, and consumes exactly once", () => {
  const p = new SessionPresence();
  let time = 0;
  const r = new RoamReturns(p, () => time);
  const register = (source: string) =>
    p.register(source, "instance", "secondary", {
      sessionId: source,
      endpointEpoch: "epoch",
    });
  register("A");
  register("B");
  const issue = (s: string) =>
    r.issue(s, "instance", "epoch", "peer", "target");
  expect(
    () => r.issue("A", "fake", "epoch", "peer", "target"),
    "local proof required",
  ).toThrow("unavailable");
  expect(
    () => r.issue("A", "instance", "old", "peer", "target"),
    "broker epoch required",
  ).toThrow("unavailable");
  const a = issue("A");
  const b = issue("B");
  expect(
    () => r.resolve(a, "other", "target"),
    "wrong authenticated host",
  ).toThrow("unavailable");
  expect(
    () => r.resolve(a, "peer", "other"),
    "wrong receiving session",
  ).toThrow("unavailable");
  const consume = (key: string, source: string) =>
    r.consume(key, "peer", "target", source, p.roamExport(source)!);
  expect(() => consume(a, "B"), "cannot redirect").toThrow("unavailable");
  consume(b, "B");
  expect(() => consume(b, "B"), "one use").toThrow("unavailable");
  expect(
    r.resolve(a, "peer", "target"),
    "reverse order preserves the other address",
  ).toBe("A");
  p.withdraw("A", "instance", "secondary");
  register("A");
  expect(
    () => consume(a, "A"),
    "even an identical tuple is a different export generation",
  ).toThrow("unavailable");
  const fresh = issue("A");
  time += 600000;
  expect(() => consume(fresh, "A"), "deadline is exclusive").toThrow(
    "unavailable",
  );
  for (let i = 0; i < 128; i++) issue("B");
  expect(() => issue("A"), "bounded table").toThrow("capacity");
  time += 600000;
  consume(issue("A"), "A");
});
