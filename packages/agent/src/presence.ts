// SPDX-License-Identifier: GPL-3.0-or-later

import { performance } from "node:perf_hooks";
import { isIPv4, isIPv6 } from "node:net";

/**
 * M1.3 slice 2 (ADR 0024): volatile session-presence leases.
 *
 * The daemon only keeps a bounded, in-memory map from Pi session id to the
 * current instance holding that session's lease. Nothing here is persisted,
 * no JobRecord is created, and no transcript is written. A lease is live
 * while `now < expires_at` on the monotonic clock; a restart therefore empties
 * the table and clients re-register on the next renew (which answers
 * `{ active: false }`).
 */
export const PRESENCE_LEASE_TTL_MS = 45_000;
export const DEFAULT_MAX_PRESENCE_LEASES = 1_024;

export interface SessionPresenceOptions {
  /** Monotonic clock in milliseconds; defaults to `performance.now`. */
  now?: () => number;
  /** Lease lifetime; defaults to PRESENCE_LEASE_TTL_MS (45 seconds). */
  leaseTtlMs?: number;
  /** Maximum live leases; defaults to DEFAULT_MAX_PRESENCE_LEASES. */
  maxLeases?: number;
}

export interface PresenceOutcome {
  /**
   * Whether this instance holds an active lease for the session after the
   * call. A refusal to displace another instance and a withdraw both answer
   * false without changing another instance's lease.
   */
  active: boolean;
}

export type PresenceBroker = "primary" | "secondary";

export interface RoamExport {
  readonly sessionId: string;
  readonly endpointEpoch: string;
}

interface PresenceLease {
  broker: PresenceBroker;
  instanceId: string;
  expiresAt: number;
  roam?: RoamExport;
}

function sameExport(
  a: RoamExport | undefined,
  b: RoamExport | undefined,
): boolean {
  return a?.sessionId === b?.sessionId && a?.endpointEpoch === b?.endpointEpoch;
}

export class SessionPresence {
  private readonly leases = new Map<string, PresenceLease>();
  private readonly now: () => number;
  private readonly leaseTtlMs: number;
  private readonly maxLeases: number;

  constructor(options: SessionPresenceOptions = {}) {
    this.now = options.now ?? (() => performance.now());
    this.leaseTtlMs = options.leaseTtlMs ?? PRESENCE_LEASE_TTL_MS;
    this.maxLeases = options.maxLeases ?? DEFAULT_MAX_PRESENCE_LEASES;
  }

  register(
    sessionId: string,
    instanceId: string,
    broker: PresenceBroker = "primary",
    roam?: RoamExport,
  ): PresenceOutcome {
    const now = this.now();
    this.prune(now);
    const existing = this.leases.get(sessionId);
    if (existing !== undefined) {
      if (
        existing.instanceId !== instanceId ||
        existing.broker !== broker ||
        !sameExport(existing.roam, roam)
      )
        return { active: false };
      // Re-registering the same instance is an idempotent refresh rather than
      // a second lease.
      existing.expiresAt = now + this.leaseTtlMs;
      return { active: true };
    }
    if (this.leases.size >= this.maxLeases) {
      // Refuse excess registrations instead of evicting a live session.
      return { active: false };
    }
    this.leases.set(sessionId, {
      broker,
      instanceId,
      expiresAt: now + this.leaseTtlMs,
      ...(roam === undefined ? {} : { roam: { ...roam } }),
    });
    return { active: true };
  }

  renew(
    sessionId: string,
    instanceId: string,
    broker: PresenceBroker = "primary",
    roam?: RoamExport,
  ): PresenceOutcome {
    const now = this.now();
    this.prune(now);
    const existing = this.leases.get(sessionId);
    if (
      existing === undefined ||
      existing.instanceId !== instanceId ||
      existing.broker !== broker ||
      !sameExport(existing.roam, roam)
    ) {
      return { active: false };
    }
    existing.expiresAt = now + this.leaseTtlMs;
    return { active: true };
  }

  withdraw(
    sessionId: string,
    instanceId: string,
    broker: PresenceBroker = "primary",
  ): PresenceOutcome {
    const now = this.now();
    this.prune(now);
    const existing = this.leases.get(sessionId);
    if (
      existing === undefined ||
      existing.instanceId !== instanceId ||
      existing.broker !== broker
    ) {
      // A stale or expired instance cannot remove its replacement.
      return { active: false };
    }
    this.leases.delete(sessionId);
    return { active: false };
  }

