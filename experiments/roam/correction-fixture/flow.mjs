// SPDX-License-Identifier: GPL-3.0-or-later
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import { inboxSteer } from "../fence-fixture/inbox.mjs";
import { Placement } from "../fence-fixture/contract.ts";
import { verifyPrivateTarget } from "../fence-fixture/destination.mjs";
import { Result } from "./contract.ts";

// Only the isolated, conditional model may produce this fixed receipt.
export function correctedControl(dest) {
  return async (...args) => {
    const { host } = dest;
    const worker = host.currentWorker(host.session);
    const same = () =>
      worker &&
      worker === host.currentWorker(host.session) &&
      host.starts.length === 1;
    if (!same()) throw Error("Missing original worker");
    const result = await dest.controls["roam.steer"](...args);
    if ((await dest.observed()) !== false)
      throw Error("Unexpected work report");
    await verifyPrivateTarget(host);
    const summary = await host.root(async (ctx) => {
      if (!same()) throw Error("Lost worker");
      const target = { conversation: host.conversation };
      const audit = await (
        await ctx.get(Placement, { session: host.session })
      ).audit(target, ctx);
      const answer = await (
        await ctx.get(SessionControl, { session: host.session })
      ).answer({ ...target, entries: 30 }, ctx);
      return { audit, answer };
    });
    const { audit, answer } = summary;
    if (
      !same() ||
      audit.inputs !== "2" ||
      audit.text !== "Apply the isolated correction." ||
      audit.queued !== "0" ||
      answer.state !== "idle" ||
      answer.answers.length !== 1 ||
      answer.answers[0].text !== "Corrected marker: GREEN"
    )
      throw Error("Correction not verified");
    return result;
  };
}

// One disposable owner/server and one attempt only. No page mutation method.
export function correctionView(dir) {
  let attempt, settle;
  const completed = new Promise((resolve) => {
    settle = resolve;
  });
  const facet = defineFacet((host) => {
    host.serve(
      Result,
      (_, principal, _admitted, self) => {
        if (!attempt || principal.kind !== "person")
          throw Error("No correction staged");
        const receipt = self.writable({ attempt, status: "waiting" });
        completed.then((status) => receipt.set({ attempt, status }));
        return { receipt: self.derive([receipt], ([value]) => value) };
      },
      { admit: admitOwner },
    );
  });
  return {
    dir,
    facet: { name: "test.correction-view", facet },
    async offer(origin, caller, link, accepted, allowed, signal) {
      if (attempt) throw Error("Already offered");
      attempt = accepted.attempt_id;
      const { request, done } = await inboxSteer(
        origin,
        caller,
        link,
        accepted,
        allowed,
        signal,
      );
      return {
        request,
        done: done.then(async (state) => {
          let status = "unknown";
          try {
            await verifyPrivateTarget(origin);
            if (!signal.aborted && ["denied", "steered"].includes(state))
              status = state;
          } catch {
            /* No positive receipt after lost access. */
          }
          settle(status);
          return status;
        }),
      };
    },
  };
}
