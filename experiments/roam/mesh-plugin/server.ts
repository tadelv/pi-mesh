// SPDX-License-Identifier: GPL-3.0-or-later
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
  SessionControl,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { Bridge } from "./bridge.ts";
import { meshPlugin, MeshPanel } from "./contract.ts";
import { Engine } from "./contract.server.ts";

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

export default defineFacet((host) => {
  host.serve(Engine, { compose: (table) => table[0]?.value });
  contribute(host, meshPlugin.id("relay"), (self) => {
    const runtime = self.registry(ServerRuntime);
    const stopped = new Set<SessionId>();
    const bridge = new Bridge(
      async (session, notice, text, sender, current) => {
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
                  name: `${label} ${sender.id.replace(/[\u0000-\u001f\u007f]/g, "?").slice(0, 128)}`,
                },
              },
              ctx,
            );
            return true;
          },
          withAbortSignal(AbortSignal.timeout(12_000), BACKGROUND_CONTEXT),
        );
      },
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

  host.serve(
    MeshPanel,
    ({ session }, principal, _admitted, self) => {
      const engine = self.registry(Engine);
      const runtime = self.registry(ServerRuntime);
      const check = async (ctx: Ctx<PiRoamPrincipal>) => {
        const bridge = engine.value;
        if (!bridge || principal.kind !== "person")
          throw forbidden("Mesh is available to the Roam owner only");
        const key = callerKey(principal);
        const name = await runtime.value.host.root(async (root) => {
          const owner = await root.get(OwnerAccess, { callerKey: key });
          const access = await root.get(SessionAccess, {
            session,
            callerKey: key,
          });
          if (
            !(await until(owner.owner, () => true, root)) ||
            !(await until(access.answer, () => true, root))
          ) {
            throw forbidden(
              "Mesh requires current Roam owner and session access",
            );
          }
          return existing(root, session);
        }, ctx);
        ctx.abortSignal?.throwIfAborted();
        return {
          bridge,
          name,
          current: () => ctx.abortSignal?.throwIfAborted(),
        };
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
        send: async ({ id, peer, text }, ctx) => {
          const { bridge, current } = await check(ctx);
          return bridge.send(session, id, peer, text, current);
        },
      };
    },
    { admit: admitOwner },
  );
});
