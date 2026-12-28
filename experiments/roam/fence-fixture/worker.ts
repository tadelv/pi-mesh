// SPDX-License-Identifier: GPL-3.0-or-later
import type { Context } from "@earendil-works/pi-roam/v1";
import {
  uuidv7,
  untilAborted,
  allow,
  contribute,
  obj,
  oneOf,
  constant,
  defineFacet,
  deny,
  forbidden,
  until,
} from "@earendil-works/pi-roam/v1";
import {
  HarnessPlugins,
  SessionHarness,
  SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
  type ConversationKey,
  inputAuthor,
  conversationId,
} from "@earendil-works/pi-roam/v1/harness";
import { SessionSpend } from "@earendil-works/pi-roam/v1/sessions";
import {
  WorkerRuntime,
  defineExtension,
  InboxDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { Claim, Placement, fixture } from "./contract.ts";

// Disposable single-start worker only. Failed or uncertain placement consumes
// the right to try; the stock harness is never called to recover the result.
export default defineFacet((host) => {
  // Test instrumentation, no cost values cross the worker boundary. The
  // worker root outlives the original Placement call, including at idle.
  function latch() {
    let resolve!: (value: boolean) => void;
    const promise = new Promise<boolean>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  const demand = latch(),
    measured = latch();
  let requested = false;
  contribute(host, fixture.id("spend-demand"), (self) => {
    const runtime = self.registry(WorkerRuntime);
    self.onLive(async (ctx) => {
      const stopped = untilAborted(ctx);
      const subscribe = await Promise.race([
        demand.promise,
        stopped.then(() => undefined),
      ]);
      if (subscribe === undefined) return;
      const { host: worker, session } = runtime.value;
      await worker.root(async (inner) => {
        if (!subscribe) {
          measured.resolve(false);
          await untilAborted(inner);
          return;
        }
        const hold = await inner.get(SessionSpend, { session });
        if (!hold.spend) throw forbidden("Spend not admitted");
        const watch = await hold.spend.watch(inner);
        try {
          watch.start(async () => {});
          const snapshot = await until(
            hold.spend,
            (value) => value !== null,
            inner,
          );
          measured.resolve(
            !!snapshot?.conversations.some(
              (row) =>
                row.conversation === snapshot.main &&
                conversationId(snapshot.main) === admitted,
            ),
          );
          await untilAborted(inner);
        } finally {
          await watch.stop();
        }
      }, ctx);
    });
  });
  let pending:
    | { handle: string; deadline: number; apply: (value: boolean) => void }
    | undefined;
  let confirmation:
    { handle: string; callId: string; marker?: string } | undefined;
  let holding = false;
  let release: (() => void) | undefined;
  type Turn = {
    attempt: string;
    submission: string;
    conversation: ConversationKey;
  };
  let publishHeld: ((active: boolean) => void) | undefined;
  let matches: ((turn: Turn, ctx: Context) => Promise<boolean>) | undefined;
  let aborted: ((turn: Turn, ctx: Context) => Promise<string>) | undefined;
  let applySteer: ((turn: Turn, ctx: Context) => Promise<string>) | undefined;
  let admitted: number | undefined;
  const reports: { id: string; kind: string }[] = [];
  contribute(host, fixture.id("reporter"), (part) => {
    part.contribute(HarnessPlugins, [
      defineExtension({
        name: fixture.id("report"),
        tools: [
          {
            ...{ direct: true, scope: "main" },
            name: "confirm_test",
            callers: ["model"],
            description: "Confirm recording an isolated marker.",
            parameters: obj({}),
            execute: async (_args, api, context) => {
              const signal = context.abortSignal;
              if (
                !signal ||
                signal.aborted ||
                confirmation ||
                holding ||
                !admitted ||
                api.conversationId !== admitted ||
                api.caller !== "model"
              )
                throw forbidden("Not this task");
              const handle = uuidv7();
              confirmation = { handle, callId: api.callId };
              const deadline = performance.now() + 4000;
              holding = true;
              try {
                const value = await new Promise<boolean>((resolve, reject) => {
                  const cancel = () => {
                    clearTimeout(timer);
                    pending = undefined;
                    signal.removeEventListener("abort", cancel);
                    reject(Error("Confirmation cancelled"));
                  };
                  const timer = setTimeout(cancel, 4000);
                  signal.addEventListener("abort", cancel, { once: true });
                  pending = {
                    handle,
                    deadline,
                    apply(value) {
                      if (signal.aborted || performance.now() >= deadline) {
                        cancel();
                        throw forbidden("Expired");
                      }
                      pending = undefined;
                      clearTimeout(timer);
                      signal.removeEventListener("abort", cancel);
                      resolve(value);
                    },
                  };
                  publishHeld?.(true);
                });
                const marker = value ? "test-allowed" : "test-declined";
                confirmation.marker = marker;
                return { output: [{ type: "text", text: marker }] };
              } finally {
                publishHeld?.(false);
                pending = undefined;
                holding = false;
              }
            },
          },
          {
            ...{ direct: true, scope: "main" },
            name: "hold_test",
            callers: ["model"],
            description: "Hold the disposable test turn until stopped.",
            parameters: obj({}),
            execute: async (_args, api, context) => {
              if (!admitted || api.conversationId !== admitted)
                throw forbidden("Not this task");
              holding = true;
              try {
                await new Promise<void>((resolve, reject) => {
                  const signal = context.abortSignal;
                  if (!signal || signal.aborted) {
                    reject(Error("Cancelled"));
                    return;
                  }
                  const cancel = () => reject(Error("Cancelled"));
                  signal.addEventListener("abort", cancel, { once: true });
                  release = () => {
                    signal.removeEventListener("abort", cancel);
                    resolve();
                  };
                });
              } finally {
                release = undefined;
                holding = false;
              }
              return { output: [] };
            },
          },
          {
            ...{ direct: true, scope: "main" },
            name: "report_attempt",
            callers: ["model"],
            description: "Declare the isolated work outcome.",
            parameters: obj({
              kind: oneOf("completed", "failed", "input-required"),
            }),
            execute: async (args, api) => {
              if (
                !args ||
                typeof args !== "object" ||
                !("kind" in args) ||
                typeof args.kind !== "string" ||
                !["completed", "failed", "input-required"].includes(args.kind)
              )
                throw forbidden("Invalid report");
              const kind = args.kind;
              if (
                !admitted ||
                api.conversationId !== admitted ||
                api.caller !== "model"
              )
                throw forbidden("Not this task");
              reports.push({ id: api.callId, kind });
              return {
                output: [{ type: "text", text: "Recorded declaration" }],
              };
            },
          },
        ],
      }),
    ]);
  });
  let proof:
    | ((
        context: import("@earendil-works/pi-roam/v1").Context,
      ) => Promise<{ id: number; entry: number; answer: number }>)
    | undefined;
  host.serve(
    Placement,
    ({ session }, _principal, _admitted, self) => {
      const runtime = self.registry(WorkerRuntime);
      const harness = self.registry(SessionHarness),
        settings = self.registry(SessionSettings);

      const held = self.writable<Turn | null>(null);
      return {
        held: () => self.derive([held], ([value]) => value),
        pending: async (turn, ctx) =>
          matches &&
          (await matches(turn, ctx)) &&
          pending &&
          performance.now() < pending.deadline
            ? pending.handle
            : null,
        answer: async ({ handle, value, ...turn }, ctx) => {
          if (
            !matches ||
            !(await matches(turn, ctx)) ||
            !pending ||
            pending.handle !== handle
          )
            return false;
          pending.apply(value);
          return true;
        },
        active: async (turn, ctx) => (matches ? matches(turn, ctx) : false),
        steer: async (turn, ctx) => {
          if (!applySteer) throw forbidden("Not active");
          const submit = applySteer;
          applySteer = undefined;
          return submit(turn, ctx);
        },
        verifyAbort: async (turn, ctx) => {
          if (!aborted) throw forbidden("Not admitted");
          return aborted(turn, ctx);
        },
        probeDemand: async ({ subscribe }) => {
          if (requested || !admitted)
            throw forbidden("Only on the original disposable task");
          requested = true;
          demand.resolve(subscribe);
          const observed = await measured.promise;
          const { references, calls, jobs, lingering } =
            runtime.value.host.activity.value;
          return {
            observed,
            activity: JSON.stringify({ references, calls, jobs, lingering }),
          };
        },
        holding: async () => holding,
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
            const call = answers[1]?.model?.[0];
            const tool =
              call?.role === "assistant"
                ? call.content.filter((c) => c.type === "toolCall")
                : [];
            const result = page.items
              .flatMap((e) => e.model ?? [])
              .filter((m) => m.role === "toolResult");
            const report = reports[0];
            const sequence =
              page.items
                .filter((e) => e.kind !== "pi.system")
                .flatMap((e) => e.model ?? [])
                .map((m) => m.role)
                .join(",") === "assistant,toolResult,assistant,user";
            const outcome =
              sequence &&
              reports.length === 1 &&
              report &&
              answers.length === 2 &&
              inputs.length === 1 &&
              settled &&
              inputs[0]?.id === settled.entry &&
              answers[0]?.id === settled.answer &&
              call?.role === "assistant" &&
              call.stopReason === "toolUse" &&
              tool.length === 1 &&
              tool[0]?.id === report.id &&
              tool[0].name === "report_attempt" &&
              result.length === 1 &&
              result[0]?.toolCallId === report.id &&
              result[0].toolName === "report_attempt" &&
              !result[0].isError
                ? report.kind
                : "unknown";
            const confirmed =
              sequence &&
              confirmation?.marker &&
              settled &&
              inputs.length === 1 &&
              inputs[0]?.id === settled.entry &&
              answers.length === 2 &&
              answers[0]?.id === settled.answer &&
              call?.role === "assistant" &&
              call.stopReason === "toolUse" &&
              tool.length === 1 &&
              tool[0]?.name === "confirm_test" &&
              tool[0].id === confirmation.callId &&
              result.length === 1 &&
              !result[0]?.isError &&
              result[0]?.toolCallId === confirmation.callId &&
              result[0].toolName === "confirm_test" &&
              result[0].content.length === 1 &&
              result[0].content[0]?.type === "text" &&
              result[0].content[0].text === confirmation.marker;
            const message = inputs[0]?.model?.[0];
            const author = inputAuthor(inputs[0]);
            const part =
              message?.role === "user" &&
              Array.isArray(message.content) &&
              message.content.length === 2
                ? message.content[1]
                : undefined;
            return {
              outcome,
              ...(confirmed && confirmation
                ? {
                    confirmed: confirmation.handle,
                    marker: confirmation.marker!,
                  }
                : {}),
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

          if (grant === "task") admitted = conversationId(conversation);
          const requestId = `mesh.fence-fixture:${attempt}`;
          const id = await opened.submit(
            conversation,
            {
              requestId,
              text: {
                continuation: "A delegated attempt needs input.",
                completed: "A delegated attempt completed.",
                failed: "A delegated attempt failed.",
                task: "Report the isolated test decision.",
              }[grant],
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
          const exact = (turn: Turn) =>
            turn.attempt === attempt &&
            turn.submission === String(id) &&
            turn.conversation === conversation;
          const live = async (turn: Turn, context: Context) => {
            const status = await submission!.status(context);
            return (
              exact(turn) &&
              status.status === "placed" &&
              status.requestId === requestId &&
              holding &&
              (!!release || !!pending) &&
              !opened.closing &&
              settings.value?.known === true &&
              !settings.value.ended &&
              settings.value.main === conversation
            );
          };
          matches = live;
          // Only the original verified input in this disposable, single-start
          // main can invoke confirm_test. Never publish its decision handle.
          if (grant === "task") {
            publishHeld = (active) =>
              held.set(
                active && pending && performance.now() < pending.deadline
                  ? { attempt, submission: String(id), conversation }
                  : null,
              );
            publishHeld(!!pending);
          }
          aborted = async (turn, context) => {
            const status = await submission!.status(context);
            if (!exact(turn) || status.status !== "unanswered" || holding)
              return "unverified";
            const found = await opened.durable.conversation(
              conversationId(conversation),
              context,
            );
            if (!found) return "unverified";
            const inbox = await opened.durable.snapshot(
              InboxDoc,
              found.id,
              context,
            );
            if (inbox?.items.length) return "unexpected queue";
            const inputs = await found.commit(async (tx) => {
              const entries = await tx.scanEntries(
                { conversationId: found.id, order: "descending" },
                50,
              );
              return (
                entries.next === undefined &&
                entries.items.filter((e) => inputAuthor(e)).length === 1 &&
                entries.items.some(
                  (e) => e.id === status.entry && inputAuthor(e),
                )
              );
            }, context);
            return inputs ? status.reason : "unexpected inputs";
          };
          applySteer = async (turn, context) => {
            if (!(await live(turn, context)) || !release)
              throw forbidden("Not active");
            const finish = release;
            const steering = `${requestId}:steer`;
            const next = await opened.submit(
              conversation,
              {
                text: "Apply the isolated correction.",
                requestId: steering,
                author: {
                  kind: "plugin",
                  plugin: fixture.name,
                  name: "Approved correction",
                },
                whenBusy: "steer",
              },
              context,
            );
            if (!holding || finish !== release || next === id)
              throw forbidden("Lost held turn");
            finish();
            const original = await submission!.wait(context);
            const correction = await (
              await opened.durable.submission(next, context)
            )?.wait(context);
            if (
              original.type !== "input" ||
              original.status !== "done" ||
              correction?.type !== "input" ||
              correction.status !== "done" ||
              correction.requestId !== steering ||
              correction.conversationId !== original.conversationId ||
              original.answer !== correction.answer ||
              original.entry === correction.entry
            )
              throw forbidden("No shared answer");
            return String(next);
          };
          proof = async (context) => {
            const record = await submission!.wait(context);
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
            ? allow({ granted: ["read"] })
            : deny("Test controller only"),
        ),
    },
  );
});
