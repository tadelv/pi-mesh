// SPDX-License-Identifier: GPL-3.0-or-later
import { constant, defineFacet, forbidden } from "@earendil-works/pi-roam/v1";
import {
  DEFAULT_PROMPT_CACHE,
  type ModelsRefreshedAt,
} from "@earendil-works/pi-roam/v1/providers";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
  ModelDefinitions,
  ModelRows,
  modelInfo,
  modelRows,
} from "@earendil-works/pi-roam/v1/server/providers";
import { model, Local, trial } from "./contract.ts";
const Catalog = trial.local("catalog", {
  version: 1,
  params: {},
  members: { rows: ModelRows },
});
const refuse = async () => {
  throw forbidden("Fixed offline trial");
};
export default defineFacet((host, self) => {
  serveAttemptStore(host);
  serveHistory(host);
  attach(host);
  host.serve(Catalog, (_, object) => ({
    rows: modelRows(object, constant([modelInfo(model)])),
  }));
  thingServer(host, Local, {
    implement: ({ self: object }) => ({
      info: constant({
        providerType: model.provider,
        providerName: model.name,
        method: "api_key" as const,
        status: "signedIn" as const,
        catalog: { kind: "listed" as const },
      }),
      models: object.list("models", object.get(Catalog, {}).rows).value,
      authorize: async () => ({ auth: {} }),
      signInAgain: refuse,
      refreshModels: refuse,
      modelsRefreshedAt: constant<ModelsRefreshedAt>({ kind: "none" }),
      promptCache: constant(DEFAULT_PROMPT_CACHE),
      setPromptCache: refuse,
    }),
  });
  self.contribute(ModelDefinitions, [
    {
      kind: Local.name,
      definition: async (_, id) => (id === model.id ? model : undefined),
      typed: async () => [],
    },
  ]);
});
import {
  allow,
  deny,
  contribute,
  sessionOf,
  until,
  idOf,
  ThingsList,
  Workspace,
  BACKGROUND_CONTEXT as c,
  withAbortSignal,
  type SessionId,
  type FolderPath,
} from "@earendil-works/pi-roam/v1";
import {
  WorkerRunnerWraps,
  Things,
  makeThing,
  makeWorkspace,
  ServerRuntime,
  OneThing,
} from "@earendil-works/pi-roam/v1/server";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import {
  AgentKind,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { performance } from "node:perf_hooks";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { split, target as dataDir } from "./target.ts";
import { hrtime } from "node:process";
import { join } from "node:path";
import { writeFile, readFile, realpath } from "node:fs/promises";
import { Check, Notice, notice } from "./contract.ts";
import { endpoint } from "./endpoint.ts";
import { ask } from "./decision.ts";
import { requireTrial, uuid } from "./channel.ts";
import {
  serveAttemptStore,
  attemptsForOrigin,
} from "../mesh-plugin/attempts.ts";
import { serveHistory } from "./reader.ts";
import { reconcile } from "../fence-fixture/reconcile.ts";
function attach(host: Parameters<typeof serveAttemptStore>[0]) {
  let stopPath: string | undefined;
  let target: SessionId | undefined,
    stopped = false,
    permit = false;
  let started = false;
  let claim:
    | ((id: string, main: string, provider: string) => Promise<boolean>)
    | undefined;
  host.serve(
    Check,
    ({ session }, _principal, _admitted, self) => {
      const runtime = self.registry(ServerRuntime);
      return {
        consume: async ({ id, main, provider }, ctx) => {
          const current = claim;
          if (
            session !== target ||
            !current ||
            permit ||
            stopped ||
            !ctx.incarnation ||
            ctx.incarnation !== runtime.value.currentWorker(session)
          )
            return false;
          claim = undefined;
          return (
            (await current(id, main, provider)) &&
            !stopped &&
            ctx.incarnation === runtime.value.currentWorker(session)
          );
        },
      };
    },
    {
      admit: ({ session }, p) =>
        constant(
          p.kind === "worker" && p.session === session
            ? allow({})
            : deny("Wrong worker"),
        ),
    },
  );
  contribute(host, trial.id("origin"), (self) => {
    const runtime = self.registry(ServerRuntime);
    self.contribute(WorkerRunnerWraps, (inner) => ({
      start: async (address, context) => {
        // A spent endpoint does not run its callback on a later server boot.
        // Recover the denial only, never the one-use permit.
        if (split && !target && dataDir && runtime.value.dataDir === dataDir) {
          const base = join(dataDir, "m8-split");
          const pinned = await readFile(join(base, "pins.json"), "utf8").catch(
            (error) => {
              if (error.code !== "ENOENT") throw error;
              return undefined;
            },
          );
          if (pinned !== undefined) {
            const session = JSON.parse(pinned).session;
            uuid(session);
            requireTrial(address.params.session !== session);
          }
        }
        if (target && address.params.session === target) {
          requireTrial(permit && !stopped && claim);
          permit = false;
          started = true;
        }
        return inner.start(address, context);
      },
      stop(session) {
        if (target && session === target && !stopped) {
          stopped = true;
          if (stopPath) writeFileSync(stopPath, "stopped", { mode: 0o600 });
        }
        return inner.stop(session);
      },
      retry: inner.retry.bind(inner),
      remove: inner.remove.bind(inner),
      stored: inner.stored.bind(inner),
      state: inner.state.bind(inner),
      pids: inner.pids.bind(inner),
      reload: inner.reload.bind(inner),
    }));
    self.open(
      async () => {
        const control = new AbortController();
        const timer = setTimeout(() => {
          const rt = runtime.value;
          void endpoint(rt, "origin", control.signal, async (link, cfg) => {
            if (split) stopPath = join(cfg.dir, "stopped");
            const folder = (await realpath(cfg.folder)) as FolderPath;
            requireTrial(folder === cfg.folder);
            const root = rt.host;
            const create = () =>
              root.root(
                async (ctx) => {
                  const things = await ctx.get(Things, {});
                  const person = await things.owner({}, ctx);
                  const by = { kind: "person" as const, person };
                  const project = (
                    await makeWorkspace(
                      things,
                      Project,
                      {
                        workspace: await things.pi({}, ctx),
                        name: "M8 · Phobos",
                        by,
                        input: { folder },
                      },
                      ctx,
                    )
                  ).workspace;
                  const provider = (
                    await makeThing(
                      things,
                      Local,
                      {
                        workspace: project,
                        by,
                        name: "M8 notice only",
                        input: {},
                      },
                      ctx,
                    )
                  ).thing;
                  const machine = await until(
                    (await ctx.get(OneThing, { kind: ThisDevice.name })).thing,
                    (id) => !!id,
                    ctx,
                  );
                  requireTrial(machine);
                  const session = sessionOf(
                    (
                      await makeWorkspace(
                        things,
                        SessionWorkspace,
                        {
                          workspace: project,
                          name: split
                            ? "M8 · Restart decision"
                            : "M8 · Artemis decision",
                          by: { kind: "plugin", plugin: trial.name },
                          input: {
                            shared: false,
                            location: {
                              kind: "folder",
                              location: {
                                machine:
                                  machine as import("@earendil-works/pi-roam/v1/environments").MachineId,
                                folder,
                              },
                            },
                            model: {
                              provider,
                              model: model.id,
                              thinking: "off",
                            },
                          },
                        },
                        ctx,
                      )
                    ).workspace,
                  );
                  target = session;
                  return { session, project, provider, machine, person };
                },
                withAbortSignal(link.signal, c),
              );
            const pinPath = join(cfg.dir, "pins.json");
            type Pins = Awaited<ReturnType<typeof create>> & {
              main: string;
              peer: string;
              id: string;
              run: string;
              delegationId: string;
              attemptId: string;
              at: number;
            };
            const pins: Pins | undefined = cfg.cold
              ? JSON.parse(await readFile(pinPath, "utf8"))
              : undefined;
            requireTrial(
              !cfg.cold ||
                (pins &&
                  pins.run === cfg.run &&
                  pins.id === cfg.id &&
                  pins.peer === cfg.peer),
            );
            const { session, project, provider, machine, person } =
              pins ?? (await create());
            target = session;
            const verify = async (idle = true) =>
              root.root(
                async (ctx) => {
                  requireTrial(
                    link.live() &&
                      !stopped &&
                      (await realpath(folder)) === folder &&
                      (await (await ctx.get(Things, {})).owner({}, ctx)) ===
                        person,
                  );
                  const entries = await until(
                    (await ctx.get(Workspace, { workspace: project })).children,
                    () => true,
                    ctx,
                  );
                  const row = entries.rows.find(
                    (r) =>
                      r.workspace === session &&
                      r.kind === SessionWorkspace.name,
                  );
                  requireTrial(
                    row?.presence.kind === "present" &&
                      row.presence.access.private === true &&
                      row.presence.access.count === 0 &&
                      row.presence.access.elevated === 0,
                  );
                  const list = await ctx.get(ThingsList, {
                    workspace: session,
                    kind: AgentKind.name,
                    from: "",
                  });
                  const { rows } = await until(
                    list.list,
                    (v) => v.rows.length > 0,
                    ctx,
                  );
                  requireTrial(rows.length === 1 && rows[0]);
                  const agent = await ctx.get(AgentKind.contract, {
                    workspace: session,
                    thing: idOf(AgentKind, rows[0])!,
                  });
                  const main = await until(agent.main, (v) => v !== null, ctx);
                  requireTrial(main);
                  const location = await until(agent.location, () => true, ctx),
                    choice = await until(agent.model, () => true, ctx);
                  const turn = (
                    await until(
                      agent.conversations,
                      (v) =>
                        !idle ||
                        !started ||
                        v.rows.some((r) => r.conversation === main),
                      ctx,
                    )
                  ).rows.find((r) => r.conversation === main)?.run.kind;
                  requireTrial(
                    choice?.provider === provider &&
                      choice.model === model.id &&
                      choice.thinking === "off" &&
                      location?.machine === machine &&
                      location.folder === folder &&
                      (!idle ||
                        (!turn && !started && !rt.currentWorker(session)) ||
                        turn === "idle") &&
                      link.live() &&
                      !stopped,
                  );
                  return main;
                },
                withAbortSignal(
                  AbortSignal.any([link.signal, AbortSignal.timeout(6000)]),
                  c,
                ),
              );
            const main = await verify();
            const scope = { originSessionId: session, conversationId: main };
            const use = <T>(
              fn: (store: ReturnType<typeof attemptsForOrigin>) => Promise<T>,
            ) =>
              root.root(
                (ctx) =>
                  fn(
                    attemptsForOrigin(
                      ctx as unknown as import("@earendil-works/pi-roam/v1").Ctx,
                      async () =>
                        (await verify(false)) === main ? scope : null,
                    ),
                  ),
                withAbortSignal(
                  AbortSignal.any([link.signal, AbortSignal.timeout(35000)]),
                  c,
                ),
              );
            const clock = () => Number(hrtime.bigint() / 1000000n);
            if (!pins) {
              const { attempt } = await use((store) =>
                store.create({
                  requestId: randomUUID(),
                  peerId: cfg.peer,
                  assignment: "Report the isolated test decision.",
                }),
              );
              const { delegationId, attemptId } = attempt;
              const ref = { delegationId, attemptId };
              link.send(delegationId, attemptId, session);
              const [armed, remote] = await link.receive(2, 240000);
              uuid(remote);
              requireTrial(armed === attemptId);
              const request = await ask(
                rt,
                link,
                `Phobos → Artemis · Start one private Gemma 4 missing-value test? Approve status sharing separately in the Artemis Inbox on your phone. One check four minutes after acceptance; one automatic notice here if approved. No tools except the fixed report. Origin ${session}, main ${main}, peer ${cfg.peer}, destination ${remote}, delegation ${delegationId}, attempt ${attemptId}.`,
                "Start one Artemis test",
                1200000,
                session,
              );
              requireTrial(
                (await use((store) => store.claimDispatch(ref))) &&
                  (await verify()) === main &&
                  !stopped,
              );
              link.send("dispatch", attemptId, request);
              const [bound, sub] = await link.receive(2, 12000);
              requireTrial(
                bound === remote &&
                  sub &&
                  /^[1-9][0-9]*$/.test(sub) &&
                  Number.isSafeInteger(Number(sub)),
              );
              const accepted = {
                ...ref,
                peerId: cfg.peer,
                sessionId: remote,
                submissionId: sub,
              };
              await use((store) => store.bind(accepted));
              if (split) {
                requireTrial(
                  !stopped && !started && !rt.currentWorker(session),
                );
                await writeFile(
                  pinPath,
                  JSON.stringify({
                    session,
                    project,
                    provider,
                    machine,
                    person,
                    main,
                    peer: cfg.peer,
                    id: cfg.id,
                    run: cfg.run,
                    ...ref,
                    at: clock(),
                  }),
                  { flag: "wx", mode: 0o600 },
                );
                link.send("bound", attemptId);
                await link.expect(6000, "park", attemptId);
                return;
              }
            }
            const page = await use((store) => store.list());
            const row = page.rows[0];
            requireTrial(
              row &&
                page.rows.length === 1 &&
                !page.next &&
                row.peerId === cfg.peer &&
                row.dispatch === "bound" &&
                row.binding &&
                !row.outcome &&
                !(await use((store) =>
                  store.currentNotification({
                    delegationId: row.delegationId,
                    attemptId: row.attemptId,
                  }),
                )),
            );
            const { delegationId, attemptId } = row;
            const ref = { delegationId, attemptId };
            const { sessionId: remote, submissionId: sub } = row.binding;
            const binding = {
              ...ref,
              peerId: cfg.peer,
              sessionId: remote,
              submissionId: sub,
            };
            if (pins) {
              requireTrial(
                pins.main === main &&
                  pins.delegationId === delegationId &&
                  pins.attemptId === attemptId &&
                  Number.isSafeInteger(pins.at) &&
                  clock() >= pins.at &&
                  clock() - pins.at < 240000 &&
                  !rt.currentWorker(session),
              );
              link.send(
                "readOnly",
                delegationId,
                attemptId,
                session,
                remote,
                sub,
                String(pins.at),
              );
              await link.expect(255000, "sample", attemptId);
              requireTrial(
                clock() - pins.at >= 240000 && clock() - pins.at < 250000,
              );
            } else {
              const due = performance.now() + 240000;
              link.send("bound", attemptId);
              await link.expect(255000, "sample", attemptId);
              requireTrial(performance.now() >= due);
            }
            const deadline = performance.now() + 35000;
            const active = () =>
              !stopped && link.live() && performance.now() < deadline;
            let decision: string | undefined,
              reads = 0;
            const result = await use((store) =>
              reconcile(
                store,
                scope,
                async (t) => {
                  requireTrial(
                    active() &&
                      ++reads <= 3 &&
                      t.peerId === cfg.peer &&
                      t.session_id === remote &&
                      t.submission_id === sub &&
                      t.delegation_id === delegationId &&
                      t.attempt_id === attemptId &&
                      (await verify()) === main,
                  );
                  link.send("read", attemptId, String(reads));
                  const [same, value] = await link.receive(2, 9000);
                  uuid(value);
                  requireTrial(
                    same === attemptId && (!decision || value === decision),
                  );
                  decision = value;
                  return {
                    ...binding,
                    revision: 1,
                    outcome: { kind: "input-required", requestId: value },
                  };
                },
                async () =>
                  active() &&
                  (await verify()) === main &&
                  !rt.currentWorker(session)
                    ? "ready"
                    : "revoked",
                async (offer) => {
                  requireTrial(
                    offer.notice === notice &&
                      offer.originSessionId === session &&
                      offer.conversationId === main &&
                      reads === 3 &&
                      (await verify()) === main &&
                      active() &&
                      !rt.currentWorker(session),
                  );
                  const id = offer.requestId;
                  const untilStart = performance.now() + 5000;
                  claim = async (key, conversation, choice) =>
                    key === id &&
                    conversation === main &&
                    choice === provider &&
                    (await verify()) === main &&
                    active() &&
                    performance.now() < untilStart;
                  permit = true;
                  try {
                    const submissionId = await root.root(
                      async (ctx) =>
                        (await ctx.get(Notice, { session })).deliver(
                          { main, id },
                          ctx,
                        ),
                      withAbortSignal(
                        AbortSignal.any([
                          link.signal,
                          AbortSignal.timeout(10000),
                        ]),
                        c,
                      ),
                    );
                    return {
                      session,
                      conversation: main,
                      requestId: id,
                      submissionId,
                    };
                  } finally {
                    claim = undefined;
                    permit = false;
                  }
                },
                active,
                ref,
              ),
            );
            requireTrial(
              result === "accepted" &&
                (await use((store) => store.currentNotification(ref)))
                  ?.state === "accepted",
            );
            link.send("accepted", attemptId);
            await link.expect(3000, "done", attemptId);
          }).catch(() => console.error("M8 origin unavailable"));
        }, 1200);
        return () => {
          clearTimeout(timer);
          control.abort();
        };
      },
      async (close) => close(),
    );
  });
}
