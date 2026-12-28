// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it, vi } from "vitest";
import {
  RoamAdmissions,
  ROAM_ADMISSION_MS,
  ROAM_NOTICE_PREFIX,
  ROAM_RECEIPT_MS,
} from "../src/roam-admission.js";
import { PiMeshError } from "@pi-mesh/shared";
import { SessionPresence } from "../src/presence.js";

describe("Roam admission storage", () => {
  it("rejects at capacity, expires at the deadline, and preserves no notice across restart", async () => {
    let now = 0;
    const presence = new SessionPresence({ now: () => now });
    const binding = {
      sessionId: "roam-session",
      endpointEpoch: "broker-epoch",
    };
    presence.register("export", "independent-proof", "secondary", binding);
    const current = presence.roamExport("export")!;
    const sender = { id: "peer-label", kind: "peer" } as const;
    const start = () =>
      new RoamAdmissions(
        presence,
        () => undefined,
        1,
        () => now,
      );
    const pending = start();
    const restart = start();
    const epoch = async () => binding.endpointEpoch;
    const claim = (store: RoamAdmissions, notice: string) =>
      store.claim(
        notice.slice(ROAM_NOTICE_PREFIX.length),
        "export",
        "independent-proof",
        epoch,
      );
    try {
      const first = pending.admit("export", current, sender, "original");
      expect(
        () => pending.admit("export", current, sender, "overflow"),
        "capacity refuses rather than replacing an admission",
      ).toThrow(/capacity/);
      await expect(
        claim(restart, first),
        "restarted agent cannot recover a notice",
      ).rejects.toMatchObject({ code: -32101 });
      now += ROAM_ADMISSION_MS - 1;
      expect(
        (await claim(pending, first)).text,
        "capacity did not evict the earlier eligible record",
      ).toBe("original");
      expect(
        presence.renew("export", "independent-proof", "secondary", binding),
      ).toEqual({ active: true });
      const expired = pending.admit("export", current, sender, "expired");
      now += ROAM_ADMISSION_MS;
      expect(
        presence.isActive("export", "secondary"),
        "expiry proof leaves the export itself live",
      ).toBe(true);
      await expect(
        claim(pending, expired),
        "notice expires at exactly 30 seconds",
      ).rejects.toMatchObject({ code: -32101 });
      const fresh = pending.admit("export", current, sender, "fresh");
      expect(
        (await claim(pending, fresh)).text,
        "an expired admission cannot starve the store",
      ).toBe("fresh");
    } finally {
      pending.close();
      restart.close();
    }
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function receiptFixture(limit = 2) {
  const clock = { now: 0, allowed: true };
  const presence = new SessionPresence({ now: () => clock.now });
  const endpoint = "export";
  const instance = "private-instance";
  const binding = { sessionId: "roam-session", endpointEpoch: "broker-epoch" };
  presence.register(endpoint, instance, "secondary", binding);
  const store = new RoamAdmissions(
    presence,
    (sender) => {
      expect(sender).toEqual({ kind: "peer", id: "original" });
      if (!clock.allowed)
        throw new PiMeshError(-32102, "original sender denied");
    },
    limit,
    () => clock.now,
  );
  const epoch = async () => binding.endpointEpoch;
  const id = (notice: string) => notice.slice(ROAM_NOTICE_PREFIX.length);
  const admit = (deadline?: number) =>
    store.admit(
      endpoint,
      presence.roamExport(endpoint)!,
      { kind: "peer", id: "original" },
      "original input",
      deadline,
    );
  const claim = (notice: string) =>
    store.claim(id(notice), endpoint, instance, epoch, true);
  const ack = (notice: string, token: string, lookup = epoch) =>
    store.ack(id(notice), endpoint, instance, token, lookup);
  const claimed = async () => {
    const notice = admit();
    const { ack_token: token } = await claim(notice);
    expect(token, "successful opt-in claim issues independent proof").toMatch(
      /^[a-f\d-]{36}$/,
    );
    expect(
      token,
      "receipt capability is not the broker correlation ID",
    ).not.toBe(id(notice));
    return { notice, token: token! };
  };
  return {
    clock,
    presence,
    binding,
    endpoint,
    instance,
    store,
    id,
    epoch,
    admit,
    claim,
    ack,
    claimed,
  };
}

describe("Roam acceptance proof", () => {
  it("rejects before claim and binds the one-use capability to the exact admission and export", async () => {
    const f = receiptFixture();
    try {
      const a = await f.claimed();
      const second = f.admit();
      await expect(
        f.ack(second, a.token),
        "ack cannot create a receipt before claim",
      ).rejects.toMatchObject({ code: -32101 });
      const { ack_token: secondToken } = await f.claim(second);
      expect(
        secondToken,
        "a separate admission gets a different token",
      ).not.toBe(a.token);
      await expect(
        f.ack(second, a.token),
        "a capability for another admission cannot ack this one",
      ).rejects.toMatchObject({ code: -32101 });
      f.presence.register("other-export", f.instance, "secondary", f.binding);
      await expect(
        f.store.ack(
          f.id(a.notice),
          "other-export",
          f.instance,
          a.token,
          f.epoch,
        ),
        "another live endpoint cannot ack this admission",
      ).rejects.toMatchObject({ code: -32101 });
      await expect(
        f.store.ack(
          f.id(a.notice),
          f.endpoint,
          "other-instance",
          a.token,
          f.epoch,
        ),
        "the exact private instance is required even with a valid token",
      ).rejects.toMatchObject({ code: -32101 });
      await expect(
        f.ack(a.notice, f.id(a.notice)),
        "the broker correlation ID is not a capability",
      ).rejects.toMatchObject({ code: -32101 });
      await expect(
        f.claim(a.notice),
        "issuing a receipt capability still consumes the input claim",
      ).rejects.toMatchObject({ code: -32101 });
      const epoch = deferred<string>();
      const firstAck = f.ack(a.notice, a.token, () => epoch.promise);
      expect(
        await f.ack(a.notice, a.token).catch((error: unknown) => error),
        "a concurrent duplicate loses while the winner checks the epoch",
      ).toMatchObject({ code: -32101 });
      epoch.resolve(f.binding.endpointEpoch);
      await expect(firstAck).resolves.toEqual({ accepted: true });
      await expect(
        f.ack(a.notice, a.token),
        "proof cannot replay before the waiter consumes it",
      ).rejects.toMatchObject({ code: -32101 });
      await expect(
        f.store.waitForAck(a.notice),
        "proof received before the waiter is retained",
      ).resolves.toBe(true);
      await expect(
        f.store.waitForAck(a.notice),
        "the acceptance result is consumed once",
      ).resolves.toBe(false);
      await expect(
        f.ack(second, secondToken!),
        "negative checks leave the exact matching proof usable",
      ).resolves.toEqual({ accepted: true });
      await expect(f.store.waitForAck(second)).resolves.toBe(true);
    } finally {
      f.store.close();
    }
  });

  it.each([
    "withdraw",
    "re-export",
    "revocation",
    "epoch rebind",
    "close",
    "deadline",
  ] as const)(
    "fails closed if %s wins while ack is checking the epoch",
    async (race) => {
      const f = receiptFixture();
      try {
        const control = await f.claimed();
        const ready = f.store.waitForAck(control.notice);
        await expect(f.ack(control.notice, control.token)).resolves.toEqual({
          accepted: true,
        });
        await expect(
          ready,
          "same export and grant accept before the race",
        ).resolves.toBe(true);
        const { notice, token } = await f.claimed();
        const observed = deferred<string>();
        const waiting = f.store.waitForAck(notice);
        const ack = f.ack(notice, token, () => observed.promise);
        if (race === "withdraw")
          f.store.withdraw(f.presence.roamExport(f.endpoint)!);
        if (race === "re-export") {
          f.presence.withdraw(f.endpoint, f.instance, "secondary");
          expect(
            f.presence.register(f.endpoint, f.instance, "secondary", f.binding),
          ).toEqual({ active: true });
        }
        if (race === "revocation") f.clock.allowed = false;
        if (race === "close") f.store.close();
        if (race === "deadline") f.clock.now = ROAM_RECEIPT_MS;
        if (race === "withdraw" || race === "close")
          await expect(
            waiting,
            `${race} releases sender before broker I/O completes`,
          ).resolves.toBe(false);
        observed.resolve(
          race === "epoch rebind" ? "different epoch" : f.binding.endpointEpoch,
        );
        expect(
          await ack.catch((error: unknown) => error),
          `${race} prevents recording proof`,
        ).toMatchObject({
          code: race === "revocation" ? -32102 : -32101,
        });
        await expect(
          waiting,
          `${race} cannot be reported as accepted`,
        ).resolves.toBe(false);
      } finally {
        f.store.close();
      }
    },
  );

  it("shares the bounded store and does not report recorded proof after withdrawal or grant loss", async () => {
    const f = receiptFixture(1);
    try {
      const { notice, token } = await f.claimed();
      expect(
        () => f.admit(),
        "claimed receipt occupies the same bounded slot",
      ).toThrow(/capacity/);
      await expect(f.ack(notice, token)).resolves.toEqual({ accepted: true });
      f.clock.allowed = false;
      await expect(
        f.store.waitForAck(notice),
        "recheck sender grant when reporting an early proof",
      ).resolves.toBe(false);
      f.clock.allowed = true;
      const next = await f.claimed();
      await expect(f.ack(next.notice, next.token)).resolves.toEqual({
        accepted: true,
      });
      f.store.withdraw(f.presence.roamExport(f.endpoint)!);
      await expect(
        f.store.waitForAck(next.notice),
        "withdrawal retires already-recorded proof before reporting",
      ).resolves.toBe(false);
    } finally {
      f.store.close();
    }
  });

  it.each([undefined, 250])(
    "releases a sender with no proof within the receipt budget (%s)",
    async (deadline) => {
      vi.useFakeTimers();
      const f = receiptFixture();
      try {
        const notice = f.admit(deadline);
        let outcome: boolean | undefined;
        void f.store.waitForAck(notice).then((accepted) => {
          outcome = accepted;
        });
        const budget = deadline ?? ROAM_RECEIPT_MS;
        f.clock.now = budget - 1;
        await vi.advanceTimersByTimeAsync(budget - 1);
        expect(
          outcome,
          "wait remains open before the clipped deadline",
        ).toBeUndefined();
        f.clock.now = budget;
        await vi.advanceTimersByTimeAsync(1);
        expect(
          outcome,
          "wait ends with unknown at the clipped deadline, not at admission expiry",
        ).toBe(false);
        expect(
          (await f.claim(notice)).text,
          "a bounded wait doesn't discard an unclaimed admission",
        ).toBe("original input");
      } finally {
        f.store.close();
        vi.useRealTimers();
      }
    },
  );

  it("keeps late claims compatible but does not issue a late receipt capability", async () => {
    const f = receiptFixture();
    try {
      const late = f.admit(100);
      f.clock.now = 100;
      await expect(
        f.claim(late),
        "the shorter send deadline does not cancel the stored input",
      ).resolves.toEqual({
        session_id: f.binding.sessionId,
        text: "original input",
        sender: { kind: "peer", id: "original" },
      });
      await expect(f.ack(late, f.id(late))).rejects.toMatchObject({
        code: -32101,
      });
      await expect(f.store.waitForAck(late)).resolves.toBe(false);
      const fresh = await f.claimed();
      await expect(f.ack(fresh.notice, fresh.token)).resolves.toEqual({
        accepted: true,
      });
      await expect(f.store.waitForAck(fresh.notice)).resolves.toBe(true);
    } finally {
      f.store.close();
    }
  });
});
