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
import {
  inputAuthor,
  conversationId,
} from "@earendil-works/pi-roam/v1/harness";
import { Claim, Placement, fixture } from "./contract.ts";

// Disposable single-start worker only. Failed or uncertain placement consumes
// the right to try; the stock harness is never called to recover the result.
export default defineFacet((host) => {
  let proof:
    | ((
        context: import("@earendil-works/pi-roam/v1").Context,
      ) => Promise<{ id: number; entry: number; answer: number }>)
    | undefined;
  host.serve(
    Placement,
    ({ session }, _principal, _admitted, self) => {
      const harness = self.registry(SessionHarness),
        settings = self.registry(SessionSettings);

      return {
        audit: async ({ conversation }, ctx) => {
          const open = harness.value;
          const found = await open?.durable.conversation(
            conversationId(conversation),
            ctx,
          );
          if (!found) throw forbidden("Missing test conversation");
          const settled = await proof?.(ctx);
          return found.commit(async (tx) => {
            const page = await tx.scanEntries(
              { conversationId: found.id, order: "descending" },
              50,
            );
            if (page.next !== undefined)
              throw forbidden("Unexpected history overflow");
            const inputs = page.items.filter((e) => inputAuthor(e));
            const answers = page.items.filter(
              (e) => e.model?.[0]?.role === "assistant",
            );
            const message = inputs[0]?.model?.[0];
            const author = inputAuthor(inputs[0]);
            const part =
              message?.role === "user" &&
              Array.isArray(message.content) &&
              message.content.length === 2
                ? message.content[1]
                : undefined;
            return {
              inputs: String(inputs.length),
              answers: String(answers.length),
              submissionId:
                settled &&
                inputs[0]?.id === settled.entry &&
                answers[0]?.id === settled.answer
                  ? String(settled.id)
                  : "",
              text: part?.type === "text" ? part.text : "",
              plugin: author?.kind === "plugin" ? author.plugin : "",
            };
          }, ctx);
        },
        place: async ({ conversation, attempt }, ctx) => {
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
          const grant = await claim.consume({ conversation, attempt }, ctx);
          if (grant === "denied") throw forbidden("Attempt not permitted");

          const requestId = `mesh.fence-fixture:${attempt}`;
          const id = await opened.submit(
            conversation,
            {
              requestId,
              text:
                grant === "continuation"
                  ? "A delegated attempt needs input."
                  : "Report the isolated test decision.",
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
          proof = async (context) => {
            const record = await submission!.status(context);
            if (record.type !== "input" || record.status !== "done")
              throw forbidden("Not answered");
            return {
              id: record.id,
              entry: record.entry,
              answer: record.answer,
            };
          };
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
