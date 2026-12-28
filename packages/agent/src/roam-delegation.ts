// SPDX-License-Identifier: GPL-3.0-or-later

import type {
  RoamDelegationAcceptance,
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
