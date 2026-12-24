// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Local per-session outbound opt-out (M1.3 slice 1, ADR 0024).
 * These clauses protect the default-on state, the human `/mesh` command,
 * re-enabling, and the absence of carryover when the Pi session changes.
 */

import { describe, expect, it } from "vitest";

import { handleMeshCommand, SessionOutbound } from "../outbound.js";

const SESSION_A = "/sessions/--proj--/a.jsonl";
const SESSION_B = "/sessions/--proj--/b.jsonl";

describe("outbound mesh opt-out per session", () => {
  it("is enabled by default for the current session", () => {
    const state = new SessionOutbound();
    expect(state.isEnabled(SESSION_A)).toBe(true);
    expect(state.status(SESSION_A)).toEqual({
      enabled: true,
      session: SESSION_A,
    });
  });

  it("opting out disables only the current session and reports it", () => {
    const state = new SessionOutbound();
    expect(handleMeshCommand("off", SESSION_A, state).level).toBe("info");
    expect(state.isEnabled(SESSION_A)).toBe(false);
    expect(handleMeshCommand("status", SESSION_A, state).text).toMatch(
      /disabled.*session a\.jsonl/,
    );
    expect(handleMeshCommand("", SESSION_A, state).text).toMatch(/disabled/);
  });

  it("re-enabling restores outbound mesh tools in the same session", () => {
    const state = new SessionOutbound();
    handleMeshCommand("off", SESSION_A, state);
    expect(state.isEnabled(SESSION_A)).toBe(false);
    expect(handleMeshCommand("on", SESSION_A, state).text).toMatch(/enabled/);
    expect(state.isEnabled(SESSION_A)).toBe(true);
    expect(handleMeshCommand("status", SESSION_A, state).text).toMatch(
      /enabled.*default/,
    );
  });

  it("does not carry an opt-out over when the Pi session changes", () => {
    const state = new SessionOutbound();
    handleMeshCommand("off", SESSION_A, state);
    expect(state.isEnabled(SESSION_A)).toBe(false);
    // A new session in the same process starts from the default (enabled).
    expect(state.isEnabled(SESSION_B)).toBe(true);
    expect(state.status(SESSION_B).enabled).toBe(true);
    // Even an explicit opt-out on B does not leak into another session.
    handleMeshCommand("off", SESSION_B, state);
    expect(state.isEnabled(SESSION_A)).toBe(true);
  });

  it("syncSession resets the current session's state to the default", () => {
    const state = new SessionOutbound();
    handleMeshCommand("off", SESSION_A, state);
    expect(state.syncSession(SESSION_A)).toEqual({
      enabled: true,
      session: SESSION_A,
    });
  });

  it("an unknown command leaves participation unchanged and names the usage", () => {
    const state = new SessionOutbound();
    const outcome = handleMeshCommand("maybe", SESSION_A, state);
    expect(outcome.level).toBe("warning");
    expect(outcome.text).toMatch(/on \| off \| status/);
    expect(state.isEnabled(SESSION_A)).toBe(true);
  });
});
