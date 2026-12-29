// SPDX-License-Identifier: GPL-3.0-or-later
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  until,
  Workspace,
  type SessionId,
  type Ctx,
} from "@earendil-works/pi-roam/v1";
import {
  admitOwner,
  callerKey,
  OwnerAccess,
  ServerRuntime,
  SessionAccess,
  Things,
} from "@earendil-works/pi-roam/v1/server";
import {
  AgentKind,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
  attemptsForOrigin,
  type serveAttemptStore,
} from "../mesh-plugin/attempts.ts";
import { requireTrial, uuid } from "./channel.ts";
import { target, split } from "./target.ts";
import { History } from "./history.ts";
export function serveHistory(host: Parameters<typeof serveAttemptStore>[0]) {
  if (!split) return;
  host.serve(
    History,
    (_, principal, _admitted, self) => {
      const runtime = self.registry(ServerRuntime);
      return {
        read: async (_, ctx) => {
          const rt = runtime.value;
          requireTrial(
            target && rt.dataDir === target && principal.kind === "person",
          );
          const key = callerKey(principal);
          const pins = JSON.parse(
            await readFile(join(target, "m8-split", "pins.json"), "utf8"),
          );
          const { project, main, attemptId, delegationId, peer, person } = pins;
          const session: SessionId = pins.session;
          for (const id of [
            session,
            project,
            attemptId,
            delegationId,
            peer,
            person,
          ])
            uuid(id);
          const check = () =>
            rt.host.root(async (root) => {
              const owner = await root.get(OwnerAccess, { callerKey: key });
              const access = await root.get(SessionAccess, {
                session,
                callerKey: key,
              });
              const grant = await until(access.answer, () => true, root);
              requireTrial(
                grant &&
                  (await until(owner.owner, () => true, root)) &&
                  (await (await root.get(Things, {})).owner({}, root)) ===
                    person,
              );
              const children = await until(
                (await root.get(Workspace, { workspace: project })).children,
                () => true,
                root,
              );
              const row = children.rows.find(
                (r) =>
                  r.workspace === session && r.kind === SessionWorkspace.name,
              );
              requireTrial(
                row?.presence.kind === "present" &&
                  row.presence.access.private &&
                  row.presence.access.count === 0 &&
                  row.presence.access.elevated === 0,
              );
              const agent = await root.get(AgentKind.contract, {
                workspace: session,
                thing: grant.agentThing,
              });
              const actual = await until(agent.main, () => true, root);
              requireTrial(actual && actual === main);
              return { originSessionId: session, conversationId: actual };
            }, ctx);
          const store = attemptsForOrigin(ctx as unknown as Ctx, check);
          const ref = { delegationId, attemptId };
          const row = await store.get(ref);
          requireTrial(
            row &&
              row.peerId === peer &&
              row.dispatch === "bound" &&
              row.binding &&
              row.assignment === "Report the isolated test decision.",
          );
          const saved = await store.currentNotification(ref);
          await check();
          ctx.abortSignal?.throwIfAborted();
          const info = { session, attempt: attemptId };
          if (saved?.state !== "accepted")
            return { ...info, state: saved?.state ?? "bound" };
          requireTrial(
            saved.revision === 1 &&
              row.outcome?.revision === 1 &&
              saved.outcome.kind === "input-required" &&
              row.outcome.outcome.kind === "input-required" &&
              saved.outcome.requestId === row.outcome.outcome.requestId,
          );
          return {
            ...info,
            state: "accepted",
            decision: saved.outcome.requestId,
          };
        },
      };
    },
    { admit: admitOwner },
  );
}
