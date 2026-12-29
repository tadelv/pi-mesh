// SPDX-License-Identifier: GPL-3.0-or-later
/* global URL */
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
export async function stage(dir, target, role, split = false) {
  if (!["origin", "destination"].includes(role) || !target.startsWith("/"))
    throw Error("Missing target");
  await mkdir(dir, { mode: 0o700 });
  const put = (name, data) =>
    writeFile(join(dir, name), data, { flag: "wx", mode: 0o600 });
  const info = {
    name: split ? "mesh.restart" : "mesh.attended",
    title: "M8 attended trial",
    description: "One scoped, fixed M8 trial.",
    version: "0.0.1",
  };
  const deps = { "@earendil-works/pi-roam": "1.12.0" };
  await put(
    "package.json",
    JSON.stringify({
      ...info,
      private: true,
      type: "module",
      license: "GPL-3.0-or-later",
      keywords: ["pi-roam-plugin"],
      peerDependencies: deps,
      devDependencies: deps,
    }),
  );
  await put("plugin.json", JSON.stringify(info));
  await put(
    "tsconfig.json",
    JSON.stringify({ extends: "@earendil-works/pi-roam/tsconfig.plugin.json" }),
  );
  await put(
    "README.md",
    "# M8 attended trial\n\nOne private delegation check for temporary M8 servers only. See ADR 0093. Never install on shared servers.",
  );
  await put(
    "target.ts",
    `// SPDX-License-Identifier: GPL-3.0-or-later\nexport const target:string=${JSON.stringify(target)};export const split:boolean=${split};\n`,
  );
  await put(
    "plugin.ts",
    `// SPDX-License-Identifier: GPL-3.0-or-later
import {plugin} from "@earendil-works/pi-roam/v1";export const meshPlugin=plugin("${info.name}");`,
  );
  for (const source of [
    "channel",
    "contract",
    "endpoint",
    "decision",
    ...(role === "origin"
      ? [
          "reader",
          "history",
          ...(split ? ["web"] : []),
          "worker",
          "server",
          "../mesh-plugin/attempts",
          "../fence-fixture/continue",
          "../fence-fixture/reconcile",
        ]
      : ["destination"]),
  ]) {
    const ext = source === "web" ? ".tsx" : ".ts";
    const raw = await readFile(
      new URL(`./${source}${ext}`, import.meta.url),
      "utf8",
    );
    await put(
      (source === "contract"
        ? "private"
        : source === "destination"
          ? "server"
          : source.split("/").at(-1)) + ext,
      raw
        .replaceAll("mesh.attended", info.name)
        .replaceAll("./contract.ts", "./private.ts")
        .replaceAll("../mesh-plugin/", "./")
        .replaceAll("../fence-fixture/", "./"),
    );
  }
}
