// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  defineFacet,
  forbidden,
  until,
  Workspace,
  type SessionId,
  type WorkspaceId,
  type PersonId,
} from "@earendil-works/pi-roam/v1";
import {
  admitOwner,
  callerKey,
  OwnerAccess,
  ServerRuntime,
  SessionAccess,
} from "@earendil-works/pi-roam/v1/server";
import {
  AgentKind,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { History, type Page } from "./contract.ts";
interface Pin {
  path: string;
  digest: string;
  project: WorkspaceId;
  session: SessionId;
  main: string;
  person: PersonId;
}
function requireView(value: unknown): asserts value {
  if (!value) throw forbidden("Saved conversation unavailable");
}
export function viewer(current: () => Readonly<Pin> | undefined) {
  return defineFacet((host) => {
    host.serve(
      History,
      (_, principal, _admitted, self) => {
        const runtime = self.registry(ServerRuntime);
        return {
          read: async (_, ctx) => {
            const pin = current();
            requireView(
              pin &&
                principal.kind === "person" &&
                principal.person === pin.person,
            );
            const key = callerKey(principal);
            const { session, main, project, person } = pin;
            const bytes = await readFile(pin.path);
            requireView(
              createHash("sha256").update(bytes).digest("hex") === pin.digest,
            );
            const saved = JSON.parse(bytes.toString()) as Pin & { page: Page };
            requireView(
              saved.session === session &&
                saved.main === main &&
                saved.project === project &&
                saved.person === person &&
                saved.page.session === session &&
                saved.page.main === main,
            );
            await runtime.value.host.root(async (root) => {
              const owner = await root.get(OwnerAccess, { callerKey: key });
              const access = await root.get(SessionAccess, {
                session,
                callerKey: key,
              });
              const grant = await until(access.answer, () => true, root);
              requireView(grant && grant.ticks.includes("read"));
              const workspace = await root.get(Workspace, {
                workspace: project,
              });
              const agent = await root.get(AgentKind.contract, {
                workspace: session,
                thing: grant.agentThing,
              });
              const children = await until(
                workspace.children,
                () => true,
                root,
              );
              const row = children.rows.find(
                (r) =>
                  r.workspace === session && r.kind === SessionWorkspace.name,
              );
              requireView(
                row?.presence.kind === "present" &&
                  row.presence.access.private &&
                  row.presence.access.count === 0 &&
                  row.presence.access.elevated === 0,
              );
              requireView(
                (await until(agent.main, () => true, root)) === main &&
                  (await until(owner.owner, () => true, root)),
              );
            }, ctx);
            ctx.abortSignal?.throwIfAborted();
            requireView(current() === pin);
            return saved.page;
          },
        };
      },
      { admit: admitOwner },
    );
  });
}
