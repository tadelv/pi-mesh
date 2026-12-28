// SPDX-License-Identifier: GPL-3.0-or-later

import { randomUUID, timingSafeEqual } from "node:crypto";
import { ErrorCode, PiMeshError } from "@pi-mesh/shared";
import type {
  PresencePrincipal,
  RoamExport,
  SessionPresence,
} from "./presence.js";

export const ROAM_ENDPOINT_PREFIX = "pi-mesh-roam:";
export const ROAM_NOTICE_PREFIX = "pi-mesh-roam-notice:";
export const ROAM_ADMISSION_MS = 30_000;
export const ROAM_SEND_MS = 4_500;
export const ROAM_RECEIPT_MS = 2_500;

type AdmissionState =
  | { phase: "pending"; text: string; returnTicket?: string }
  | { phase: "claimed"; token: string }
  | { phase: "checking" | "accepted" };

interface Admission {
  endpointId: string;
  binding: RoamExport;
  sender: PresencePrincipal;
  state: AdmissionState;
  deadline: number;
  timer: ReturnType<typeof setTimeout>;
  receipt: {
    deadline: number;
    done: Promise<void>;
    finish: () => void;
  };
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
    sendDeadline = Infinity,
    returnTicket?: string,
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
    const now = this.now();
    const timer = setTimeout(() => this.remove(id), ROAM_ADMISSION_MS);
    timer.unref();
    const deadline = Math.min(now + ROAM_RECEIPT_MS, sendDeadline);
    let finish!: () => void;
    const done = new Promise<void>((resolve) => {
      const receiptTimer = setTimeout(
        () => {
          const record = this.pending.get(id);
          // Expiry retires the receipt, not an ADR 0037 input still awaiting claim.
          if (record?.state.phase !== "pending") this.remove(id);
          resolve();
        },
        Math.max(0, deadline - now),
      );
      receiptTimer.unref();
      finish = () => {
        clearTimeout(receiptTimer);
        resolve();
      };
    });
    this.pending.set(id, {
      endpointId,
      binding,
      sender,
      state: {
        phase: "pending",
        text,
        ...(returnTicket ? { returnTicket } : {}),
      },
      deadline: now + ROAM_ADMISSION_MS,
      timer,
      receipt: { deadline, done, finish },
    });
    return `${ROAM_NOTICE_PREFIX}${id}`;
  }

  async claim(
    id: string,
    endpointId: string,
    instanceId: string,
    currentEpoch: () => Promise<string | undefined>,
    wantAck = false,
  ): Promise<{
    session_id: string;
    text: string;
    sender: PresencePrincipal;
    ack_token?: string;
    return_ticket?: string;
  }> {
    const record = this.pending.get(id);
    if (
      record?.state.phase !== "pending" ||
      !this.matches(record, endpointId, instanceId)
    )
      return refuse();
    const epoch = await currentEpoch();
    // There is no await from the post-I/O checks through consumption.
    if (
      this.pending.get(id) !== record ||
      record.state.phase !== "pending" ||
      !this.matches(record, endpointId, instanceId)
    )
      return refuse();
    const { text, returnTicket } = record.state;
    const ackToken =
      wantAck && this.now() < record.receipt.deadline
        ? randomUUID()
        : undefined;
    if (ackToken === undefined) this.remove(id);
    else record.state = { phase: "claimed", token: ackToken };
    try {
      if (
        record.deadline <= this.now() ||
        epoch !== record.binding.endpointEpoch
      )
        return refuse();
      this.assertAllowed(record.sender);
    } catch (error) {
      this.remove(id);
      throw error;
    }
    return {
      session_id: record.binding.sessionId,
      text,
      sender: record.sender,
      ...(returnTicket ? { return_ticket: returnTicket } : {}),
      ...(ackToken === undefined ? {} : { ack_token: ackToken }),
    };
  }

  async ack(
    id: string,
    endpointId: string,
    instanceId: string,
    token: string,
    currentEpoch: (deadline: number) => Promise<string | undefined>,
  ): Promise<{ accepted: true }> {
    const record = this.pending.get(id);
    if (
      record?.state.phase !== "claimed" ||
      !this.matches(record, endpointId, instanceId) ||
      record.receipt.deadline <= this.now() ||
      token.length !== record.state.token.length ||
      !timingSafeEqual(
        Buffer.from(token, "ascii"),
        Buffer.from(record.state.token, "ascii"),
      )
    )
      return refuse();
    // Reserve the one-time token before I/O, then recheck everything that may change.
    record.state = { phase: "checking" };
    try {
      const epoch = await currentEpoch(record.receipt.deadline);
      if (
        this.pending.get(id) !== record ||
        !this.matches(record, endpointId, instanceId) ||
        record.receipt.deadline <= this.now() ||
        epoch !== record.binding.endpointEpoch
      )
        return refuse();
      this.assertAllowed(record.sender);
      record.state = { phase: "accepted" };
      record.receipt.finish();
      return { accepted: true };
    } catch (error) {
      if (this.pending.get(id) === record) this.remove(id);
      throw error;
    }
  }

  async waitForAck(notice: string): Promise<boolean> {
    const id = notice.slice(ROAM_NOTICE_PREFIX.length);
    const record = this.pending.get(id);
    if (!record) return false;
    await record.receipt.done;
    if (this.pending.get(id) !== record || record.state.phase !== "accepted")
      return false;
    this.remove(id);
    if (
      this.now() >= record.receipt.deadline ||
      this.presence.roamExport(record.endpointId) !== record.binding
    )
      return false;
    try {
      this.assertAllowed(record.sender);
      return true;
    } catch {
      return false;
    }
  }

  private matches(
    record: Admission,
    endpointId: string,
    instanceId: string,
  ): boolean {
    return (
      record.endpointId === endpointId &&
      this.presence.roamExport(endpointId, instanceId) === record.binding
    );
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
    if (!record) return;
    this.pending.delete(id);
    clearTimeout(record.timer);
    record.receipt.finish();
  }
}

function refuse(): never {
  throw new PiMeshError(ErrorCode.UnknownSession, "Roam admission unavailable");
}
