// SPDX-License-Identifier: GPL-3.0-or-later
import type { Context } from "@earendil-works/pi-roam/v1";
import {
  uuidv7,
  type RequestId,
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
  hook,
  ToolTask,
  RequestSettled,
  raiseAsAgents,
  withRequestInvocation,
  defineExtension,
  InboxDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { sessionTotal } from "./cost.ts";
import { Claim, Placement, fixture, PublishApproval } from "./contract.ts";

// Disposable single-start worker only. Failed or uncertain placement consumes
// the right to try; the stock harness is never called to recover the result.
export default defineFacet((host) => {
  // ADR 0062 keeps values local; ADR 0079 opts in one reverse total. The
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
  let requested = false,
    sendCost = false,
    attempts = 0,
    finished = false,
    delivered = false;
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
            (value) =>
              value !== null &&
              (!sendCost || sessionTotal(value) !== undefined),
            inner,
          );
          measured.resolve(
            !!snapshot?.conversations.some(
              (row) =>
                row.conversation === snapshot.main &&
                conversationId(snapshot.main) === admitted,
            ),
          );
          if (
            sendCost &&
            snapshot &&
            conversationId(snapshot.main) === admitted
          ) {
            const total = sessionTotal(snapshot);
            if (total === undefined) throw forbidden("Invalid session cost");
            const receiver = await inner.get(Claim, { session });
            attempts++;
            delivered = await receiver.cost({ total }, inner);
          }
          finished = true;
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
  type NoticeProof = {
    submissionId: string;
    requestId: string;
    firstEntry: string;
    firstAnswer: string;
    entry: string;
    answer: string;
    text: string;
    plugin: string;
  };
  let finishBusy: ((turn: Turn, ctx: Context) => Promise<boolean>) | undefined;
  let completeNotice:
    | ((
        turn: Turn,
        requestId: string,
        ctx: Context,
        check: () => Promise<boolean>,
      ) => Promise<NoticeProof>)
    | undefined;
  let publishHeld: ((active: boolean) => void) | undefined;
  let matches: ((turn: Turn, ctx: Context) => Promise<boolean>) | undefined;
  let aborted: ((turn: Turn, ctx: Context) => Promise<string>) | undefined;
  let applySteer: ((turn: Turn, ctx: Context) => Promise<string>) | undefined;
  let admitted: number | undefined;
  let busyOrigin: number | undefined;
  let permissionTask: string | undefined;
  let raising = false;
  let approval:
    | { request: RequestId; call: string; ready: boolean; used: boolean }
    | undefined;
  const reports: { id: string; kind: string }[] = [];
  contribute(host, fixture.id("reporter"), (part) => {
    part.contribute(HarnessPlugins, [
      defineExtension({
        name: fixture.id("report"),
        hooks: [
          hook(ToolTask, {
            beforeTool: async (call, api, context) => {
              if (!permissionTask || call.name !== "report_attempt") return;
              const block = { block: "Isolated completion not approved" };
              if (
                api.conversationId !== admitted ||
                call.arguments.kind !== "completed" ||
                approval?.used
              )
                return block;
              const memo = fixture.id("permission");
              const known = await api.memo<{ request: RequestId }>(
                memo,
                context,
              );
              if (known) {
                if (
                  !approval ||
                  approval.request !== known.request ||
                  approval.call !== call.id
                )
                  return block;
                const settled = await api.readSignal(
                  RequestSettled,
                  known.request,
                  context,
                );
                if (settled?.kind !== "value")
                  return {
                    sleep: { signals: [RequestSettled.key(known.request)] },
                  };
                const { status, result } = settled.value;
                if (
                  status !== "resolved" ||
                  !result ||
                  typeof result !== "object" ||
                  !("allow" in result) ||
                  result.allow !== true
                )
                  return block;
                approval.ready = true;
                return;
              }
              if (approval || raising) return block;
              raising = true;
              const { request, status } = await raiseAsAgents(
                PublishApproval,
                {
                  input: { attempt: permissionTask },
                  why: "No external action. Allow this completion declaration only.",
                },
                withRequestInvocation(
                  {
                    conversationId: api.conversationId,
                    callId: call.id,
                    taskId: api.taskId,
                  },
                  context,
                ),
              );
              if (status !== "open") return block;
              approval = { request, call: call.id, ready: false, used: false };
              await api.memo(memo, { request }, context);
              return { sleep: { signals: [RequestSettled.key(request)] } };
            },
          }),
        ],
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
              if (
                holding ||
                api.caller !== "model" ||
                api.conversationId !== (admitted ?? busyOrigin)
              )
                throw forbidden("Not this task");
              busyOrigin = undefined;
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
              if (permissionTask) {
                if (
                  !approval?.ready ||
                  approval.used ||
                  approval.call !== api.callId ||
                  kind !== "completed"
                )
                  throw forbidden("Not approved");
                approval.used = true;
              }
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

      let progress:
        | ((
            turn: Turn,
            request: string,
            ctx: Context,
            check: () => Promise<boolean>,
          ) => Promise<{
            kind: "completed" | "input-required";
            nextSubmission: string;
          }>)
        | undefined;
      const held = self.writable<Turn | null>(null);
      return {
        held: () => self.derive([held], ([value]) => value),
        progress: async (ref, ctx) => {
          if (!progress || ref.session !== session)
            throw forbidden("Progress unavailable");
          const consume = progress;
          progress = undefined;
          return consume(ref, ref.requestId, ctx, async () =>
            (await ctx.get(Claim, { session })).progress(ref, ctx),
          );
        },
        finishBusy: async (turn, ctx) =>
          finishBusy ? finishBusy(turn, ctx) : false,
        completeNotice: async ({ requestId, ...turn }, ctx) => {
          if (!completeNotice) throw forbidden("Not a ready test origin");
          const consume = completeNotice;
          completeNotice = undefined;
          return consume(turn, requestId, ctx, async () =>
            (await ctx.get(Claim, { session })).notice(
              {
                attempt: turn.attempt,
                conversation: turn.conversation,
                requestId,
              },
              ctx,
            ),
          );
        },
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
        // Adversarial fixture only: never resend observed data. The test
        // controller knows the sink has already consumed its permission.
        challengeSpentCost: async (_, ctx) => {
          if (attempts !== 1) throw forbidden("Missing delivery");
          return (await ctx.get(Claim, { session })).cost({ total: 77 }, ctx);
        },
        sampleActivity: async () => {
          const { references, calls, jobs, lingering } =
            runtime.value.host.activity.value;
          return {
            activity: JSON.stringify({ references, calls, jobs, lingering }),
            delivered,
            attempts,
            finished,
          };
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
          if (!open || !found) throw forbidden("Missing test conversation");
          const settled = await proof?.(ctx);
          const queued =
            (await open.durable.snapshot(InboxDoc, found.id, ctx))?.items
              .length ?? 0;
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
            const answer = answers[0]?.model?.[0];
            const reportFree =
              admitted === found.id &&
              settled &&
              queued === 0 &&
              !reports.length &&
              !confirmation &&
              !holding &&
              !open.closing &&
              settings.value?.known &&
              !settings.value.ended &&
              settings.value.main === conversation &&
              inputs.length === 1 &&
              answers.length === 1 &&
              inputs[0]?.id === settled.entry &&
              answers[0]?.id === settled.answer &&
              answer?.role === "assistant" &&
              answer.stopReason === "stop" &&
              answer.content.length > 0 &&
              answer.content.every((part) => part.type === "text") &&
              page.items
                .filter((e) => e.kind !== "pi.system")
                .flatMap((e) => e.model ?? [])
                .map((m) => m.role)
                .join(",") === "assistant,user";
            return {
              outcome,
              ...(outcome === "input-required" &&
              answer?.role === "assistant" &&
              answer.model === "gemma4:12b" &&
              answer.stopReason === "stop" &&
              answer.content.length === 1 &&
              answer.content[0]?.type === "text" &&
              answer.content[0].text === "RECORDED"
                ? { modelSettled: true }
                : {}),
              ...(reportFree ? { reportFree: true } : {}),
              // Test witness only. Match both successful calls to durable results;
              // never promote a sequence of declarations to a revision.
              ...(reports.length === 2 &&
              new Set(reports.map((r) => r.id)).size === 2 &&
              result.length === 2 &&
              reports.every(({ id }) =>
                result.some(
                  (m) =>
                    m.toolCallId === id &&
                    m.toolName === "report_attempt" &&
                    !m.isError,
                ),
              )
                ? { competingReports: reports.map((r) => r.kind).join(",") }
                : {}),
              ...(approval?.used
                ? {
                    permission: approval.request,
                    permissionCall: approval.call,
                  }
                : {}),
              ...(confirmed && confirmation
                ? {
                    confirmed: confirmation.handle,
                    marker: confirmation.marker!,
                  }
                : {}),
              queued: String(queued),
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
          const admission = await claim.consume({ conversation, attempt }, ctx);
          if (admission === "permission-task") permissionTask = attempt;
          const grant =
            admission === "cost-task" || admission === "permission-task"
              ? "task"
              : admission;
          if (grant === "denied") throw forbidden("Attempt not permitted");

          sendCost = admission === "cost-task";
          if (grant === "task" || grant === "progress-task")
            admitted = conversationId(conversation);
          if (grant === "busy-origin")
            busyOrigin = conversationId(conversation);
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
                "progress-task": "Report the isolated test decision.",
                "busy-origin": "Hold the original local turn.",
                "decision-origin": "A delegated attempt needs input.",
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
            (grant === "decision-origin" && row.status === "queued") ||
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
          if (grant === "progress-task")
            progress = async (turn, request, context, check) => {
              const first = await submission!.status(context);
              const found = await opened.durable.conversation(
                conversationId(conversation),
                context,
              );
              if (
                !found ||
                !exact(turn) ||
                request === attempt ||
                first.type !== "input" ||
                first.status !== "done" ||
                first.id !== id ||
                first.conversationId !== found.id ||
                first.requestId !== requestId ||
                reports.length !== 1 ||
                reports[0]?.kind !== "input-required" ||
                holding ||
                confirmation ||
                (await opened.durable.snapshot(InboxDoc, found.id, context))
                  ?.items.length
              )
                throw forbidden("Progress predecessor unavailable");
              if (
                !(await check()) ||
                opened.closing ||
                !settings.value?.known ||
                settings.value.ended ||
                settings.value.main !== conversation
              )
                throw forbidden("Progress not permitted");
              const key = `mesh.fence-fixture:${request}`,
                text =
                  "Report current status only. No answer or approval was supplied.";
              const next = await opened.submit(
                conversation,
                {
                  requestId: key,
                  text,
                  author: {
                    kind: "plugin",
                    plugin: fixture.name,
                    name: "Verified trial",
                  },
                },
                context,
              );
              const record = await opened.durable.submission(next, context);
              if (
                !record ||
                next === id ||
                !Number.isSafeInteger(next) ||
                next < 1 ||
                (await record.status(context)).status === "queued"
              )
                throw forbidden("Progress queued or unverified");
              const second = await record.wait(context);
              if (
                second.type !== "input" ||
                second.status !== "done" ||
                second.id !== next ||
                second.conversationId !== found.id ||
                second.requestId !== key ||
                second.entry === first.entry ||
                second.answer === first.answer ||
                (await opened.durable.snapshot(InboxDoc, found.id, context))
                  ?.items.length
              )
                throw forbidden("Unverified progress settlement");
              return found.commit(async (tx) => {
                const page = await tx.scanEntries(
                  { conversationId: found.id, order: "ascending" },
                  50,
                );
                const entries = page.items.filter(
                  (e) => e.kind !== "pi.system" && e.model?.length,
                );
                const declared = reports.slice();
                if (
                  page.next ||
                  entries.length !== 8 ||
                  entries.some((e) => e.model?.length !== 1) ||
                  declared.length !== 2 ||
                  declared[0]?.id === declared[1]?.id ||
                  page.items.filter((e) => inputAuthor(e)).length !== 2
                )
                  throw forbidden("Ambiguous progress history");
                for (const [index, settled] of [first, second].entries()) {
                  const [input, call, result, answer] = entries.slice(
                    index * 4,
                    index * 4 + 4,
                  );
                  const user = input?.model?.[0],
                    message = call?.model?.[0],
                    output = result?.model?.[0],
                    final = answer?.model?.[0];
                  const part =
                    user?.role === "user" &&
                    Array.isArray(user.content) &&
                    user.content.length === 2
                      ? user.content[1]
                      : undefined;
                  const author = input && inputAuthor(input),
                    report = declared[index];
                  const calls =
                    message?.role === "assistant"
                      ? message.content.filter((p) => p.type === "toolCall")
                      : [];
                  if (
                    !report ||
                    input?.id !== settled.entry ||
                    answer?.id !== settled.answer ||
                    part?.type !== "text" ||
                    part.text !==
                      (index ? text : "Report the isolated test decision.") ||
                    author?.kind !== "plugin" ||
                    author.plugin !== fixture.name ||
                    message?.role !== "assistant" ||
                    message.stopReason !== "toolUse" ||
                    calls.length !== 1 ||
                    calls[0]?.name !== "report_attempt" ||
                    calls[0].id !== report.id ||
                    output?.role !== "toolResult" ||
                    output.toolCallId !== report.id ||
                    output.toolName !== "report_attempt" ||
                    output.isError ||
                    final?.role !== "assistant" ||
                    final.stopReason !== "stop" ||
                    final.content.some((p) => p.type !== "text")
                  )
                    throw forbidden("Uncorrelated progress declaration");
                }
                const kind = declared[1]?.kind;
                if (kind !== "completed" && kind !== "input-required")
                  throw forbidden("Unexpected progress outcome");
                return { kind, nextSubmission: String(next) } as const;
              }, context);
            };
          if (grant === "decision-origin" || grant === "busy-origin") {
            const installNotice = async (ctx: Context) => {
              const found = await opened.durable.conversation(
                conversationId(conversation),
                ctx,
              );
              if (!found) return false;
              const first = await submission!.wait(ctx);
              if (
                first.type !== "input" ||
                first.status !== "done" ||
                first.requestId !== requestId ||
                first.id !== id ||
                first.conversationId !== found.id ||
                (await opened.durable.snapshot(InboxDoc, found.id, ctx))?.items
                  .length ||
                holding
              )
                return false;
              if (grant === "decision-origin")
                await found.commit(async (tx) => {
                  const page = await tx.scanEntries(
                    { conversationId: found.id, order: "descending" },
                    50,
                  );
                  const entries = page.items.filter(
                    (e) => e.kind !== "pi.system" && e.model?.length,
                  );
                  const answer = entries[0]?.model?.[0];
                  if (
                    page.next ||
                    entries.length !== 2 ||
                    entries.some((e) => e.model?.length !== 1) ||
                    entries[0]?.id !== first.answer ||
                    entries[1]?.id !== first.entry ||
                    answer?.role !== "assistant" ||
                    answer.stopReason !== "stop" ||
                    !answer.content.length ||
                    answer.content.some((p) => p.type !== "text")
                  )
                    throw forbidden(
                      "First notice needs a plain settled answer",
                    );
                }, ctx);
              completeNotice = async (original, notice, context, check) => {
                if (
                  !exact(original) ||
                  holding ||
                  notice === attempt ||
                  (await opened.durable.snapshot(InboxDoc, found.id, context))
                    ?.items.length
                )
                  throw forbidden("Not ready");
                if (
                  !(await check()) ||
                  opened.closing ||
                  !settings.value?.known ||
                  settings.value.main !== conversation ||
                  settings.value.ended
                )
                  throw forbidden("Notice not permitted");
                const key = `mesh.fence-fixture:${notice}`;
                const next = await opened.submit(
                  conversation,
                  {
                    requestId: key,
                    text: "A delegated attempt completed.",
                    author: {
                      kind: "plugin",
                      plugin: fixture.name,
                      name: "Verified trial",
                    },
                  },
                  context,
                );
                const queued = await opened.durable.submission(next, context);
                if (
                  !queued ||
                  (await queued.status(context)).status === "queued"
                )
                  throw forbidden("Queued notice");
                const second = await queued.wait(context);
                if (
                  second.type !== "input" ||
                  second.status !== "done" ||
                  second.requestId !== key ||
                  second.conversationId !== first.conversationId ||
                  second.id === id ||
                  second.answer === first.answer ||
                  second.entry === first.entry ||
                  (await opened.durable.snapshot(InboxDoc, found.id, context))
                    ?.items.length
                )
                  throw forbidden("Unverified notice");
                return found.commit(async (tx) => {
                  const page = await tx.scanEntries(
                    { conversationId: found.id, order: "descending" },
                    50,
                  );
                  const inputs = page.items.filter((e) => inputAuthor(e));
                  const answers = page.items.filter(
                    (e) => e.model?.[0]?.role === "assistant",
                  );
                  if (
                    page.next ||
                    inputs.length !== 2 ||
                    answers.length !== (grant === "busy-origin" ? 3 : 2) ||
                    inputs[0]?.id !== second.entry ||
                    inputs[1]?.id !== first.entry ||
                    answers[0]?.id !== second.answer ||
                    answers[1]?.id !== first.answer
                  )
                    throw forbidden("Wrong entries");
                  if (grant === "decision-origin") {
                    const entries = page.items.filter(
                      (e) => e.kind !== "pi.system" && e.model?.length,
                    );
                    const ordered = [
                      second.answer,
                      second.entry,
                      first.answer,
                      first.entry,
                    ];
                    const final = entries[0]?.model?.[0];
                    if (
                      entries.length !== ordered.length ||
                      entries.some(
                        (e, i) => e.model?.length !== 1 || e.id !== ordered[i],
                      ) ||
                      final?.role !== "assistant" ||
                      final.stopReason !== "stop" ||
                      !final.content.length ||
                      final.content.some((p) => p.type !== "text")
                    )
                      throw forbidden("Unordered or competing notice history");
                  }
                  const msg = inputs[0].model?.[0],
                    author = inputAuthor(inputs[0]);
                  const part =
                    msg?.role === "user" &&
                    Array.isArray(msg.content) &&
                    msg.content.length === 2
                      ? msg.content[1]
                      : undefined;
                  if (
                    author?.kind !== "plugin" ||
                    author.plugin !== fixture.name ||
                    part?.type !== "text" ||
                    part.text !== "A delegated attempt completed."
                  )
                    throw forbidden("Missing author or text");
                  return {
                    submissionId: String(next),
                    requestId: key,
                    firstEntry: String(first.entry),
                    firstAnswer: String(first.answer),
                    entry: String(second.entry),
                    answer: String(second.answer),
                    text: part.text,
                    plugin: author.plugin,
                  };
                }, context);
              };
              return true;
            };
            if (grant === "busy-origin") {
              finishBusy = async (turn, ctx) => {
                const finish = release;
                if (!finish || !(await live(turn, ctx))) return false;
                const found = await opened.durable.conversation(
                  conversationId(conversation),
                  ctx,
                );
                if (
                  !found ||
                  (await opened.durable.snapshot(InboxDoc, found.id, ctx))
                    ?.items.length ||
                  !finishBusy ||
                  release !== finish
                )
                  return false;
                finishBusy = undefined;
                finish();
                return installNotice(ctx);
              };
            } else if (!(await installNotice(ctx)))
              throw forbidden("First notice not settled");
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
          if (grant === "task")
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
            if (
              record.type !== "input" ||
              record.status !== "done" ||
              record.id !== id ||
              record.requestId !== requestId ||
              record.conversationId !== conversationId(conversation)
            )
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
