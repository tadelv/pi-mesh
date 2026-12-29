// SPDX-License-Identifier: GPL-3.0-or-later
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { mkdir, readFile, copyFile, writeFile } from "node:fs/promises";
import { fileURLToPath, URL } from "node:url";
import { join } from "node:path";
export async function pack(out, { project, owner, dir }) {
  const base = fileURLToPath(new URL("../../", import.meta.url));
  const supervisor = createHash("sha256")
    .update(await readFile(join(base, "operations/m8/supervisor.mjs")))
    .digest("hex");
  await mkdir(out, { mode: 0o700 });
  const put = (name, data) =>
    writeFile(join(out, name), data, { flag: "wx", mode: 0o600 });
  const info = {
    name: "mesh.codec",
    title: "Artemis codec check",
    version: "0.1.0",
    description:
      "Run one approved offline codec check in a private pi-mesh main.",
  };
  const deps = { "@earendil-works/pi-roam": "1.12.0" };
  await put("plugin.json", JSON.stringify(info));
  await put(
    "package.json",
    JSON.stringify({
      ...info,
      private: true,
      license: "GPL-3.0-or-later",
      type: "module",
      keywords: ["pi-roam-plugin"],
      exports: { "./contract.ts": "./contract.ts" },
      devDependencies: deps,
      peerDependencies: deps,
    }),
  );
  await put(
    "tsconfig.json",
    JSON.stringify({ extends: "@earendil-works/pi-roam/tsconfig.plugin.json" }),
  );
  await put(
    "README.md",
    "# Artemis codec check\n\nOne approved fixed check from a private pi-mesh main. No general shell or job adoption.\n",
  );
  await put(
    "target.ts",
    `// SPDX-License-Identifier: GPL-3.0-or-later\nexport const target=${JSON.stringify({ project, owner, dir, supervisor })};\n`,
  );
  for (const name of [
    "server.ts",
    "worker.ts",
    "plugin.ts",
    "contract.ts",
    "controller.d.ts",
  ])
    await copyFile(join(base, "operations/m8/plugin", name), join(out, name));
  await copyFile(
    join(base, "experiments/roam/mesh-plugin/attempts.ts"),
    join(out, "attempts.ts"),
  );
  await build({
    stdin: {
      contents: `export {provision} from './operations/m8/provision.mjs';export {codecFlow} from './experiments/roam/rpc-fixture/flow.mjs'`,
      resolveDir: base,
    },
    platform: "node",
    bundle: true,
    format: "esm",
    target: "node26",
    outfile: join(out, "controller.js"),
    banner: { js: "// SPDX-License-Identifier: GPL-3.0-or-later" },
  });
}
