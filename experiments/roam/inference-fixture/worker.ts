// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import {
  defineFacet,
  contribute,
  forbidden,
  oneOf,
  obj,
  uuidv7,
  type Provider,
} from "@earendil-works/pi-roam/v1";
import {
  createAssistantMessageEventStream,
  hook,
  ToolTask,
  defineExtension,
  type AssistantMessage,
} from "@earendil-works/pi-roam/v1/worker";
import {
  HarnessPlugins,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import { Local, trial, model } from "./contract.ts";
import { reporter } from "./approval.ts";
import { writeFile } from "node:fs/promises";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { conversationId } from "@earendil-works/pi-roam/v1/harness";
import { mode, nonce, witness } from "./scenario.ts";
import { exchange } from "./transport.ts";
import type { Phase } from "./codec.ts";

export default defineFacet((host, facet) => {
  thingHarness(facet, Local);
  contribute(host, trial.id("only"), (self) => {
    let next: Phase | undefined =
      mode === "declare" || mode === "delegate"
        ? "declare"
        : mode === "text"
          ? "text"
          : undefined;
    let call: string | undefined,
      grant: ReturnType<typeof reporter> | undefined;
    const settings = self.registry(SessionSettings);
    const main = () => {
      const current = settings.value;
      if (!current?.known || current.ended || !current.main)
        throw forbidden("Not a current main");
      return conversationId(current.main);
    };
    const mark = async (event: Phase | "report") => {
      if (!witness) throw Error();
      await writeFile(`${witness}/${event}`, "1", { flag: "wx", mode: 0o600 });
    };
    const stream: Provider["streamSimple"] = (selected, context, options) => {
      const phase = next;
      next = undefined;
      const output = createAssistantMessageEventStream();
      const message: AssistantMessage = {
        role: "assistant",
        content: [],
        provider: model.provider,
        model: model.id,
        api: model.api,
        stopReason: "error",
        timestamp: Date.now(),
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { ...model.cost, total: 0 },
        },
      };
      void (async () => {
        const originalMain = main();
        const messages = context.messages.slice(
          context.messages[0]?.role === "system" ? 1 : 0,
        );
        const input = messages[0];
        const expected =
          mode === "delegate"
            ? "Report the isolated test decision."
            : `Isolated ${mode} ${nonce}`;
        if (
          !phase ||
          selected.id !== model.id ||
          selected.provider !== model.provider ||
          input?.role !== "user" ||
          !Array.isArray(input.content) ||
          input.content.length !== 2 ||
          input.content[0]?.type !== "text" ||
          input.content[1]?.type !== "text" ||
          input.content[1].text !== expected ||
          messages.length !== (phase === "settle" ? 3 : 1)
        )
          throw Error();
        if (phase === "settle") {
          const original = messages[1],
            result = messages[2];
          if (
            !call ||
            !grant ||
            original?.role !== "assistant" ||
            original.content.length !== 1 ||
            original.content[0]?.type !== "toolCall" ||
            original.content[0].id !== call ||
            original.content[0].name !== "report_attempt" ||
            original.content[0].arguments.kind !== "input-required" ||
            Object.keys(original.content[0].arguments).length !== 1 ||
            result?.role !== "toolResult" ||
            !grant.permitsResult(originalMain, result) ||
            result.toolCallId !== call ||
            result.toolName !== "report_attempt" ||
            result.content.length !== 1 ||
            result.content[0]?.type !== "text" ||
            result.content[0].text !== "Recorded declaration"
          )
            throw Error();
        }
        const signal = AbortSignal.any([
          AbortSignal.timeout(60000),
          ...(options?.signal ? [options.signal] : []),
        ]);
        await mark(phase);
        const reply = await exchange(phase, nonce, signal);
        signal.throwIfAborted();
        if (main() !== originalMain) throw Error();
        const block =
          reply.kind === "text"
            ? { type: "text" as const, text: reply.text }
            : {
                type: "toolCall" as const,
                id: uuidv7(),
                name: "report_attempt",
                arguments: { kind: reply.outcome },
              };
        const reason = block.type === "text" ? "stop" : "toolUse";
        message.stopReason = reason;
        message.content = [block];
        output.push({ type: "start", partial: { ...message, content: [] } });
        if (block.type === "toolCall") {
          call = block.id;
          grant = reporter(nonce, originalMain, call);
          output.push({
            type: "toolcall_start",
            contentIndex: 0,
            partial: message,
          });
          output.push({
            type: "toolcall_delta",
            contentIndex: 0,
            partial: message,
            delta: JSON.stringify(block.arguments),
          });
          output.push({
            type: "toolcall_end",
            contentIndex: 0,
            partial: message,
            toolCall: block,
          });
        } else {
          output.push({
            type: "text_start",
            contentIndex: 0,
            partial: message,
          });
          output.push({
            type: "text_delta",
            contentIndex: 0,
            partial: message,
            delta: block.text,
          });
          output.push({
            type: "text_end",
            contentIndex: 0,
            partial: message,
            content: block.text,
          });
        }
        output.push({ type: "done", reason, message });
        output.end();
      })().catch(() => {
        next = undefined;
        call = undefined;
        output.push({
          type: "error",
          reason: "error",
          error: {
            ...message,
            content: [],
            stopReason: "error",
            errorMessage: "Isolated inference refused",
          },
        });
        output.end();
      });
      return output;
    };
    const provider: Provider = {
      id: model.provider,
      name: model.name,
      auth: {
        apiKey: { name: "Keyless", resolve: async () => ({ auth: {} }) },
      },
      getModels: () => [model],
      stream: () => {
        throw forbidden("Only guarded simple inference");
      },
      streamSimple: stream,
    };
    self.contribute(ModelProviderCode, [
      { kind: Local.name, load: async () => provider },
    ]);
    if (mode === "delegate")
      self.contribute(HarnessPlugins, [
        defineExtension({
          name: trial.id("only-report"),
          hooks: [
            hook(ToolTask, {
              beforeTool: async (input, api) => {
                if (
                  input.name !== "report_attempt" ||
                  input.arguments.kind !== "input-required" ||
                  Object.keys(input.arguments).length !== 1 ||
                  main() !== api.conversationId ||
                  !grant?.consume(nonce, api.conversationId, input.id)
                )
                  return { block: "Not admitted" };
                await mark("report");
                next = "settle";
                return;
              },
            }),
          ],
        }),
      ]);
    if (mode === "declare")
      self.contribute(HarnessPlugins, [
        defineExtension({
          name: trial.id("report"),
          tools: [
            {
              ...{ direct: true, scope: "main" },
              name: "report_attempt",
              description: "Declare the isolated outcome.",
              callers: ["model"],
              parameters: obj({ kind: oneOf("input-required") }),
              execute: async (args, api) => {
                if (
                  !call ||
                  api.callId !== call ||
                  api.caller !== "model" ||
                  api.conversationId !== main() ||
                  !args ||
                  typeof args !== "object" ||
                  !("kind" in args) ||
                  args.kind !== "input-required" ||
                  Object.keys(args).length !== 1
                )
                  throw forbidden("Not authorized");
                if (!grant?.consume(nonce, api.conversationId, api.callId))
                  throw forbidden("Spent");
                await mark("report");
                next = "settle";
                return {
                  output: [{ type: "text", text: "Recorded declaration" }],
                };
              },
            },
          ],
        }),
      ]);
  });
});
