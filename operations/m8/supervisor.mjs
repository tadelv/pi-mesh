// SPDX-License-Identifier: GPL-3.0-or-later
// Fixed remote staging entry point. One grant on stdin. EOF revokes the service.
import process from "node:process";
import { spawn } from "node:child_process";
import { setTimeout, clearTimeout } from "node:timers";
import { join } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const version =
  "1795c777adb7789e85caa036a64d8f715e990e3e08432689dd145260ce050b76";
const release = join(homedir(), ".local/share/pi-mesh-m8/releases", version);
if (
  createHash("sha256")
    .update(readFileSync(join(release, "SHA256SUMS")))
    .digest("hex") !== version
)
  throw Error("Release drift");
let child,
  hard,
  closed = false,
  buffer = "";
function stop() {
  if (closed) return;
  closed = true;
  clearTimeout(deadline);
  if (!child) {
    process.stdin.destroy();
    return;
  }
  child.kill("SIGTERM");
  hard = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill("SIGKILL");
  }, 12000);
}
const deadline = setTimeout(stop, 360000);
process.on("SIGTERM", stop);
process.on("SIGHUP", stop);
process.stdin.on("end", stop);
process.stdin.on("error", stop);
process.stdin.setEncoding("utf8");
process.stdin.on("data", (data) => {
  if (closed) return;
  if (child) return stop();
  buffer += data;
  if (buffer.length > 32768) return stop();
  if (!buffer.includes("\n")) return;
  if (buffer.indexOf("\n") !== buffer.length - 1) return stop();
  child = spawn(join(release, "launch"), [], {
    cwd: release,
    env: { HOME: homedir(), PATH: "/usr/bin:/bin" },
    stdio: ["pipe", "inherit", "inherit"],
  });
  child.on("error", stop);
  child.stdin.on("error", stop);
  child.once("close", (code) => {
    closed = true;
    clearTimeout(hard);
    clearTimeout(deadline);
    process.stdin.destroy();
    process.exitCode = code === 0 ? 0 : 1;
  });
  child.stdin.end(buffer);
  buffer = "";
});
