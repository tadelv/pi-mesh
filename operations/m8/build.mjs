// SPDX-License-Identifier: GPL-3.0-or-later
import { build } from "esbuild";
import process from "node:process";
import { createHash } from "node:crypto";
import { isBuiltin } from "node:module";
import { mkdir, copyFile, chmod, readFile, writeFile } from "node:fs/promises";
import { join, basename } from "node:path";
const dir = process.argv[2];
if (!dir) throw Error("Specify a new output directory");
process.umask(0o077);
await mkdir(dir);
await mkdir(join(dir, "inference-fixture"));
const files = [];
for (const name of ["destination", "origin"]) {
  const bundle = await build({
    entryPoints: [`operations/m8/${name}.mjs`],
    platform: "node",
    bundle: true,
    format: "esm",
    target: "node26",
    metafile: true,
    write: false,
    banner: {
      js: '// SPDX-License-Identifier: GPL-3.0-or-later\nimport {createRequire as makeRequire} from "node:module"; const require=makeRequire(import.meta.url);',
    },
  });
  for (const output of Object.values(bundle.metafile.outputs))
    for (const item of output.imports)
      if (!isBuiltin(item.path))
        throw Error("Unexpected non-builtin dependency");
  const path = name + ".mjs";
  await writeFile(join(dir, path), bundle.outputFiles[0].contents);
  files.push(path);
}
for (const path of [
  "operations/m8/launch",
  "LICENSE",
  "experiments/roam/rpc-fixture/extension.mjs",
  "experiments/roam/rpc-fixture/check.mjs",
  "experiments/roam/inference-codec.test.mjs",
  "experiments/roam/inference-fixture/codec.ts",
  "experiments/roam/inference-fixture/approval.ts",
]) {
  const name = path.includes("/inference-fixture/")
    ? "inference-fixture/" + basename(path)
    : basename(path);
  await copyFile(path, join(dir, name));
  files.push(name);
}
await chmod(join(dir, "launch"), 0o700);
let manifest = "";
for (const name of files.sort())
  manifest +=
    createHash("sha256")
      .update(await readFile(join(dir, name)))
      .digest("hex") +
    "  " +
    name +
    "\n";
await writeFile(join(dir, "SHA256SUMS"), manifest);
