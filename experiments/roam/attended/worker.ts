// SPDX-License-Identifier: GPL-3.0-or-later
import {
  allow,
  constant,
  defineFacet,
  deny,
  forbidden,
  until,
  type Provider,
} from "@earendil-works/pi-roam/v1";
import {
  createAssistantMessageEventStream,
  InboxDoc,
  type AssistantMessage,
} from "@earendil-works/pi-roam/v1/worker";
import {
  SessionHarness,
  SessionSettings,
  thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { ModelProviderCode } from "@earendil-works/pi-roam/v1/worker/providers";
import {
  conversationId,
  inputAuthor,
} from "@earendil-works/pi-roam/v1/harness";
import {
  answer,
  Check,
  Local,
  model,
  notice,
  Notice,
  trial,
} from "./contract.ts";
import { requireTrial } from "./channel.ts";
export default defineFacet((host, facet) => {
  thingHarness(facet, Local);
  let once: string | undefined;
  const matches = (content: unknown, id: string) =>
    Array.isArray(content) &&
    content.length === 2 &&
    content[0]?.type === "text" &&
    content[0].text ===
      `<sender kind="plugin" plugin="mesh.attended" name="Verified M8 notice ${id}"/>` &&
    content[1]?.type === "text" &&
    content[1].text === notice;
  const provider: Provider = {
    id: model.provider,
    name: model.name,
    auth: { apiKey: { name: "Local", resolve: async () => ({ auth: {} }) } },
    getModels: () => [model],
    stream: () => {
      throw forbidden("Fixed receipt only");
    },
    streamSimple: (selected, context) => {
      const messages = context.messages.filter((m) => m.role !== "system");
      const input = messages[0];
      const admitted =
        once &&
        selected.id === model.id &&
        selected.provider === model.provider &&
        messages.length === 1 &&
        input?.role === "user" &&
        matches(input.content, once);
      once = undefined;
      const output = createAssistantMessageEventStream();
      const m: AssistantMessage = {
        role: "assistant",
        content: [],
        provider: model.provider,
        model: model.id,
        api: model.api,
        stopReason: admitted ? "stop" : "error",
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
      if (!admitted) {
        output.push({
          type: "error",
          reason: "error",
          error: {
            ...m,
            errorMessage:
              "This trial session receives one verified notice only.",
          },
        });
        output.end();
        return output;
      }
      output.push({ type: "start", partial: { ...m } });
      m.content = [{ type: "text", text: answer }];
      output.push({ type: "text_start", contentIndex: 0, partial: m });
      output.push({
        type: "text_delta",
        contentIndex: 0,
        partial: m,
        delta: answer,
      });
      output.push({
        type: "text_end",
        contentIndex: 0,
        partial: m,
        content: answer,
      });
      output.push({ type: "done", reason: "stop", message: m });
      output.end();
      return output;
    },
  };
  facet.contribute(ModelProviderCode, [
    { kind: Local.name, load: async () => provider },
  ]);
  host.serve(
    Notice,
    ({ session }, _principal, _admitted, self) => {
      const harness = self.registry(SessionHarness),
        settings = self.registry(SessionSettings);
      return {
        deliver: async ({ main, id }, ctx) => {
          const opened = await until(harness, (v) => v !== undefined, ctx);
          const current = await until(settings, (v) => v !== undefined, ctx);
          requireTrial(
            opened &&
              !opened.closing &&
              current?.known &&
              !current.ended &&
              current.main === main &&
              current.model?.model === model.id,
          );
          const key = conversationId(main);
          const conv = await opened.durable.conversation(key, ctx);
          requireTrial(conv);
          const empty = async () =>
            !(await opened.durable.snapshot(InboxDoc, key, ctx))?.items.length;
          const pristine = async () =>
            (await conv.commit(async (tx) => {
              const page = await tx.scanEntries(
                { conversationId: key, order: "descending" },
                50,
              );
              return (
                !page.next &&
                page.items.every(
                  (e) =>
                    !inputAuthor(e) &&
                    (!e.model?.length || e.kind === "pi.system"),
                )
              );
            }, ctx)) && (await empty());
          requireTrial(await pristine());
          const check = await ctx.get(Check, { session });
          requireTrial(
            await check.consume(
              { main, id, provider: current.model.provider },
              ctx,
            ),
          );
          requireTrial(
            (await pristine()) &&
              !ctx.abortSignal?.aborted &&
              !opened.closing &&
              settings.value?.known &&
              !settings.value.ended &&
              settings.value.main === main &&
              settings.value.model?.provider === current.model.provider &&
              settings.value.model.model === model.id,
          );
          once = id;
          try {
            const sub = await opened.submit(
              main,
              {
                requestId: id,
                text: notice,
                author: {
                  kind: "plugin",
                  plugin: trial.name,
                  name: `Verified M8 notice ${id}`,
                },
              },
              ctx,
            );
            const record = await (
              await opened.durable.submission(sub, ctx)
            )?.wait(ctx);
            requireTrial(
              record?.type === "input" &&
                record.status === "done" &&
                record.id === sub &&
                record.requestId === id &&
                record.conversationId === key &&
                (await empty()),
            );
            await conv.commit(async (tx) => {
              const page = await tx.scanEntries(
                { conversationId: key, order: "descending" },
                50,
              );
              const messages = page.items.filter(
                (e) => e.kind !== "pi.system" && e.model?.length,
              );
              const sent = messages[1],
                reply = messages[0];
              const author = sent && inputAuthor(sent),
                m = reply?.model?.[0];
              requireTrial(
                !page.next &&
                  messages.length === 2 &&
                  sent?.id === record.entry &&
                  sent.model?.length === 1 &&
                  sent.model[0]?.role === "user" &&
                  matches(sent.model[0].content, id) &&
                  author?.kind === "plugin" &&
                  author.plugin === trial.name &&
                  reply?.id === record.answer &&
                  reply.model?.length === 1 &&
                  m?.role === "assistant" &&
                  m.content.length === 1 &&
                  m.model === model.id &&
                  m.provider === model.provider &&
                  m.stopReason === "stop" &&
                  m.content[0]?.type === "text" &&
                  m.content[0].text === answer,
              );
            }, ctx);
            return String(sub);
          } finally {
            once = undefined;
          }
        },
      };
    },
    {
      admit: (_, p) =>
        constant(p.kind === "server" ? allow({}) : deny("Server only")),
    },
  );
});
