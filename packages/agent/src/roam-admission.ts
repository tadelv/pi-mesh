// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID } from "node:crypto";
import { ErrorCode, PiMeshError } from "@pi-mesh/shared";
import type {
  PresencePrincipal,
  RoamExport,
  SessionPresence,
} from "./presence.js";

export const ROAM_ENDPOINT_PREFIX = "pi-mesh-roam:";
export const ROAM_NOTICE_PREFIX = "pi-mesh-roam-notice:";
export const ROAM_ADMISSION_MS = 30_000;

interface Admission {
  endpointId: string;
  binding: RoamExport;
  sender: PresencePrincipal;
  text: string;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
}

/** No record leaves this process until the destination proves the current export and claims it once. */
export class RoamAdmissions {
  private readonly pending = new Map<string, Admission>();
  private closed = false;

  constructor(
    private readonly presence: SessionPresence,
    private readonly assertAllowed: (sender: PresencePrincipal) => void,
    private readonly limit = 128,
    private readonly now = () => performance.now(),
  ) {}

  admit(
    endpointId: string,
    binding: RoamExport,
    sender: PresencePrincipal,
    text: string,
  ): string {
    if (this.closed || this.pending.size >= this.limit) {
      throw new PiMeshError(
        -32004,
        "Roam admission unavailable or at capacity",
      );
    }
    this.assertAllowed(sender);
    if (this.presence.roamExport(endpointId) !== binding) return refuse();
    let id: string;
    do {
      id = randomUUID();
    } while (this.pending.has(id));
    const timer = setTimeout(() => this.remove(id), ROAM_ADMISSION_MS);
    timer.unref();
    this.pending.set(id, {
      endpointId,
      binding,
      sender,
      text,
      deadline: this.now() + ROAM_ADMISSION_MS,
      timer,
    });
    return `${ROAM_NOTICE_PREFIX}${id}`;
  }

  async claim(
    id: string,
    endpointId: string,
    instanceId: string,
    currentEpoch: () => Promise<string | undefined>,
  ): Promise<{ session_id: string; text: string; sender: PresencePrincipal }> {
    const record = this.pending.get(id);
    if (
      !record ||
      record.endpointId !== endpointId ||
      this.presence.roamExport(endpointId, instanceId) !== record.binding
    )
      return refuse();
    const epoch = await currentEpoch();
    // There is no await from the post-I/O checks through consumption.
    if (
      this.pending.get(id) !== record ||
      this.presence.roamExport(endpointId, instanceId) !== record.binding
    )
      return refuse();
    this.remove(id);
    if (record.deadline <= this.now() || epoch !== record.binding.endpointEpoch)
      return refuse();
    this.assertAllowed(record.sender);
    return {
      session_id: record.binding.sessionId,
      text: record.text,
      sender: record.sender,
    };
  }

  withdraw(binding: RoamExport): void {
    for (const [id, record] of this.pending)
      if (record.binding === binding) this.remove(id);
  }

  close(): void {
    this.closed = true;
    for (const id of this.pending.keys()) this.remove(id);
  }

  private remove(id: string): void {
    const record = this.pending.get(id);
    if (record) clearTimeout(record.timer);
    this.pending.delete(id);
  }
}

function refuse(): never {
  throw new PiMeshError(ErrorCode.UnknownSession, "Roam admission unavailable");
}
