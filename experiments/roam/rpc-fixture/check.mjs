// SPDX-License-Identifier: GPL-3.0-or-later
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { execPath } from "node:process";
import { promisify } from "node:util";
const files = [
  [
    "inference-codec.test.mjs",
    "91cf1000756dd70d1ca5da951240b63ae0a31cd1df72a07bcf11358d386d45cb",
  ],
  [
    "inference-fixture/codec.ts",
    "c77163f52e335acdad2ec74443a1434e46e1e60c79b5075ee7682f1e047e684a",
  ],
  [
    "inference-fixture/approval.ts",
    "dcda45f6aa1aa042e542410bb17b71e4ad3b58e3c2872b20940fffbedd3bff5c",
  ],
];
async function pinned(dir, write) {
  for (const [path, digest] of files) {
    const bytes = await readFile(join(dir, path));
    if (createHash("sha256").update(bytes).digest("hex") !== digest)
      throw Error("Reviewed suite pin changed");
    if (write)
      await writeFile(join(write, path), bytes, { flag: "wx", mode: 0o400 });
  }
}
export async function prepare(source, project) {
  const dir = join(project, "suite");
  await mkdir(dir);
  await mkdir(join(dir, "inference-fixture"));
  await pinned(source, dir);
}
export function passing(tap) {
  const lines = tap.trim().split(/\r?\n/);
  const summary = lines.slice(-9, -1).join("\n");
  const cases = lines.filter((line) => /^ok \d+ - /.test(line));
  if (
    summary !==
      "1..27\n# tests 27\n# suites 0\n# pass 27\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0" ||
    cases.length !== 27 ||
    cases.some((line, i) => !line.startsWith(`ok ${i + 1} - `)) ||
    /^not ok |^Bail out!/m.test(tap)
  )
    throw Error("Missing complete passing codec run");
}
export async function runCheck(project, signal) {
  const cwd = join(project, "suite");
  await pinned(cwd);
  const { stdout, stderr } = await promisify(execFile)(
    execPath,
    [
      "--permission",
      `--allow-fs-read=${cwd}`,
      "--test",
      "--test-isolation=none",
      "--test-reporter=tap",
      "inference-codec.test.mjs",
    ],
    { cwd, env: {}, timeout: 5000, maxBuffer: 65536, signal },
  );
  if (stderr) throw Error("Unexpected diagnostics");
  passing(stdout);
  return stdout;
}
