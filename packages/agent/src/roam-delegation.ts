// SPDX-License-Identifier: GPL-3.0-or-later

import type {
  RoamDelegationAcceptance,
  RoamConfirmation,
  RoamOutcome,
  RoamDelegationRequest,
} from "@pi-mesh/protocol";
import { PiMeshError } from "@pi-mesh/shared";

function exactObject(
  value: unknown,
  keys: readonly string[],
): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function canonicalUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value)
  );
}

export function delegationRequest(value: unknown): RoamDelegationRequest {
  if (exactObject(value, ["delegation_id", "attempt_id"])) {
    const { delegation_id, attempt_id } = value;
    if (canonicalUuid(delegation_id) && canonicalUuid(attempt_id)) {
      return { delegation_id, attempt_id };
    }
  }
  throw new PiMeshError(
    -32602,
    "roam.delegate requires exactly delegation_id and attempt_id as lowercase UUIDs",
  );
}

export function delegationAcceptance(
  value: unknown,
  request: RoamDelegationRequest,
): RoamDelegationAcceptance {
  if (
    exactObject(value, [
      "delegation_id",
      "attempt_id",
      "session_id",
      "submission_id",
    ])
  ) {
    const { delegation_id, attempt_id, session_id, submission_id } = value;
    if (
      delegation_id === request.delegation_id &&
      attempt_id === request.attempt_id &&
      canonicalUuid(session_id) &&
      typeof submission_id === "string" &&
      /^[1-9][0-9]{0,15}$/.test(submission_id) &&
      Number.isSafeInteger(Number(submission_id))
    ) {
      return { delegation_id, attempt_id, session_id, submission_id };
    }
  }
  throw new Error("Invalid delegation acceptance");
}

export function outcomeRequest(value: unknown): RoamDelegationAcceptance {
  if (
    exactObject(value, [
      "delegation_id",
      "attempt_id",
      "session_id",
      "submission_id",
    ])
  ) {
    const { delegation_id, attempt_id } = value;
    if (canonicalUuid(delegation_id) && canonicalUuid(attempt_id)) {
      try {
        return delegationAcceptance(value, { delegation_id, attempt_id });
      } catch {
        /* same error for every malformed tuple */
      }
    }
  }
  throw new PiMeshError(
    -32602,
    "Expected the exact delegation acceptance tuple",
  );
}

export function verifiedOutcome(
  value: unknown,
  expected: RoamDelegationAcceptance,
): RoamOutcome {
  if (
    exactObject(value, [
      "delegation_id",
      "attempt_id",
      "session_id",
      "submission_id",
      "revision",
      "outcome",
    ])
  ) {
    const { revision, outcome, ...tuple } = value;
    const accepted = delegationAcceptance(tuple, expected);
    if (
      accepted.session_id === expected.session_id &&
      accepted.submission_id === expected.submission_id &&
      typeof revision === "number" &&
      Number.isSafeInteger(revision) &&
      revision > 0
    ) {
      if (
        exactObject(outcome, ["kind"]) &&
        (outcome.kind === "completed" || outcome.kind === "failed")
      )
        return { ...accepted, revision, outcome: { kind: outcome.kind } };
      if (
        exactObject(outcome, ["kind", "request_id"]) &&
        outcome.kind === "input-required" &&
        canonicalUuid(outcome.request_id)
      )
        return {
          ...accepted,
          revision,
          outcome: { kind: outcome.kind, request_id: outcome.request_id },
        };
    }
  }
  throw new Error("Unverified outcome");
}

export function confirmationRequest(value: unknown): RoamConfirmation {
  if (
    exactObject(value, [
      "delegation_id",
      "attempt_id",
      "session_id",
      "submission_id",
      "handle",
      "answer",
    ])
  ) {
    const { handle, answer, ...tuple } = value;
    if (canonicalUuid(handle) && typeof answer === "boolean")
      return { ...outcomeRequest(tuple), handle, answer };
  }
  throw new PiMeshError(
    -32602,
    "Expected exact acceptance, handle and boolean answer",
  );
}
export const controls = ["roam.stop", "roam.abort", "roam.steer"] as const;
export type Control = (typeof controls)[number];
export type DedicatedSkill =
  | Control
  | "roam.confirm"
  | "roam.delegate"
  | "roam.awaitOutcome"
  | "roam.outcome"
  | "roam.review"
  | "roam.pending";
export function dedicatedSkill(skill: string): skill is DedicatedSkill {
  return (
    skill === "roam.confirm" ||
    skill === "roam.delegate" ||
    skill === "roam.awaitOutcome" ||
    skill === "roam.outcome" ||
    skill === "roam.review" ||
    skill === "roam.pending" ||
    controls.some((k) => k === skill)
  );
}
export function controlReceipt(
  value: unknown,
  expected: RoamDelegationAcceptance,
  skill: Control | "roam.confirm",
) {
  if (
    exactObject(value, [
      "delegation_id",
      "attempt_id",
      "session_id",
      "submission_id",
      "state",
    ])
  ) {
    const { state, ...tuple } = value;
    const accepted = delegationAcceptance(tuple, expected);
    if (
      accepted.session_id === expected.session_id &&
      accepted.submission_id === expected.submission_id &&
      ((skill === "roam.confirm" && state === "confirmed") ||
        (skill === "roam.stop" &&
          (state === "fenced" || state === "exit-confirmed")) ||
        (skill === "roam.steer" && state === "steered") ||
        (skill === "roam.abort" && state === "aborted"))
    )
      return { ...accepted, state };
  }
  throw Error("Unverified control receipt");
}

export function verifiedPending(
  value: unknown,
  expected: RoamDelegationAcceptance,
) {
  return verifiedObservation(value, expected, "confirmation-pending");
}
export function verifiedReview(
  value: unknown,
  expected: RoamDelegationAcceptance,
) {
  return verifiedObservation(value, expected, "needs-review");
}
function verifiedObservation<S extends "confirmation-pending" | "needs-review">(
  value: unknown,
  expected: RoamDelegationAcceptance,
  required: S,
) {
  if (
    exactObject(value, [
      "delegation_id",
      "attempt_id",
      "session_id",
      "submission_id",
      "state",
    ])
  ) {
    const { state, ...tuple } = value;
    const accepted = delegationAcceptance(tuple, expected);
    if (
      state === required &&
      accepted.session_id === expected.session_id &&
      accepted.submission_id === expected.submission_id
    )
      return { ...accepted, state: required } as const;
  }
  throw Error(
    required === "needs-review"
      ? "Unverified review observation"
      : "Unverified pending observation",
  );
}
