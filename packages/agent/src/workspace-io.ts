// SPDX-License-Identifier: GPL-3.0-or-later

// Private POSIX helper. Only this process changes cwd. Node has no portable
// mkdirat; a relative mkdir in a pinned cwd gives the same parent guarantee.
import { isUtf8 } from "node:buffer";
import { lstatSync, mkdirSync, opendirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const { root, pinned, path, name } = JSON.parse(process.argv[2]!) as {
  root: string;
  pinned: string;
  path: string;
  name?: string;
};

function enter(component: string, expected: string, key: string): void {
  process.chdir(component);
  const here = statSync(".", { bigint: true });
  if (
    `${here.dev}:${here.ino}:${here.birthtimeNs}` !== key ||
    process.cwd() !== expected
  ) {
    process.exit(1);
  }
}

enter(root, root, pinned);
let parent = root;
for (const part of relative(root, path).split(sep)) {
  if (!part) continue;
  if (part === "..") process.exit(1);
  const child = lstatSync(part, { bigint: true });
  if (!child.isDirectory()) process.exit(1);
  parent = join(parent, part);
  enter(part, parent, `${child.dev}:${child.ino}:${child.birthtimeNs}`);
}

// Neither operation resolves the caller's absolute path again, even if a
// checked parent is now a symlink to a different directory.
const names: string[] = [];
if (name !== undefined) {
  try {
    mkdirSync(name, 0o700);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") process.exit(2);
    throw error;
  }
} else {
  // Preserve the raw POSIX bytes until validated. Decoding malformed names
  // as UTF-8 directly can alias another entry containing a real U+FFFD.
  const dir = opendirSync(".", { encoding: "latin1" });
  let scanned = 0;
  try {
    for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      if (++scanned > 4096) process.exit(3);
      if (!entry.isDirectory()) continue;
      const bytes = Buffer.from(entry.name, "latin1");
      if (!isUtf8(bytes)) continue;
      if (names.length >= 256) process.exit(3);
      names.push(bytes.toString());
    }
  } finally {
    dir.closeSync();
  }
  names.sort();
}
process.stdout.write(JSON.stringify(names));
