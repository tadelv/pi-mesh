// SPDX-License-Identifier: GPL-3.0-or-later
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  defineExtension,
  GenerationTask,
  hook,
  WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins } from "@earendil-works/pi-roam/v1/worker/harness";
import { Feed, reader, type Page } from "./contract.ts";
import { projectText } from "./project.ts";
export default defineFacet((host) => {
  contribute(host, reader.id("observer"), (self) => {
    const runtime = self.registry(WorkerRuntime);
    self.contribute(HarnessPlugins, [
      defineExtension({
        name: reader.id("save"),
        hooks: [
          hook(GenerationTask, {
            onRunEnd: async (end, api, context) => {
              if (end.kind !== "answered" || end.reason !== "answer") return;
              try {
                const main = conversationKey(api.conversationId);
                await runtime.value.host.root(async (ctx) => {
                  const feed = await ctx.get(Feed, {});
                  const person = await feed.select({ main }, ctx);
                  if (!person) return;
                  const page = await api.entries(
                    { order: "descending", maxEntryId: end.answer },
                    50,
                    undefined,
                    context,
                  );
                  if (page.items[0]?.id !== end.answer) return;
                  const rows: Page["rows"] = [];
                  for (const entry of [...page.items].reverse()) {
                    const row = projectText(entry, person);
                    if (row) rows.push(row);
                    else if (rows.at(-1)?.role !== "Omitted")
                      rows.push({ role: "Omitted", text: "Entries omitted" });
                  }
                  if (rows.at(-1)?.role === "Assistant")
                    await feed.publish(
                      {
                        main,
                        answer: end.answer,
                        earlier: page.next !== undefined,
                        rows,
                      },
                      ctx,
                    );
                }, context);
              } catch {
                /* Best effort only. Do not retry or report raw content. */
              }
            },
          }),
        ],
      }),
    ]);
  });
});
