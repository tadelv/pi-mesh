// SPDX-License-Identifier: GPL-3.0-or-later
import { createConnection } from "node:net";
import { readFile, writeFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { channel, requireTrial, uuid, type Link } from "./channel.ts";
import { split, target } from "./target.ts";
import type { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
export type Config = {
  run: string;
  peer: string;
  id: string;
  folder: string;
  dir: string;
  cold: boolean;
};
export async function endpoint(
  runtime: ServerRuntime,
  role: "origin" | "destination",
  cancel: AbortSignal,
  run: (link: Link, cfg: Config) => Promise<void>,
) {
  if (!target || target !== runtime.dataDir || cancel.aborted) return;
  const base = join(target, split ? "m8-split" : "m8-once");
  const cold =
    split &&
    role === "origin" &&
    (await stat(join(base, "read")).then(
      () => true,
      (e) => {
        if (e.code !== "ENOENT") throw e;
        return false;
      },
    ));
  const dir = cold ? join(base, "read") : base;
  const meta = await stat(dir);
  requireTrial(meta.isDirectory() && (meta.mode & 0o077) === 0);
  const config = JSON.parse(await readFile(join(dir, "config.json"), "utf8"));
  requireTrial(
    config.role === role &&
      config.peer !== config.id &&
      /^[a-f0-9]{64}$/.test(config.client) &&
      /^[a-f0-9]{64}$/.test(config.server) &&
      config.client !== config.server,
  );
  uuid(config.run);
  uuid(config.id);
  uuid(config.peer);
  const mark = (name: string) =>
    writeFile(join(dir, name), config.run, { flag: "wx", mode: 0o600 });
  await mark("reserved");
  if (cold) {
    requireTrial((await readFile(join(base, "done"), "utf8")) === config.run);
    for (const name of ["stopped", "unconfirmed"]) {
      const missing = await stat(join(base, name)).then(
        () => false,
        (e) => e.code === "ENOENT",
      );
      requireTrial(missing);
    }
  }
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(1800000)]);
  const link = channel(createConnection(join(dir, "trial.sock")), signal);
  try {
    await link.expect(6000, config.server, config.run);
    link.send(config.client, config.run);
    await run(link, {
      id: config.id,
      peer: config.peer,
      run: config.run,
      folder: join(base, "workspace"),
      dir: base,
      cold,
    });
    await mark("done");
  } catch {
    await mark("unconfirmed");
  } finally {
    link.close();
  }
}
