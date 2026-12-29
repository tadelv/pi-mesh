// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { createServer } from "node:net";
import { randomUUID, randomBytes } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { mkdir, writeFile, copyFile } from "node:fs/promises";
import { verifyPrivateTarget } from "../fence-fixture/destination.mjs";
import { channel, requireTrial as check, uuid } from "./channel.ts";
export async function pack(dir, target) {
  await mkdir(dir, { mode: 0o700 });
  const info = {
    name: "mesh.phone",
    version: "0.0.1",
    title: "M8 phone trial",
    description: "One isolated offline test run",
  };
  const put = (name, data) =>
    writeFile(join(dir, name), data, { flag: "wx", mode: 0o600 });
  await put(
    "package.json",
    JSON.stringify({
      ...info,
      private: true,
      license: "GPL-3.0-or-later",
      devDependencies: { "@earendil-works/pi-roam": "1.12.0" },
      exports: { "./contract.ts": "./contract.ts" },
      type: "module",
      keywords: ["pi-roam-plugin"],
      peerDependencies: { "@earendil-works/pi-roam": "1.12.0" },
    }),
  );
  await put(
    "README.md",
    "# M8 phone trial\n\nSingle-use isolated codec check. Never install on shared servers.",
  );
  await put(
    "tsconfig.json",
    JSON.stringify({ extends: "@earendil-works/pi-roam/tsconfig.plugin.json" }),
  );
  await put("plugin.json", JSON.stringify(info));
  await put(
    "target.ts",
    `// SPDX-License-Identifier: GPL-3.0-or-later\nexport const target:string=${JSON.stringify(target)};`,
  );
  await copyFile(
    join(import.meta.dirname, "../attended/channel.ts"),
    join(dir, "channel.ts"),
  );
  for (const name of ["server.ts", "web.tsx", "contract.ts", "plugin.ts"])
    await copyFile(join(import.meta.dirname, name), join(dir, name));
}
export function verify(frame, reply, used, labels) {
  check(
    reply.length === frame.length + 2 && frame.every((v, i) => reply[i] === v),
  );
  const [request, index] = reply.slice(-2);
  uuid(request);
  check(
    !used.has(request) &&
      /^[0-3]$/.test(index) &&
      Number(index) < labels.length,
  );
  used.add(request);
  return labels[Number(index)];
}
export function bridge() {
  let pins,
    link,
    deadline,
    stage = 0;
  const used = new Set();
  const live = () => link?.live() === true && performance.now() < deadline;
  return {
    pin(value) {
      check(!pins);
      pins = Object.freeze({ ...value });
    },
    live,
    async open(t, data, owner, ready) {
      uuid(owner);
      const dir = join(data, "m8-phone");
      await mkdir(dir, { mode: 0o700 });
      const server = randomBytes(32).toString("hex"),
        client = randomBytes(32).toString("hex"),
        run = randomUUID();
      await writeFile(
        join(dir, "pins.json"),
        JSON.stringify({ ...pins, run, owner, server, client }),
        { flag: "wx", mode: 0o600 },
      );
      const listener = createServer();
      listener.maxConnections = 1;
      const signal = AbortSignal.timeout(60000);
      const incoming = once(listener, "connection", { signal });
      incoming.catch(() => {});
      t.after(() => {
        listener.close();
        link?.close();
      });
      listener.listen(join(dir, "trial.sock"));
      await once(listener, "listening");
      await ready(pins);
      const [socket] = await incoming;
      listener.close();
      link = channel(socket, AbortSignal.timeout(960000));
      link.send(server, run);
      await link.expect(
        6000,
        client,
        run,
        owner,
        pins.peer,
        pins.project,
        pins.session,
        pins.main,
        pins.attempt,
        pins.delegation,
      );
      deadline = performance.now() + 720000;
      pins = { ...pins, run };
    },
    offer(expected, job, q) {
      check(live() && expected === ["new", "held", "queued"][stage]);
      const i = stage++;
      if (i === 1) deadline = performance.now() + 210000;
      return async (origin, signal, _lasts, _prompt, actions, no, act) => {
        const permitted = [
          ["Start once"],
          ["Steer once", "Abort run", "Stop job"],
          ["Run tests once"],
        ];
        check(
          no === "Do not authorize" &&
            JSON.stringify(permitted[i]) === JSON.stringify(actions),
        );
        const current = () => live() && !signal.aborted;
        async function valid() {
          await verifyPrivateTarget(origin);
          check(
            current() &&
              origin.session === pins.session &&
              origin.project === pins.project &&
              origin.conversation === pins.main &&
              (await origin.root(origin.inspect)).main === pins.main,
          );
        }
        await valid();
        const request = randomUUID();
        const ms = Math.floor(deadline - performance.now());
        check(ms > 0);
        const frame = [
          String(i),
          pins.attempt,
          pins.run,
          job?.job_id ?? "none",
          job?.session_id ?? "none",
          q?.handle ?? "none",
          request,
          String(Date.now() + ms),
        ];
        link.send(...frame);
        const done = (async () => {
          const reply = await link.receive(10, ms);
          const choice = verify(frame, reply, used, [...actions, no]);
          await valid();
          return choice === no ? "denied" : act(current, choice);
        })();
        return { request, done };
      };
    },
    async finish(status) {
      check(live());
      link.send(status, pins.attempt);
      await link.expect(5000, "seen", pins.attempt);
      link.send("done", pins.attempt);
    },
  };
}
