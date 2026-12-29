// SPDX-License-Identifier: GPL-3.0-or-later
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  BACKGROUND_CONTEXT,
  contribute,
  defineFacet,
  Question,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
  Things,
  raiseAsServer,
  ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import { target } from "./target.ts";
import { inboxPlugin as check } from "./plugin.ts";
export default defineFacet((host) => {
  contribute(host, check.id("preflight"), (self) => {
    const runtime = self.registry(ServerRuntime);
    self.open(
      async () => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
          const run = async () => {
            if (
              !target ||
              runtime.value.dataDir !== target ||
              controller.signal.aborted
            )
              return;
            const key = randomUUID();
            try {
              await writeFile(join(target, "m8-inbox-reserved"), key, {
                flag: "wx",
                mode: 0o600,
              });
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
              throw error;
            }
            await runtime.value.host.root(
              async (ctx) => {
                const things = await ctx.get(Things, {});
                const person = await things.owner({}, ctx);
                const result = await raiseAsServer(
                  things,
                  Question,
                  {
                    workspace: await things.pi({}, ctx),
                    by: { kind: "plugin", plugin: check.name },
                    key,
                    lasts: 1800000,
                    to: [person],
                    why: "Inbox sync only. Neither choice starts work or grants access.",
                    input: {
                      question:
                        "M8 Artemis: can you see this question on your phone?",
                      choices: ["Visible on phone", "Skip check"],
                    },
                  },
                  ctx,
                );
                if (result.status !== "open") throw Error("Question not open");
              },
              withAbortSignal(
                AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
                BACKGROUND_CONTEXT,
              ),
            );
          };
          void run().catch(() =>
            console.error("M8 Inbox preflight unavailable; do not retry"),
          );
        }, 1000);
        return () => {
          clearTimeout(timer);
          controller.abort();
        };
      },
      async (close) => close(),
    );
  });
});
