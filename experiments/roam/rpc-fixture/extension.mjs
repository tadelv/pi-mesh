// SPDX-License-Identifier: GPL-3.0-or-later
import {
  Type,
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { readFile, writeFile } from "node:fs/promises";
import { runCheck } from "./check.mjs";
import { cwd, env } from "node:process";
export default function extension(pi) {
  const nonce = env.TRIAL_NONCE;
  if (!nonce) throw Error("Missing isolated nonce");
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
      if (
        inputs.length !== 1 ||
        text(inputs[0]) !== `Run codec suite 5425334 · ${nonce}`
      )
        throw Error("Wrong assignment");
      return fauxAssistantMessage([fauxToolCall("run_codec", {})], {
        stopReason: "toolUse",
      });
    },
    ({ messages }) => {
      const inputs = messages.filter((m) => m.role === "user");
      const ok =
        inputs.length === 2 &&
        text(inputs[1]) === `Include pass and skip counts · ${nonce}` &&
        messages.some(
          (m) =>
            m.role === "toolResult" &&
            m.toolName === "run_codec" &&
            !m.isError &&
            text(m) === `Codec 5425334: 27 passed, 0 skipped · ${nonce}`,
        );
      return fauxAssistantMessage(
        ok ? `27 passed, 0 skipped · ${nonce}` : "Not verified",
      );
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
    name: "run_codec",
    label: "Codec suite",
    description: "Run pinned codec tests once",
    parameters: Type.Object({}),
    async execute(_id, _args, signal, _update, ctx) {
      if (spent) throw Error("Spent");
      spent = true;
      const yes = await ctx.ui.confirm("Run pinned codec suite?", nonce);
      if (!yes || signal?.aborted) throw Error("Declined");
      const tap = await runCheck(cwd(), signal);
      if (signal?.aborted) throw Error("Cancelled");
      const report = JSON.stringify({ nonce, tap });
      await writeFile("report.json", report, { flag: "wx", mode: 0o600 });
      if ((await readFile("report.json", "utf8")) !== report)
        throw Error("Report mismatch");
      return {
        content: [
          {
            type: "text",
            text: `Codec 5425334: 27 passed, 0 skipped · ${nonce}`,
          },
        ],
        details: {},
      };
    },
  });
}
