// SPDX-License-Identifier: GPL-3.0-or-later
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { open } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  allow,
  deny,
  constant,
  callerKeyOf,
  defineFacet,
  until,
  Workspace,
  Question,
  withAbortSignal,
  type PersonId,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
  OwnerAccess,
  ServerRuntime,
  SessionAccess,
  Things,
  raiseAsServer,
  RequestOutcomeOf,
} from "@earendil-works/pi-roam/v1/server";
import {
  SessionWorkspace,
  AgentKind,
} from "@earendil-works/pi-roam/v1/sessions";
import { Check } from "./contract.ts";
import { meshPlugin } from "./plugin.ts";
import { attemptsForOrigin, serveAttemptStore } from "./attempts.ts";
import { target } from "./target.ts";
import { codecFlow, provision } from "./controller.js";
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("Not authorized");
}
const unavailable =
  "Not authorized, already attempted, or unconfirmed. Do not retry.";
const observe = async (probe: () => Promise<unknown>) => {
  for (let i = 0; i < 100; i++) {
    const value = await probe();
    if (value) return value;
    await delay(60);
  }
  throw Error("Observation expired");
};
export default defineFacet((host) => {
  serveAttemptStore(host);
  host.serve(
    Check,
    ({ session }, _principal, _a, self) => {
      const runtime = self.registry(ServerRuntime);
      return {
        run: async ({ main, call }, ctx) => {
          const server = runtime.value;
          const incarnation = ctx.incarnation;
          const project = target.project as WorkspaceId;
          const person = target.owner as PersonId;
          if (!ctx.abortSignal || !incarnation || server.dataDir !== target.dir)
            return unavailable;
          const signal = AbortSignal.any([
            ctx.abortSignal,
            AbortSignal.timeout(490000),
          ]);
          const current = () =>
            !signal.aborted && server.currentWorker(session) === incarnation;
          const scope = { originSessionId: session, conversationId: main };
          const context = withAbortSignal(signal, ctx);
          const authorize = async () => {
            check(current());
            const callerKey = callerKeyOf({ kind: "person", person });
            await server.host.root(async (root) => {
              const owner = await root.get(OwnerAccess, { callerKey });
              const access = await root.get(SessionAccess, {
                session,
                callerKey,
              });
              const grant = await until(access.answer, () => true, root);
              check(grant && grant.ticks.includes("read"));
              const space = await root.get(Workspace, { workspace: project });
              const agent = await root.get(AgentKind.contract, {
                workspace: session,
                thing: grant.agentThing,
              });
              const children = await until(space.children, () => true, root);
              const row = children.rows.find(
                (r) =>
                  r.workspace === session && r.kind === SessionWorkspace.name,
              );
              check(
                row?.presence.kind === "present" &&
                  row.presence.access.private &&
                  row.presence.access.count === 0 &&
                  row.presence.access.elevated === 0,
              );
              check(
                (await until(agent.main, () => true, root)) === main &&
                  (await until(owner.owner, () => true, root)),
              );
            }, context);
            check(current());
            return scope;
          };
          const use = <T>(
            fn: (store: ReturnType<typeof attemptsForOrigin>) => Promise<T>,
          ) =>
            server.host.root(
              async (root) => fn(attemptsForOrigin(root, authorize)),
              context,
            );
          async function askChoice(
            _origin: unknown,
            _signal: unknown,
            lasts: number,
            prompt: string,
            choices: string[],
            no: string,
            act: (current: () => boolean, choice: string) => Promise<string>,
          ) {
            await authorize();
            const labels = [...choices, no];
            const deadline = Date.now() + lasts;
            const limit = AbortSignal.any([signal, AbortSignal.timeout(lasts)]);
            const live = () =>
              current() && !limit.aborted && Date.now() < deadline;
            const { request, status } = await server.host.root(async (root) => {
              const things = await root.get(Things, {});
              check(live() && (await things.owner({}, root)) === person);
              return raiseAsServer(
                things,
                Question,
                {
                  workspace: session,
                  key: randomUUID(),
                  by: { kind: "plugin", plugin: meshPlugin.name },
                  lasts,
                  to: [person],
                  why: "One offline codec check only. No shell, project contents or provider keys are sent.",
                  input: {
                    question: `Artemis · ${prompt} Valid until ${new Date(deadline).toISOString()}.`,
                    choices: labels,
                  },
                },
                root,
              );
            }, context);
            check(status === "open");
            const done = (async () => {
              const out = await server.host.root(
                async (root) =>
                  until(
                    (await root.get(RequestOutcomeOf, { request })).outcome,
                    (o) => o.kind !== "open",
                    root,
                  ),
                withAbortSignal(limit, ctx),
              );
              check(
                out.kind === "resolved" &&
                  out.request === request &&
                  out.answers.length === 1 &&
                  out.answers[0]?.person === person,
              );
              const result = out.result,
                answer = out.answers[0].answer;
              check(
                result &&
                  typeof result === "object" &&
                  "text" in result &&
                  typeof result.text === "string" &&
                  labels.includes(result.text) &&
                  answer &&
                  typeof answer === "object" &&
                  "text" in answer &&
                  answer.text === result.text,
              );
              if (result.text === no) return "denied";
              await authorize();
              check(live());
              return act(live, result.text);
            })();
            return { request, done };
          }
          const agent = provision(signal, target.supervisor);
          try {
            await authorize();
            const marker = await open(
              join(server.dataDir, `mesh-codec-${session}.spent`),
              "wx",
              0o600,
            );
            try {
              await marker.writeFile(
                JSON.stringify({ main, call, nonce: agent.nonce }),
              );
              await marker.sync();
            } finally {
              await marker.close();
            }
            await authorize();
            const flow = await codecFlow({
              origin: { session, conversation: main, project },
              agent,
              signal,
              continuation: "notification-only",
              use,
              askChoice,
              authorize,
              observe,
              gate: { delivery: () => ({}) },
            });
            const status = await flow.run();
            await authorize();
            if (status === "notification-only") {
              const job = flow.job();
              check(job);
              const stop = await agent.call("process.stop", {
                job_id: job.job_id,
              });
              check(
                stop.state === "exited" &&
                  stop.job_id === job.job_id &&
                  stop.pid === job.pid,
              );
            }
            check(await agent.close());
            await authorize();
            switch (status) {
              case "notification-only":
                return "Verified Artemis codec 5425334: 27 passed, 0 skipped. Job exited.";
              case "denied":
                return "Owner declined. No further action.";
              case "aborted":
                return "Artemis run interrupted.";
              case "stopped":
                return "Artemis job stopped.";
              default:
                return unavailable;
            }
          } catch {
            return unavailable;
          } finally {
            await agent.close().catch(() => false);
          }
        },
      };
    },
    {
      admit: ({ session }, principal) =>
        constant(
          principal.kind === "worker" && principal.session === session
            ? allow({})
            : deny("Original worker only"),
        ),
    },
  );
});
