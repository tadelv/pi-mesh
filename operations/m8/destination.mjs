// SPDX-License-Identifier: GPL-3.0-or-later
// Only run via the release's clean-environment launcher. No production config defaults.
import process from "node:process";
import { Buffer } from "node:buffer";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { realpath, stat, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { serveCodecLease } from "../../packages/agent/dist/codec-lease.js";
import { createPiSpawner } from "../../packages/agent/dist/spawner.js";
import { isPlainUuid } from "../../packages/agent/dist/sessions.js";
import { prepare } from "../../experiments/roam/rpc-fixture/check.mjs";
const release = dirname(fileURLToPath(import.meta.url));
function check(ok) {
  if (!ok) throw Error("Invalid provisioning");
}
async function readGrant() {
  const parts = [];
  let total = 0;
  for await (const part of process.stdin) {
    total += part.length;
    check(total <= 32768);
    parts.push(part);
  }
  const grant = JSON.parse(Buffer.concat(parts).toString("utf8"));
  for (const field of ["nonce", "local", "control"])
    check(typeof grant[field] === "string" && isPlainUuid(grant[field]));
  check(
    typeof grant.credential === "string" &&
      /^[a-f0-9]{64}$/.test(grant.credential),
  );
  return grant;
}
async function main() {
  process.umask(0o077);
  const root = process.argv[2];
  check(process.argv.length === 3 && root === (await realpath(root)));
  const dir = await stat(root);
  check(
    dir.isDirectory() &&
      dir.uid === process.getuid() &&
      (dir.mode & 0o077) === 0,
  );
  const { nonce, local, control, credential, expires, listen, client, tls } =
    await readGrant();
  const home = await mkdtemp(join(root, "job-"));
  const cwd = join(home, "project"),
    sessionsRoot = join(home, "sessions"),
    piBinary = join(home, "pi");
  process.env.HOME = home;
  process.env.TMPDIR = join(home, "tmp");
  process.env.CODEC_EXTENSION = join(release, "extension.mjs");
  await Promise.all([
    mkdir(cwd),
    mkdir(sessionsRoot),
    mkdir(process.env.TMPDIR),
  ]);
  await prepare(release, cwd);
  await writeFile(
    piBinary,
    `#!/bin/sh
set -eu
export TRIAL_NONCE=${nonce}
exec node "$CODEC_PI" --no-extensions --no-skills --no-prompt-templates --no-context-files --tools run_codec -e "$CODEC_EXTENSION" --provider mesh-offline --model offline "$@"
`,
    { mode: 0o700, flag: "wx" },
  );
  const spawn = createPiSpawner({ workspaceRoot: cwd, sessionsRoot, piBinary });
  let closing = false,
    lease;
  const shutdown = () => {
    closing = true;
    void lease?.close();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  lease = await serveCodecLease({
    ledger: join(root, "spent"),
    local,
    control,
    nonce,
    expires,
    credential: Buffer.from(credential, "hex"),
    listen,
    client,
    tls: {
      ca: Buffer.from(tls.ca),
      cert: Buffer.from(tls.cert),
      key: Buffer.from(tls.key),
    },
    cwd,
    sessionsRoot,
    runsTmp: home,
    spawn,
  });
  if (closing) shutdown();
  else
    process.stdout.write(JSON.stringify({ state: "ready", cwd, nonce }) + "\n");
  const state = await lease.done;
  process.stdout.write(JSON.stringify({ state, nonce }) + "\n");
  if (state !== "closed") process.exitCode = 2;
}
main().catch(() => {
  process.stderr.write("Destination unavailable; do not retry this grant.\n");
  process.exitCode = 1;
});
