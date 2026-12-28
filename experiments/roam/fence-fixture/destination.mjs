// SPDX-License-Identifier: GPL-3.0-or-later
import { realpath } from "node:fs/promises";
import { until, Workspace } from "@earendil-works/pi-roam/v1";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { Fence, Placement, fixture } from "./contract.ts";
import { makeHost } from "./host.mjs";

// ADR 0050. One immutable approval in one disposable installation, never a
// caller-selected session or prompt. No browser, env var or plugin entrypoint.
export async function makeDestination(
  t,
  { peer, destinationId, delegation_id, attempt_id },
  script,
) {
  if (!destinationId || !peer || peer === destinationId)
    throw Error("Distinct pinned peers required");
  let withdrawn = false,
    consumed = false,
    check;
  const host = await makeHost(
    t,
    async (target) => {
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
    },
    script ?? [
      '\u0001call report_attempt {"kind":"input-required"}',
      "Isolated report finished",
    ],
  );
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
  let observation;
  return {
    host,
    observed: () => observation,
    async read(caller, request, submission, recheck) {
      if (
        withdrawn ||
        caller !== peer ||
        request.delegation_id !== delegation_id ||
        request.attempt_id !== attempt_id
      )
        return refuse();
      recheck();
      await verifyTarget();
      const report = await root(async (ctx) =>
        (await ctx.get(Fence, {})).readReport(
          { ...ref, delegation: delegation_id, submission },
          ctx,
        ),
      );
      if (withdrawn) return refuse();
      recheck();
      return (
        report && {
          delegationId: delegation_id,
          attemptId: attempt_id,
          peerId: destinationId,
          sessionId: session,
          submissionId: submission,
          revision: 1,
          outcome: report,
        }
      );
    },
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
      const { promise, resolve, reject } = Promise.withResolvers();
      observation = root(async (ctx) => {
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
          resolve({
            delegation_id,
            attempt_id,
            session_id: session,
            submission_id: receipt.submissionId,
          });
          // Retain original demand only; no status read can start a worker.
          const evidence = await placement.audit({ conversation }, ctx);
          if (
            evidence.outcome === "unknown" ||
            evidence.submissionId !== receipt.submissionId ||
            evidence.plugin !== fixture.name ||
            evidence.text !== "Report the isolated test decision."
          )
            return false;
          await verifyTarget();
          if (withdrawn) return false;
          recheck();
          return await fence.publish(
            {
              ...ref,
              delegation: delegation_id,
              submission: receipt.submissionId,
              kind: evidence.outcome,
            },
            ctx,
          );
        } finally {
          check = undefined;
        }
      }).catch((error) => {
        reject(error);
        return false;
      });
      return promise;
    },
  };
}
