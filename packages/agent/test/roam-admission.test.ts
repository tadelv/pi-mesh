// SPDX-License-Identifier: GPL-3.0-or-later
import { describe, expect, it } from "vitest";
import {
  RoamAdmissions,
  ROAM_ADMISSION_MS,
  ROAM_NOTICE_PREFIX,
} from "../src/roam-admission.js";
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
