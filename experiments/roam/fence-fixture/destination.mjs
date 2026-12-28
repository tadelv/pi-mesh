// SPDX-License-Identifier: GPL-3.0-or-later
import { realpath } from "node:fs/promises";
import { until, Workspace } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { Fence, Placement } from "./contract.ts";
import { makeHost } from "./host.mjs";

// ADR 0050. One immutable approval in one disposable installation, never a
// caller-selected session or prompt. No browser, env var or plugin entrypoint.
export async function makeDestination(t, { peer, delegation_id, attempt_id }) {
  let withdrawn = false,
    consumed = false,
    check;
  const host = await makeHost(t, async (target) => {
    const recheck = check;
    if (
      !recheck ||
      withdrawn ||
      target.session !== session ||
      target.conversation !== conversation ||
      target.attempt !== attempt_id ||
      target.peer !== peer
    )
      return "denied";
    check = undefined;
    await verifyTarget();
    if (withdrawn) return "denied";
    recheck();
    return "task";
  });
  const { root, session, conversation, project, machine, folder, provider } =
    host;
  const ref = { peer, session, conversation, attempt: attempt_id };
  const refuse = () => {
    throw Error("Destination approval unavailable");
  };
  async function verifyTarget() {
    if (withdrawn || (await realpath(folder)) !== folder) return refuse();
    await root(async (ctx) => {
      const projectRef = await ctx.get(Workspace, { workspace: project });
      const entries = await until(projectRef.children, () => true, ctx);
      const matches = entries.rows.filter(
        (r) => r.workspace === session && r.kind === SessionWorkspace.name,
      );
      const presence = matches[0]?.presence;
      if (
        matches.length !== 1 ||
        presence?.kind !== "present" ||
        presence.access.private !== true ||
        presence.access.count !== 0 ||
        presence.access.elevated !== 0
      )
        return refuse();
      const current = await host.inspect(ctx);
      if (
        current.main !== conversation ||
        current.model?.provider !== provider ||
        current.model?.model !== "faux-1" ||
        current.model?.thinking !== "off" ||
        current.location?.machine !== machine ||
        current.location?.folder !== folder
      )
        return refuse();
    });
  }
  return {
    host,
    withdraw() {
      withdrawn = true;
      check = undefined;
    },
    async stop() {
      withdrawn = true;
      check = undefined;
      return root(async (ctx) => (await ctx.get(Fence, {})).terminal(ref, ctx));
    },
    async place(caller, request, recheck) {
      if (
        withdrawn ||
        consumed ||
        caller !== peer ||
        request.delegation_id !== delegation_id ||
        request.attempt_id !== attempt_id
      )
        return refuse();
      consumed = true;
      await verifyTarget();
      return root(async (ctx) => {
        const fence = await ctx.get(Fence, {});
        if (withdrawn) return refuse();
        recheck();
        if (!(await fence.reserve(ref, ctx))) return refuse();
        if (withdrawn) {
          await fence.terminal(ref, ctx);
          return refuse();
        }
        check = recheck;
        try {
          const placement = await ctx.get(Placement, { session });
          const receipt = await placement.place(
            { conversation, attempt: attempt_id },
            ctx,
          );
          if (
            receipt.requestId !== `mesh.fence-fixture:${attempt_id}` ||
            receipt.session !== session ||
            receipt.conversation !== conversation ||
            !["queued", "placed", "done"].includes(receipt.status)
          )
            return refuse();
          return {
            delegation_id,
            attempt_id,
            session_id: session,
            submission_id: receipt.submissionId,
          };
        } finally {
          check = undefined;
        }
      });
    },
  };
}
