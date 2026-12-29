// SPDX-License-Identifier: GPL-3.0-or-later
import { createConnection } from "node:net";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, stat } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import {
  defineFacet,
  contribute,
  untilAborted,
  BACKGROUND_CONTEXT as c,
  Question,
  until,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
  admitOwner,
  ServerRuntime,
  Things,
  raiseAsServer,
  RequestOutcomeOf,
} from "@earendil-works/pi-roam/v1/server";
import { trial, Result } from "./contract.ts";
import { target } from "./target.ts";
import { channel, requireTrial as check, uuid } from "./channel.ts";
const actions = [
  ["Start once"],
  ["Steer once", "Abort run", "Stop job"],
  ["Run tests once"],
] as const;
const prompts = [
  "Start one offline Pi job on Artemis for the pinned codec checks (5425334). One automatic follow-up in the separate trial conversation only.",
  "Pi is waiting. Steer requests pass and skip counts without approving tests. Abort interrupts the run. Stop exits this job.",
  "Run the 27 offline codec checks and save report.json in this disposable job?",
];
const states = [
  "held",
  "queued",
  "accepted",
  "aborted",
  "stopped",
  "denied",
  "unknown",
] as const;
type State = (typeof states)[number];
type Receipt = { attempt: string; session: string; status: State };
async function serve(
  runtime: ServerRuntime,
  cancel: AbortSignal,
  update: (value: Receipt) => void,
) {
  if (!target || target !== runtime.dataDir) return;
  const base = join(target, "m8-phone");
  check(((await stat(base)).mode & 0o077) === 0);
  const cfg = JSON.parse(await readFile(join(base, "pins.json"), "utf8"));
  const {
    run,
    client,
    server,
    owner,
    peer,
    project,
    session,
    main,
    attempt,
    delegation,
  } = cfg;
  for (const id of [run, owner, peer, project, session, attempt, delegation])
    uuid(id);
  check(
    /^[0-9]+$/.test(main) &&
      [client, server].every((v) => /^[a-f0-9]{64}$/.test(v)) &&
      client !== server,
  );
  await writeFile(join(base, "reserved"), run, { mode: 0o600, flag: "wx" });
  const link = channel(
    createConnection(join(base, "trial.sock")),
    AbortSignal.any([cancel, AbortSignal.timeout(960000)]),
  );
  const show = (status: State) => update({ session, attempt, status });
  try {
    await link.expect(6000, server, run);
    link.send(
      client,
      run,
      owner,
      peer,
      project,
      session,
      main,
      attempt,
      delegation,
    );
    let destination = "";
    let end = performance.now() + 720000;
    for (let i = 0; i < 3; i++) {
      const frame = await link.receive(8, 15000);
      const [stage, id, bound, job, remote, handle, challenge, expires] = frame;
      check(stage === String(i) && id === attempt && bound === run);
      uuid(challenge);
      const tuple = [job, remote, handle].join(" ");
      if (!i) check(tuple === "none none none");
      else {
        uuid(job);
        uuid(remote);
        uuid(handle);
        if (i === 1) {
          destination = tuple;
          end = performance.now() + 210000;
        } else check(tuple === destination);
        show(i === 1 ? "held" : "queued");
      }
      const lasts = Math.floor(
        Math.min(end - performance.now(), Number(expires) - Date.now()),
      );
      check(Number.isSafeInteger(lasts) && lasts > 0);
      const signal = AbortSignal.any([link.signal, AbortSignal.timeout(lasts)]);
      const labels: string[] = [...actions[i]!, "Do not authorize"];
      const answer = await runtime.host.root(
        async (ctx) => {
          const things = await ctx.get(Things, {});
          const person = await things.owner({}, ctx);
          check(person === owner);
          const question = `${prompts[i]} Expires ${new Date(Date.now() + lasts).toISOString()} (${Math.floor(lasts / 1000)} seconds at issue). ${i ? `Job ${job}, session ${remote}, decision ${handle}.` : ""} Trial origin ${session}, main ${main}, project ${project}, peer ${peer}, delegation ${delegation}, attempt ${attempt}.`;
          const { request, status } = await raiseAsServer(
            things,
            Question,
            {
              workspace: await things.pi({}, ctx),
              key: randomUUID(),
              by: { kind: "plugin", plugin: trial.name },
              lasts,
              to: [person],
              why: "One isolated M8 phone trial. No production changes.",
              input: { question, choices: labels },
            },
            ctx,
          );
          check(status === "open");
          const out = await until(
            (await ctx.get(RequestOutcomeOf, { request })).outcome,
            (v) => v.kind !== "open",
            ctx,
          );
          check(
            out.kind === "resolved" &&
              out.request === request &&
              out.answers.length === 1 &&
              out.answers[0]?.person === person,
          );
          const result = out.result;
          const choice = out.answers[0].answer;
          check(
            result &&
              typeof result === "object" &&
              "text" in result &&
              typeof result.text === "string" &&
              labels.includes(result.text) &&
              choice &&
              typeof choice === "object" &&
              "text" in choice &&
              choice.text === result.text,
          );
          check((await things.owner({}, ctx)) === owner);
          return [request, String(labels.indexOf(result.text))];
        },
        withAbortSignal(signal, c),
      );
      check(
        link.live() &&
          !signal.aborted &&
          performance.now() < end &&
          Date.now() < Number(expires),
      );
      link.send(...frame, ...answer);
      if (answer[1] !== "0" || i === 2) break;
    }
    const [result, id] = await link.receive(2, 24000);
    check(id === attempt && states.some((s) => s === result));
    show(result as State);
    link.send("seen", attempt);
    await link.expect(4000, "done", attempt);
  } catch {
    show("unknown");
  } finally {
    link.close();
  }
}
export default defineFacet((host) => {
  let latest: Receipt | undefined;
  const watchers = new Set<(value: Receipt) => void>();
  host.serve(
    Result,
    (_, principal, _a, self) => {
      if (!latest || principal.kind !== "person")
        throw Error("Trial not started");
      const receipt = self.writable(latest);
      const set = (v: Receipt) => receipt.set(v);
      self.onLive(async (ctx) => {
        watchers.add(set);
        try {
          if (latest) set(latest);
          await untilAborted(ctx);
        } finally {
          watchers.delete(set);
        }
      });
      return { receipt: self.derive([receipt], ([v]) => v) };
    },
    { admit: admitOwner },
  );
  contribute(host, trial.id("phone"), (self) => {
    const runtime = self.registry(ServerRuntime);
    self.open(
      async () => {
        const control = new AbortController();
        const timer = setTimeout(() => {
          void serve(runtime.value, control.signal, (v) => {
            latest = v;
            for (const set of watchers) set(v);
          }).catch(() => console.error("Phone endpoint closed"));
        }, 1200);
        return () => {
          clearTimeout(timer);
          control.abort();
        };
      },
      async (close) => close(),
    );
  });
});
