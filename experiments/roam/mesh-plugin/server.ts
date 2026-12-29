// SPDX-License-Identifier: GPL-3.0-or-later
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  BACKGROUND_CONTEXT,
  contribute,
  defineFacet,
  forbidden,
  type Ctx,
  type PiRoamPrincipal,
  type SessionId,
  until,
  withAbortSignal,
  Workspace,
} from "@earendil-works/pi-roam/v1";
import {
  admitOwner,
  callerKey,
  OwnerAccess,
  ServerRuntime,
  SessionAccess,
  WorkerRunnerWraps,
} from "@earendil-works/pi-roam/v1/server";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import {
  AgentKind,
  SessionControl,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { Bridge, activityWarnings } from "./bridge.ts";
import { MeshPanel, MeshOverseer } from "./own.ts";
import { meshPlugin } from "./plugin.ts";
import { MeshNavigation } from "./contract.ts";
import { serveAttemptStore, attemptsForOrigin } from "./attempts.ts";
import { join } from "node:path";

const Engine = meshPlugin.registry<Bridge, Bridge | undefined>("engine", {
  version: 1,
});

async function existing(ctx: Ctx<PiRoamPrincipal>, session: SessionId) {
  const place = await ctx.get(Workspace, { workspace: session });
  try {
    const info = await until(place.info, () => true, ctx);
    if (info.kind !== SessionWorkspace.name)
      throw forbidden("Not a live Roam session");
    return info.name;
  } finally {
    place.release();
  }
}

async function authorize(
  ctx: Ctx<PiRoamPrincipal>,
  principal: PiRoamPrincipal,
  session: SessionId,
  bridge: Bridge | undefined,
  runtime: ServerRuntime,
) {
  if (!bridge || principal.kind !== "person")
    throw forbidden("Mesh is available to the Roam owner only");
  const key = callerKey(principal);
  const { name, agentThing } = await runtime.host.root(async (root) => {
    const owner = await root.get(OwnerAccess, { callerKey: key });
    const access = await root.get(SessionAccess, {
      session,
      callerKey: key,
    });
    const answer = await until(access.answer, () => true, root);
    if (!answer || !(await until(owner.owner, () => true, root))) {
      throw forbidden("Mesh requires current Roam owner and session access");
    }
    return {
      name: await existing(root, session),
      agentThing: answer.agentThing,
    };
  }, ctx);
  ctx.abortSignal?.throwIfAborted();
  return {
    bridge,
    name,
    agentThing,
    current: () => ctx.abortSignal?.throwIfAborted(),
  };
}
export default defineFacet((host) => {
  serveAttemptStore(host);
  host.serve(Engine, { compose: (table) => table[0]?.value });
  contribute(host, meshPlugin.id("relay"), (self) => {
    const runtime = self.registry(ServerRuntime);
    const stopped = new Set<SessionId>();
    const bridge = new Bridge(
      async (session, notice, text, sender, current, placement) => {
        return runtime.value.host.root(
          async (ctx) => {
            if (!current() || stopped.has(session)) return false;
            await existing(ctx, session);
            const runner = await runtime.value.runner(ctx);
            if (!runner) return false;
            // Stock reports idle retirement and explicit stop as "stopping".
            // Wait outside the demand route so withdrawal or an explicit stop
            // during retirement still refuses before any replacement is started.
            while (runner.state()[session]?.status === "stopping") {
              if (!current() || stopped.has(session)) return false;
              await delay(25, undefined, { signal: ctx.abortSignal });
            }
            if (!current() || stopped.has(session)) return false;
            // SessionControl is a demand route. Do not even hold it before admission.
            const control = await ctx.get(SessionControl, { session });
            if (!current() || stopped.has(session)) return false;
            const label =
              sender.kind === "peer" ? "Mesh peer claim" : "Mesh paired client";
            await control.send(
              {
                text,
                requestId: `mesh:${notice}`,
                whenBusy: "followUp",
                author: {
                  kind: "plugin",
                  plugin: meshPlugin.name,
                  // eslint-disable-next-line no-control-regex -- strip C0 controls and DEL from the displayed sender ID.
                  name: `${placement ? `#${placement} ` : ""}${label} ${sender.id.replace(/[\u0000-\u001f\u007f]/g, "?").slice(0, 128)}`,
                },
              },
              ctx,
            );
            return true;
          },
          withAbortSignal(AbortSignal.timeout(12_000), BACKGROUND_CONTEXT),
        );
      },
      () => join(runtime.value.dataDir, "roam-mesh.json"),
    );
    self.open(
      async () => bridge,
      (opened) => opened.close(),
    );
    self.contribute(Engine, bridge);
    self.contribute(SessionRemoved, async (session) => {
      await bridge.disable(session).catch(() => undefined);
      stopped.delete(session);
    });
    self.contribute(WorkerRunnerWraps, (inner) => ({
      start: inner.start.bind(inner),
      stop: (session) => {
        stopped.add(session);
        return inner.stop(session);
      },
      retry: (session) => {
        inner.retry(session);
        stopped.delete(session);
      },
      remove: (session, ctx) => {
        stopped.add(session);
        return inner.remove(session, ctx);
      },
      stored: inner.stored.bind(inner),
      state: inner.state.bind(inner),
      pids: inner.pids.bind(inner),
      reload: inner.reload.bind(inner),
    }));
  });

  type Window = {
    caller: string;
    session: SessionId;
    thing: string;
    main: string;
    bridge: Bridge;
    active: () => void;
    deadline: number;
    left: number;
  };
  const windows = new Map<string, Window>();
  const cursors = new Map<
    string,
    { scope: string; bridge: Bridge; after: string }
  >();
  host.serve(
    MeshOverseer,
    ({ session }, principal, _admitted, self) => {
      const engine = self.registry(Engine);
      const runtime = self.registry(ServerRuntime);
      const read = async (
        ctx: Ctx<PiRoamPrincipal>,
        share: boolean,
        selection: { attemptPage?: string; noticePage?: string } = {},
        window?: Window,
      ) => {
        const check = () =>
          authorize(ctx, principal, session, engine.value, runtime.value);
        const { bridge, agentThing } = await check();
        const active = share
          ? bridge.guard(session, () => {
              ctx.abortSignal?.throwIfAborted();
              if (window) {
                window.active();
                if (
                  window.bridge !== bridge ||
                  window.thing !== agentThing ||
                  performance.now() >= window.deadline
                )
                  throw forbidden("Sharing ended");
              }
            })
          : undefined;
        const agent = await ctx.get(AgentKind.contract, {
          workspace: session,
          thing: agentThing,
        });
        try {
          const main = await until(agent.main, (v) => v !== null, ctx);
          if (!main) throw forbidden("Missing main conversation");
          if (window && window.main !== main)
            throw forbidden("Sharing main changed");
          const [{ rows }, children, runner] = await Promise.all([
            until(agent.conversations, () => true, ctx),
            until(agent.subagents, () => true, ctx),
            runtime.value.runner(ctx),
          ]);
          const worker =
            runner?.state()[session]?.status ??
            (runner ? "not running" : "unknown");
          const observed = Date.now();
          const selected = [
            ...rows.filter((r) => r.conversation === main),
            ...children.rows.filter((r) => r.conversation !== main),
          ];
          const runs = selected.map((row) => ({
            id: row.conversation,
            name: row.conversation === main ? "Main" : row.name,
            state: row.run.kind,
            activity: row.lastActivityAt
              ? new Date(row.lastActivityAt).toISOString()
              : "not reported",
            warnings:
              row.run.kind === "busy" && row.run.work && worker === "running"
                ? activityWarnings(
                    row.conversation,
                    row.run.work.startedAt,
                    row.lastActivityAt,
                    observed,
                  )
                : [],
          }));
          const store = share
            ? undefined
            : attemptsForOrigin(ctx, async () => {
                const current = await check();
                if (
                  current.bridge !== bridge ||
                  current.agentThing !== agentThing ||
                  (await until(agent.main, () => true, ctx)) !== main
                )
                  return null;
                return { originSessionId: session, conversationId: main };
              });
          const scope = (kind: "attempt" | "notice") =>
            JSON.stringify([
              callerKey(principal),
              session,
              agentThing,
              main,
              kind,
            ]);
          function cursor(
            token: string | undefined,
            kind: "attempt" | "notice",
          ) {
            if (token === undefined) return;
            const row = cursors.get(token);
            if (!row || row.scope !== scope(kind) || row.bridge !== bridge)
              throw forbidden("Evidence page unavailable");
            return row.after;
          }
          function remember(
            after: string | undefined,
            kind: "attempt" | "notice",
          ) {
            if (after === undefined) return {};
            const key = scope(kind);
            const field = kind === "attempt" ? "nextAttempt" : "nextNotice";
            for (const [id, row] of cursors)
              if (
                row.scope === key &&
                row.bridge === bridge &&
                row.after === after
              )
                return { [field]: id };
            if (cursors.size >= 512)
              cursors.delete(cursors.keys().next().value!);
            const id = randomUUID();
            cursors.set(id, { scope: key, bridge, after });
            return { [field]: id };
          }
          const page = await store?.evidence(
            cursor(selection.attemptPage, "attempt"),
          );
          const notices = await store?.listNotifications(
            cursor(selection.noticePage, "notice"),
          );
          const notifications = (notices?.rows ?? []).map((row) => ({
            delegation: row.delegationId,
            attempt: row.attemptId,
            revision: row.revision,
            outcome: row.outcome.kind,
            delivery: row.state,
            ...(row.outcome.kind === "input-required"
              ? { decision: row.outcome.requestId }
              : {}),
          }));
          const attempts = (page?.rows ?? []).map(
            ({ attempt: row, delivery, review, recordedAt }) => ({
              ...(recordedAt === undefined ? {} : { recordedAt }),
              ...(review ? { review: true } : {}),
              ...(delivery ? { delivery } : {}),
              delegation: row.delegationId,
              attempt: row.attemptId,
              peer: row.peerId,
              assignment: row.assignment,
              continuation: row.continuation,
              dispatch: row.dispatch,
              ...(row.binding
                ? {
                    session: row.binding.sessionId,
                    submission: row.binding.submissionId,
                    ...(row.binding.jobId ? { job: row.binding.jobId } : {}),
                  }
                : {}),
              ...(row.outcome
                ? {
                    outcome: row.outcome.outcome.kind,
                    revision: row.outcome.revision,
                    ...(row.outcome.outcome.kind === "input-required"
                      ? { decision: row.outcome.outcome.requestId }
                      : {}),
                  }
                : {}),
            }),
          );
          const latest = await check();
          if (
            latest.bridge !== bridge ||
            latest.agentThing !== agentThing ||
            (await until(agent.main, () => true, ctx)) !== main
          )
            throw forbidden("Session changed");
          const published = active
            ? await bridge.publish(
                session,
                {
                  worker,
                  main,
                  runs: selected.map((row) => ({
                    id: row.conversation,
                    state: row.run.kind,
                    activity: row.lastActivityAt,
                    started:
                      row.run.kind === "busy"
                        ? (row.run.work?.startedAt ?? 0)
                        : 0,
                  })),
                },
                observed,
                active,
              )
            : false;
          return {
            published,
            ...remember(page?.next, "attempt"),
            ...remember(notices?.next, "notice"),
            attempts,
            notifications,
            moreNotifications: notices?.next !== undefined,
            more: page?.next !== undefined,
            main,
            worker,
            observed: new Date(observed).toISOString(),
            runs,
          };
        } finally {
          agent.release();
        }
      };
      return {
        snapshot: async (input, ctx) => {
          const { published, ...snapshot } = await read(ctx, false, input);
          if (published) throw forbidden("Unexpected share");
          return snapshot;
        },
        share: async (_input, ctx) => (await read(ctx, true)).published,
        pulse: async ({ next, main }, ctx) => {
          const now = performance.now();
          for (const [id, w] of windows)
            if (now >= w.deadline) windows.delete(id);
          const caller = callerKey(principal);
          let window: Window;
          if (next !== undefined) {
            const previous = windows.get(next);
            if (
              !previous ||
              previous.caller !== caller ||
              previous.main !== main ||
              previous.session !== session
            )
              throw forbidden("Sharing ended");
            windows.delete(next);
            window = previous;
          } else {
            const deadline = performance.now() + 60000;
            const { bridge, agentThing } = await authorize(
              ctx,
              principal,
              session,
              engine.value,
              runtime.value,
            );
            window = {
              caller,
              session,
              thing: agentThing,
              main,
              bridge,
              active: bridge.guard(session, () => {}),
              deadline,
              left: 12,
            };
          }
          if (!(await read(ctx, true, {}, window)).published)
            throw forbidden("Not published");
          if (--window.left === 0 || performance.now() >= window.deadline)
            return {};
          if (windows.size >= 128) {
            const oldest = windows.keys().next().value;
            if (oldest) windows.delete(oldest);
          }
          const token = randomUUID();
          windows.set(token, window);
          return { next: token };
        },
        observe: async (_input, ctx) => {
          const check = () =>
            authorize(ctx, principal, session, engine.value, runtime.value);
          const { bridge, current } = await check();
          const active = bridge.guard(session, current);
          const reports = await bridge.observe(session, active);
          if ((await check()).bridge !== bridge)
            throw forbidden("Provider changed");
          active();
          return reports;
        },
      };
    },
    { admit: admitOwner },
  );

  host.serve(
    MeshNavigation,
    ({ session }, principal, _admitted, self) => {
      const engine = self.registry(Engine);
      const runtime = self.registry(ServerRuntime);
      return {
        list: async (_input, ctx) => {
          const check = () =>
            authorize(ctx, principal, session, engine.value, runtime.value);
          const { bridge, current } = await check();
          const active = bridge.guard(session, current);
          const rows = await bridge.navigate(active);
          if ((await check()).bridge !== bridge)
            throw forbidden("Mesh provider changed");
          active();
          return rows;
        },
      };
    },
    { admit: admitOwner },
  );

  host.serve(
    MeshPanel,
    ({ session }, principal, _admitted, self) => {
      const engine = self.registry(Engine);
      const runtime = self.registry(ServerRuntime);
      const check = (ctx: Ctx<PiRoamPrincipal>) =>
        authorize(ctx, principal, session, engine.value, runtime.value);
      const recheck =
        (ctx: Ctx<PiRoamPrincipal>, bridge: Bridge) => async () => {
          if ((await check(ctx)).bridge !== bridge || engine.value !== bridge)
            throw forbidden("Provider changed");
        };
      return {
        status: async (_input, ctx) =>
          (await check(ctx)).bridge.active(session),
        participate: async ({ enabled }, ctx) => {
          const { bridge, name, current } = await check(ctx);
          if (!enabled) {
            await bridge.disable(session);
            return false;
          }
          const active = await bridge.enable(session, name);
          try {
            current();
          } catch (error) {
            await bridge.disable(session);
            throw error;
          }
          return active;
        },
        list: async (_input, ctx) => {
          const { bridge, current } = await check(ctx);
          return bridge.list(session, current);
        },
        replies: async (_input, ctx) => {
          const { bridge, current } = await check(ctx);
          const rows = await bridge.replies(session, current);
          if ((await check(ctx)).bridge !== bridge)
            throw forbidden("Provider changed");
          return rows;
        },
        reply: async ({ selection, text }, ctx) => {
          const { bridge, current } = await check(ctx);
          return bridge.reply(
            session,
            selection,
            text,
            current,
            recheck(ctx, bridge),
          );
        },
        send: async ({ id, peer, text, offer }, ctx) => {
          const { bridge, current } = await check(ctx);
          return bridge.send(
            session,
            id,
            peer,
            text,
            current,
            offer ? "offer" : undefined,
            recheck(ctx, bridge),
          );
        },
      };
    },
    { admit: admitOwner },
  );
});
