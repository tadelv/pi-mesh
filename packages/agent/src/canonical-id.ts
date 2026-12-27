// SPDX-License-Identifier: GPL-3.0-or-later

/**
 * The one canonical spelling of a peer or control identity (ADR 0034).
 *
 * Both are UUIDs and a UUID is case-insensitive, so authentication, the spawn
 * policy allow-list and decision delegation must agree on one spelling of the
 * principal. Credential storage and lookup, the policy entries and grants all
 * pass through this helper; nothing else normalises an identity.
 *
 * It never touches a signature transcript: what is verified is the bytes the
 * caller signed, and only the identity those bytes name is canonicalised. The
 * execution gate, machine opt-in and pairing scheme are unchanged.
 */
export function canonicalId(id: string): string {
  return id.toLowerCase();
}