  /**
   * Whether `sessionId` currently holds a live lease. This is the single
   * predicate M1.3 visibility filtering reads: an unregistered, withdrawn
   * (opted-out) or expired session has no active lease and is therefore
   * hidden from agent-facing live views. Pruning happens first so an expired
   * entry is never observable as live.
   */
  isActive(sessionId: string, broker: PresenceBroker = "primary"): boolean {
    const now = this.now();
    this.prune(now);
    return this.leases.get(sessionId)?.broker === broker;
  }

  /** The object identity changes when an export expires or is withdrawn. */
  roamExport(endpointId: string, instanceId?: string): RoamExport | undefined {
    this.prune(this.now());
    const lease = this.leases.get(endpointId);
    if (
      lease?.broker !== "secondary" ||
      (instanceId !== undefined && instanceId !== lease.instanceId)
    )
      return undefined;
    return lease.roam;
  }

  private prune(now: number): void {
    for (const [sessionId, lease] of this.leases) {
      if (lease.expiresAt <= now) this.leases.delete(sessionId);
    }
  }
}

export type PresencePrincipalKind = "peer" | "control";

export interface PresencePrincipal {
  readonly kind: PresencePrincipalKind;
  readonly id: string;
}

/**
 * M1.3 slice 3 (ADR 0024): whether a live job may be shown to a principal.
 *
 * An authenticated agent peer sees a job only while the job's Pi session
 * holds an active presence lease (registered, not opted out, not expired).
 * Unregistered/legacy jobs, expired leases and opted-out jobs are hidden.
 * A paired control principal is preserved as the authorized origin only when
 * the job was actually created by a paired control with that exact id
 * (`originKind === "control"`), regardless of the lease (the originating
 * human retains view/control); a matching label with the wrong origin kind is
 * never promoted. Any other live job follows the same active-lease rule. Job
 * lifecycle tracking and `session.abort`/`process.stop` are deliberately not
 * filtered here.
 */
export function jobVisibleToPrincipal(
  principal: PresencePrincipal,
  job: {
    peerId: string;
    originKind?: PresencePrincipalKind;
    sessionId?: string;
  },
  presence: SessionPresence,
): boolean {
  if (
    principal.kind === "control" &&
    job.originKind === "control" &&
    job.peerId === principal.id
  ) {
    return true;
  }
  return job.sessionId !== undefined && presence.isActive(job.sessionId);
}

/**
 * M1.3 slice 4 (ADR 0024): whether a principal may drive a known job's turn
 * (`session.steer`, `session.set_model`). A direct local non-mesh call has no
 * principal and is unchanged. A remote caller is allowed while the job's Pi
 * session holds an active presence lease (active collaboration). For an
 * inactive, unregistered or expired lease this fails closed unless the caller
 * is the job's ACTUAL paired-control origin with the exact stored id and the
 * execution grant has already passed the one dispatch gate. A swarm label is
 * never promoted to a paired origin; a swarm-origin job has no authenticated
 * human origin. Emergency `session.abort`/`process.stop` do not use this.
 */
export function jobWorkControlAllowed(
  principal: PresencePrincipal | undefined,
  job: {
    peerId: string;
    originKind?: PresencePrincipalKind;
    sessionId?: string;
  },
  presence: SessionPresence,
): boolean {
  if (principal === undefined) return true;
  if (job.sessionId !== undefined && presence.isActive(job.sessionId)) {
    return true;
  }
  return (
    principal.kind === "control" &&
    job.originKind === "control" &&
    job.peerId === principal.id
  );
}

/**
 * Whether an actual socket remote address is loopback. A missing address is
 * not loopback: an absent transport is refused rather than assumed local.
 */
export function isLoopbackRemoteAddress(address: string | undefined): boolean {
  if (typeof address !== "string" || address.length === 0) return false;
  const bare = address.startsWith("::ffff:") ? address.slice(7) : address;
  if (isIPv6(bare)) return bare === "::1";
  if (!isIPv4(bare)) return false;
  return bare.startsWith("127.");
}
