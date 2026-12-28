// SPDX-License-Identifier: GPL-3.0-or-later
import {
  allow,
  constant,
  defineFacet,
  deny,
  forbidden,
  until,
} from "@earendil-works/pi-roam/v1";
import {
  SessionHarness,
  SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { Claim, Placement, fixture } from "./contract.ts";

// Disposable single-start worker only. Failed or uncertain placement consumes
// the right to try; the stock harness is never called to recover the result.
export default defineFacet((host) => {
  let used = false;
  host.serve(
    Placement,
    ({ session }, _principal, _admitted, self) => {
      const harness = self.registry(SessionHarness),
        settings = self.registry(SessionSettings);
      return {
        place: async ({ conversation, attempt }, ctx) => {
          if (used) throw forbidden("Placement already consumed");

          const opened = await until(harness, (v) => v !== undefined, ctx);
          const active = await until(settings, (v) => v !== undefined, ctx);
          if (
            !opened ||
            opened.closing ||
            !active?.known ||
            active.ended ||
            active.main !== conversation
          )
            throw forbidden("No current conversation");
          const claim = await ctx.get(Claim, { session });
          if (!(await claim.consume({ conversation, attempt }, ctx)))
            throw forbidden("Attempt not permitted");
          used = true;
          const requestId = `mesh.fence-fixture:${attempt}`;
          const id = await opened.submit(
            conversation,
            {
              requestId,
              text: "A delegated attempt needs input.",
              author: {
                kind: "plugin",
                plugin: fixture.name,
                name: "Verified trial",
              },
            },
            ctx,
          );
          const submission = await opened.durable.submission(id, ctx);
          const row = await submission?.status(ctx);
          if (
            !row ||
            row.id !== id ||
            row.type !== "input" ||
            row.conversationId !== conversationId(conversation) ||
            row.requestId !== requestId ||
            !Number.isSafeInteger(id) ||
            id < 1
          )
            throw forbidden("Unverified submission");
          return {
            session,
            conversation,
            requestId,
            submissionId: String(id),
            status: row.status,
          };
        },
      };
    },
    {
      admit: (_params, principal) =>
        constant(
          principal.kind === "server"
            ? allow({})
            : deny("Test controller only"),
        ),
    },
  );
});
