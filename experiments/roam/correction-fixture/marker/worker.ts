// SPDX-License-Identifier: GPL-3.0-or-later
// Offline conditional marker for the isolated steering fixture.
import { defineFacet, type Provider } from "@earendil-works/pi-roam/v1";
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-roam/v1/worker";
import { thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { Local, model } from "./contract.ts";
export default defineFacet((_host, self) => {
  thingHarness(self, Local);
  self.contribute(ModelProviderCode, [
    {
      kind: Local.name,
      load: async () => {
        const faux = fauxProvider({ provider: model.provider });
        const stream: Provider["streamSimple"] = (model, context, options) => {
          const rows = context.messages.filter((m) => m.role !== "system");
          const users = rows
            .filter((m) => m.role === "user")
            .map((m) =>
              typeof m.content === "string"
                ? m.content
                : m.content.filter((p) => p.type === "text").at(-1)?.text,
            );
          const task = users[0] === "Report the isolated test decision.";
          const corrected =
            task &&
            users.length === 2 &&
            users[1] === "Apply the isolated correction." &&
            rows.some(
              (m) =>
                m.role === "toolResult" &&
                m.toolName === "hold_test" &&
                !m.isError,
            );
          const answer =
            task && rows.length === 1
              ? fauxAssistantMessage([fauxToolCall("hold_test", {})], {
                  stopReason: "toolUse",
                })
              : fauxAssistantMessage(
                  corrected
                    ? "Corrected marker: GREEN"
                    : "Original marker: RED",
                );
          faux.setResponses([answer]);
          return faux.provider.streamSimple(model, context, options);
        };
        return { ...faux.provider, streamSimple: stream };
      },
    },
  ]);
});
