// SPDX-License-Identifier: GPL-3.0-or-later
import { contribute, defineFacet, obj } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  defineExtension,
  WorkerRuntime,
} from "@earendil-works/pi-roam/v1/worker";
import {
  HarnessPlugins,
  SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { meshPlugin } from "./plugin.ts";
import { Check } from "./contract.ts";
export default defineFacet((host) => {
  contribute(host, meshPlugin.id("run-check"), (self) => {
    const runtime = self.registry(WorkerRuntime),
      settings = self.registry(SessionSettings);
    self.contribute(HarnessPlugins, [
      defineExtension({
        name: meshPlugin.id("offline"),
        tools: [
          {
            ...{ direct: true, scope: "main" },
            name: "artemis_codec_check",
            callers: ["model"],
            description:
              "Only when explicitly requested in a private pi-mesh conversation: ask the owner in Inbox to run the fixed 27 codec checks on Artemis. One attempt per session. Never retry.",
            parameters: obj({}),
            execute: async (_, api, ctx) => {
              const main = conversationKey(api.conversationId);
              const current = () => {
                const row = settings.value;
                return (
                  row?.known &&
                  !row.ended &&
                  row.main === main &&
                  !ctx.abortSignal?.aborted
                );
              };
              let text = "Check unavailable or unconfirmed. Do not retry.";
              if (current() && api.caller === "model" && ctx.abortSignal) {
                try {
                  const { session, host: worker } = runtime.value;
                  const result = await worker.root(
                    async (root) =>
                      (await root.get(Check, { session })).run(
                        { main, call: api.callId },
                        root,
                      ),
                    ctx,
                  );
                  if (current()) text = result;
                } catch {
                  /* No retry of uncertain calls. */
                }
              }
              return { output: [{ type: "text", text }] };
            },
          },
        ],
      }),
    ]);
  });
});
