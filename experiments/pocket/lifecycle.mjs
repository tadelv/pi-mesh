// SPDX-License-Identifier: GPL-3.0-or-later
// One Pocket server owns this directory. Serialize each node's observations
// with its writes: an older process.list must not resurrect a replaced job.
import { randomUUID } from "node:crypto";
import { lstat, open, readFile, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

const pending = new Map();

function privateToServer(stat) {
  return stat.uid === process.geteuid() && (stat.mode & 0o077) === 0;
}

async function openLedger(dir, scope, valid) {
  try {
    if (!isAbsolute(dir)) throw new Error();
    const directory = await lstat(resolve(dir));
    if (!directory.isDirectory() || !privateToServer(directory))
      throw new Error();
    const path = join(dir, `${scope}.json`);
    const file = await lstat(path).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    const records = new Map();
    if (file) {
      if (!file.isFile() || !privateToServer(file) || file.nlink !== 1)
        throw new Error();
      const data = JSON.parse(await readFile(path, "utf8"));
      if (
        data.version !== 1 ||
        data.scope !== scope ||
        !Array.isArray(data.records)
      )
        throw new Error();
      for (const row of data.records) {
        if (!valid(row) || records.has(row.session_id)) throw new Error();
        records.set(row.session_id, row);
      }
    }
    return { path, records };
  } catch {
    throw new Error(
      "POCKET_MESH_LIFECYCLE_DIR must be an existing private directory with a valid private ledger",
    );
  }
}

async function publish(path, scope, records) {
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temp, "wx", 0o600);
    try {
      await handle.writeFile(
        JSON.stringify({ version: 1, scope, records: [...records.values()] }),
      );
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
    const directory = await open(dirname(path), "r");
    try {
      await directory.sync();
    } finally {
      await directory.close();
    }
  } catch {
    await rm(temp, { force: true }).catch(() => undefined);
    throw new Error("unable to save private Pocket lifecycle metadata");
  }
}

export async function withLedger(scope, valid, action) {
  const dir = process.env.POCKET_MESH_LIFECYCLE_DIR;
  const previous = pending.get(scope);
  const next = Promise.withResolvers();
  pending.set(scope, next.promise);
  try {
    await previous;
    const { path, records } = await openLedger(dir, scope, valid);
    return await action(records, () => publish(path, scope, records));
  } finally {
    next.resolve();
    if (pending.get(scope) === next.promise) pending.delete(scope);
  }
}
