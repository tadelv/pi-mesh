// SPDX-License-Identifier: GPL-3.0-or-later
import {
  Type,
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { readFile, writeFile } from "node:fs/promises";
import { env } from "node:process";
export default function extension(pi) {
  const nonce = env.TRIAL_MARKER;
  if (!nonce) throw Error("Missing isolated marker");
  const faux = fauxProvider({
    provider: "mesh-offline",
    api: "mesh-offline",
    models: [{ id: "offline" }],
  });
  const text = (m) =>
    typeof m.content === "string"
      ? m.content
      : m.content
          .filter((p) => p.type === "text")
          .map((p) => p.text)
          .join("");
  faux.setResponses([
    ({ messages }) => {
      const inputs = messages.filter((m) => m.role === "user");
      if (inputs.length !== 1 || text(inputs[0]) !== `Check ${nonce}`)
        throw Error("Wrong assignment");
      return fauxAssistantMessage([fauxToolCall("check_marker", {})], {
        stopReason: "toolUse",
      });
    },
    ({ messages }) => {
      const inputs = messages.filter((m) => m.role === "user");
      const ok =
        inputs.length === 2 &&
        text(inputs[1]) === `Use green ${nonce}` &&
        messages.some(
          (m) =>
            m.role === "toolResult" &&
            m.toolName === "check_marker" &&
            !m.isError &&
            text(m) === `Recorded ${nonce}`,
        );
      return fauxAssistantMessage(ok ? `Green ${nonce}` : "Not verified");
    },
  ]);
  pi.registerProvider("mesh-offline", {
    name: "Isolated",
    baseUrl: "http://127.0.0.1:1",
    apiKey: "unused",
    api: "mesh-offline",
    models: faux.models,
    streamSimple: faux.provider.streamSimple,
  });
  let spent = false;
  pi.registerTool({
    name: "check_marker",
    label: "Marker",
    description: "Record this test marker once",
    parameters: Type.Object({}),
    async execute(_id, _args, signal, _update, ctx) {
      if (spent) throw Error("Spent");
      spent = true;
      const yes = await ctx.ui.confirm("Record marker?", nonce);
      if (!yes || signal?.aborted) throw Error("Declined");
      await writeFile("approved.txt", nonce, { flag: "wx", mode: 0o600 });
      if ((await readFile("approved.txt", "utf8")) !== nonce)
        throw Error("Marker mismatch");
      return {
        content: [{ type: "text", text: `Recorded ${nonce}` }],
        details: {},
      };
    },
  });
}
