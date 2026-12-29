// SPDX-License-Identifier: GPL-3.0-or-later
import {
  allow,
  deny,
  constant,
  defineFacet,
  forbidden,
} from "@earendil-works/pi-roam/v1";
import {
  conversationId,
  inputAuthor,
} from "@earendil-works/pi-roam/v1/harness";
import {
  SessionHarness,
  SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { InboxDoc } from "@earendil-works/pi-roam/v1/worker";
import { Delivery, planner, plan, ready, summary, answer } from "./contract.ts";
function requirePlan(ok: unknown): asserts ok {
  if (!ok) throw forbidden("Not the original settled plan");
}
export default defineFacet((host) => {
  let spent = false;
  host.serve(
    Delivery,
    ({ session }, _principal, _a, self) => {
      const harness = self.registry(SessionHarness),
        settings = self.registry(SessionSettings);
      return {
        place: async (
          { conversation, requestId, owner, input, reply },
          ctx,
        ) => {
          requirePlan(!spent);
          spent = true;
          const open = harness.value;
          requirePlan(open && !open.closing);
          const found = await open.durable.conversation(
            conversationId(conversation),
            ctx,
          );
          requirePlan(found);
          async function verify(result?: { entry: number; answer: number }) {
            requirePlan(
              open &&
                found &&
                !(await open.durable.snapshot(InboxDoc, found.id, ctx))?.items
                  .length,
            );
            await found.commit(async (tx) => {
              const page = await tx.scanEntries(
                {
                  conversationId: conversationId(conversation),
                  order: "ascending",
                },
                50,
              );
              const log = page.items.filter(
                (e) => e.kind !== "pi.system" && e.model?.length,
              );
              requirePlan(!page.next && log.length === (result ? 4 : 2));
              const first = log[0],
                second = log[1];
              requirePlan(
                first &&
                  second &&
                  String(first.id) === input &&
                  String(second.id) === reply,
              );
              const person = inputAuthor(first);
              requirePlan(person?.kind === "person" && person.person === owner);
              if (result) {
                const notice = log[2];
                requirePlan(
                  notice &&
                    notice.id === result.entry &&
                    log[3]?.id === result.answer,
                );
                const author = inputAuthor(notice);
                requirePlan(
                  author?.kind === "plugin" && author.plugin === planner.name,
                );
              }
              for (const [i, row] of log.entries()) {
                const m = row.model?.[0];
                requirePlan(
                  row.model?.length === 1 &&
                    m &&
                    (i % 2
                      ? m.role === "assistant" && m.stopReason === "stop"
                      : m.role === "user") &&
                    typeof m.content !== "string" &&
                    m.content.length === (i % 2 ? 1 : 2),
                );
                const text = m.content.at(-1);
                requirePlan(
                  text?.type === "text" &&
                    text.text === [plan, ready, summary, answer][i],
                );
              }
            }, ctx);
            const current = settings.value;
            requirePlan(
              current?.known &&
                !current.ended &&
                current.main === conversation &&
                !open.closing &&
                harness.value === open,
            );
          }
          await verify();
          const key = `mesh.plan:${requestId}`;
          const id = await open.submit(
            conversation,
            {
              requestId: key,
              text: summary,
              author: {
                kind: "plugin",
                plugin: planner.name,
                name: "Verified codec result",
              },
            },
            ctx,
          );
          const handle = await open.durable.submission(id, ctx);
          requirePlan(handle && (await handle.status(ctx)).status !== "queued");
          const row = await handle.wait(ctx);
          requirePlan(
            row.type === "input" &&
              row.status === "done" &&
              row.id === id &&
              row.conversationId === found.id &&
              row.requestId === key,
          );
          await verify(row);
          return { requestId, session, conversation, submissionId: String(id) };
        },
      };
    },
    {
      admit: (_, who) =>
        constant(
          who.kind === "server" ? allow({ granted: [] }) : deny("Server only"),
        ),
    },
  );
});
