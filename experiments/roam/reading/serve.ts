// SPDX-License-Identifier: GPL-3.0-or-later
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { writeFileSync, renameSync } from "node:fs";
import { readFile } from "node:fs/promises";
import {
  defineFacet,
  allow,
  deny,
  constant,
  callerKeyOf,
  type Context,
  forbidden,
  until,
  Workspace,
  type SessionId,
  type WorkspaceId,
  type PersonId,
} from "@earendil-works/pi-roam/v1";
import {
  admitOwner,
  OwnerAccess,
  ServerRuntime,
  SessionAccess,
} from "@earendil-works/pi-roam/v1/server";
import {
  AgentKind,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { Feed, History, type Page } from "./contract.ts";
export interface Pin {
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
          read: async (request, ctx) => {
            const pin = current();
            requireView(
              pin &&
                request.session === pin.session &&
                principal.kind === "person" &&
                principal.person === pin.person,
            );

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
            await permitted(runtime.value, pin, ctx);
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

type Selection = Omit<Pin, "digest">;
async function permitted(
  runtime: ServerRuntime,
  { session, person, project, main }: Selection,
  ctx: Context,
) {
  const key = callerKeyOf({ kind: "person", person });
  await runtime.host.root(async (root) => {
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
    const children = await until(workspace.children, () => true, root);
    const row = children.rows.find(
      (r) => r.workspace === session && r.kind === SessionWorkspace.name,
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
}
// One fresh, private test session. Never re-arm after a worker replacement.
export function recorder(
  selected: () => Readonly<Selection> | undefined,
  install: (pin: Readonly<Pin>) => void,
) {
  let bound: Readonly<Selection> | undefined,
    worker: unknown,
    through = 0;
  return defineFacet((host) => {
    host.serve(
      Feed,
      (_, principal, _admitted, self) => {
        const runtime = self.registry(ServerRuntime);
        function eligible(ctx: { incarnation?: unknown }, main: string) {
          const pin = selected();
          if (
            !pin ||
            (bound && pin !== bound) ||
            pin.main !== main ||
            principal.kind !== "worker" ||
            principal.session !== pin.session ||
            !ctx.incarnation ||
            ctx.incarnation !== runtime.value.currentWorker(pin.session) ||
            (worker && worker !== ctx.incarnation)
          )
            return;
          return pin;
        }
        return {
          select: async ({ main }, ctx) => {
            const pin = eligible(ctx, main);
            if (!pin) return "";
            await permitted(runtime.value, pin, ctx);
            if (eligible(ctx, main) !== pin) return "";
            bound = pin;
            worker = ctx.incarnation;
            return pin.person;
          },
          publish: async ({ main, answer, earlier, rows }, ctx) => {
            const pin = eligible(ctx, main);
            if (
              !pin ||
              !worker ||
              answer <= through ||
              rows.at(-1)?.role !== "Assistant"
            )
              return false;
            const { project, session, person, path } = pin;
            const bytes = JSON.stringify({
              project,
              session,
              person,
              main,
              page: {
                session,
                main,
                saved: new Date().toISOString(),
                earlier,
                rows,
              },
            });
            if (Buffer.byteLength(bytes) > 131072) return false;
            await permitted(runtime.value, pin, ctx);
            ctx.abortSignal?.throwIfAborted();
            if (eligible(ctx, main) !== pin || answer <= through) return false;
            through = answer;
            writeFileSync(path + ".new", bytes, { flag: "wx", mode: 0o600 });
            renameSync(path + ".new", path);
            install(
              Object.freeze({
                ...pin,
                digest: createHash("sha256").update(bytes).digest("hex"),
              }),
            );
            return true;
          },
        };
      },
      {
        admit: (_, principal) =>
          constant(
            principal.kind === "worker" ? allow({}) : deny("Worker only"),
          ),
      },
    );
  });
}
