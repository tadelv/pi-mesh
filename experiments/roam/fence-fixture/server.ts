// SPDX-License-Identifier: GPL-3.0-or-later
// ADR 0049. Never install on a shared server: deliberately refuses ALL other workers.
import {
  contribute,
  defineFacet,
  forbidden,
  str,
  bool,
  type SessionId,
} from "@earendil-works/pi-roam/v1";
import {
  WorkerRunnerWraps,
  ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import { Fence, fixture, reference } from "./contract.ts";
const Slot = fixture.table("slot", {
  version: 1,
  columns: {
    slot: str(),
    session: reference.session,
    attempt: str(),
    peer: str(),
    stopped: bool(),
  },
  key: ["slot"],
});
const key = { slot: "only" };
export default defineFacet((host) => {
  let permit: { session: SessionId; deadline: number } | undefined;
  let sealed = false;
  contribute(host, fixture.id("worker-fence"), (self) => {
    self.contribute(WorkerRunnerWraps, (inner) => ({
      start: async (address, context) => {
        if (
          sealed ||
          !permit ||
          permit.session !== address.params.session ||
          performance.now() >= permit.deadline ||
          context.abortSignal?.aborted
        )
          throw forbidden("No fresh attempt permit");
        permit = undefined;
        return inner.start(address, context);
      },
      stop: inner.stop.bind(inner),
      retry: inner.retry.bind(inner),
      remove: inner.remove.bind(inner),
      stored: inner.stored.bind(inner),
      state: inner.state.bind(inner),
      pids: inner.pids.bind(inner),
      reload: inner.reload.bind(inner),
    }));
  });
  host.serve(Fence, (_params, self) => {
    const rows = self.table(Slot);
    const runtime = self.registry(ServerRuntime);
    return {
      reserve: async (ref, ctx) => {
        const deadline = performance.now() + 5000;
        const reserved = await self.tx(async (tx) => {
          if (await tx.get(rows, key)) return false;
          tx.put(rows, { ...key, ...ref, stopped: false });
          return true;
        }, ctx);
        if (
          !reserved ||
          sealed ||
          ctx.abortSignal?.aborted ||
          performance.now() >= deadline
        )
          return false;
        permit = { session: ref.session, deadline };
        return true;
      },
      terminal: async (ref, ctx) => {
        await self.tx(async (tx) => {
          const row = await tx.get(rows, key);
          if (
            !row ||
            row.peer !== ref.peer ||
            row.attempt !== ref.attempt ||
            row.session !== ref.session
          )
            throw forbidden("Attempt mismatch");
          sealed = true;
          permit = undefined;
          if (!row.stopped) tx.update(rows, key, { stopped: true });
          return null;
        }, ctx);
        const runner = await runtime.value.runner(ctx);
        if (!runner) throw forbidden("Missing runner");
        await runner.stop(ref.session);
        const state = runner.state()[ref.session];
        return (
          runner.pids().length === 0 && (!state || state.status === "failed")
        );
      },
      phase: async (_input, ctx) => {
        const row = await rows.get(key, ctx);
        return !row ? "empty" : row.stopped ? "stopped" : "reserved";
      },
    };
  });
});
