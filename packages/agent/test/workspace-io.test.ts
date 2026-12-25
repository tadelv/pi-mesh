// SPDX-License-Identifier: GPL-3.0-or-later

import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Swap the validated parent at the exact syscall boundary, not after a sleep.
// This runs in the child so the test process never changes cwd or patches fs.
const swap = `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const {path, name, outside} = JSON.parse(process.argv[2]);
const method = name ? "mkdirSync" : "opendirSync";
const original = fs[method];
fs[method] = (...args) => {
  fs.renameSync(path, path + "-original");
  fs.symlinkSync(outside, path);
  return original(...args);
};
syncBuiltinESMExports();
await import(process.argv[1]);
`;

describe("workspace helper pins the checked parent", () => {
  for (const action of ["list", "create"]) {
    it(`${action} cannot be redirected by replacing the parent with an escaping symlink`, async () => {
      const tmp = await realpath(
        await mkdtemp(join(tmpdir(), "pi-mesh-swap-")),
      );
      try {
        const root = join(tmp, "root");
        const path = join(root, "project");
        const outside = join(tmp, "outside");
        await mkdir(join(path, "inside"), { recursive: true });
        await mkdir(join(outside, "secret"), { recursive: true });
        const { dev, ino, birthtimeNs } = await stat(root, { bigint: true });
        const result = execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            swap,
            new URL("../src/workspace-io.ts", import.meta.url).href,
            JSON.stringify({
              root,
              pinned: `${dev}:${ino}:${birthtimeNs}`,
              path,
              outside,
              name: action === "create" ? "new" : undefined,
            }),
          ],
          { encoding: "utf8", env: {}, timeout: 5000 },
        );
        expect(await readlink(path), "the swap actually ran").toBe(outside);
        expect(await readdir(outside), "no outside writes").toEqual(["secret"]);
        if (action === "list")
          expect(JSON.parse(result), "no outside names").toEqual(["inside"]);
        else expect(await readdir(`${path}-original`)).toContain("new");
      } finally {
        await rm(tmp, { recursive: true, force: true });
      }
    });
  }
});
