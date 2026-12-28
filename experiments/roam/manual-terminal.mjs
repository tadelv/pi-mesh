// SPDX-License-Identifier: GPL-3.0-or-later
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/** Real standalone Pi in a private PTY; no model, user extensions or live config. */
export async function manualTerminal(
  machine,
  key,
  destination,
  processPaths,
  onClose,
) {
  const { dir, identity, peer } = machine;
  const home = join(dir, "home");
  const mesh = join(home, ".pi-mesh");
  await mkdir(mesh, { recursive: true });
  await writeFile(join(mesh, "credentials.json"), JSON.stringify(identity), {
    mode: 0o600,
  });
  await writeFile(join(mesh, "swarm.key"), key.toString("base64"), {
    mode: 0o600,
  });
  await writeFile(
    join(dir, "intercom/config.json"),
    JSON.stringify({ inboundTrigger: "never" }),
  );
  const extension = join(dir, "m6-terminal.ts");
  const source = `
    import { loadExistingPresenceCredentials, SessionPresenceClient } from ${JSON.stringify(processPaths.M6_PRESENCE_MODULE)};
    import { handshake, sendSkill } from ${JSON.stringify(processPaths.M6_AGENT_MODULE)};
    export default function (pi) {
      const presence = new SessionPresenceClient();
      pi.on("session_start", async (_, ctx) => presence.start(ctx.sessionManager.getSessionId()));
      pi.on("session_shutdown", async () => presence.shutdown());
      pi.registerCommand("m6-withdraw", { handler: async () => presence.optOut() });
      pi.registerCommand("m6-local", { handler: async (text) => {
        pi.sendMessage({ customType: "m6-local", content: text, display: true }, { triggerTurn: false });
      } });
      pi.registerCommand("m6-send", { handler: async (text, ctx) => {
        if (presence.status().state !== "active") {
          ctx.ui.notify("M6 outbound disabled by opt-out", "info");
          return;
        }
        const peer = ${JSON.stringify(destination.peer)};
        const options = { ...await loadExistingPresenceCredentials(), timeoutMs: 5500 };
        await handshake(peer, options);
        await sendSkill(peer, "intercom.send", { target_id: ${JSON.stringify(destination.id)}, message: text }, options);
      } });
    };
  `;
  await writeFile(extension, source, { mode: 0o600 });
  const id = randomUUID();
  const env = {
    HOME: home,
    PATH: process.env.PATH,
    TMPDIR: dir,
    TERM: "xterm-256color",
    NODE_DISABLE_COMPILE_CACHE: "1",
    PI_CODING_AGENT_DIR: dir,
    PI_MESH_PORT: String(peer.port),
    PI_OFFLINE: "1",
  };
  const tmux = (...args) =>
    execFileSync(
      "tmux",
      ["-f", "/dev/null", "-S", join(dir, "t.sock"), ...args],
      { env, encoding: "utf8", timeout: 5000 },
    );
  onClose(async () => {
    try {
      tmux("kill-server");
    } catch {
      /* already stopped */
    }
  });
  tmux(
    "new-session",
    "-d",
    "-c",
    dir,
    "-x",
    "120",
    "-y",
    "32",
    process.execPath,
    processPaths.M6_PI_CLI,
    "--offline",
    "--no-approve",
    "--no-extensions",
    "--no-mcp",
    "--no-skills",
    "--no-context-files",
    "--no-tools",
    "--session-id",
    id,
    "--name",
    "Manual terminal M6",
    "-e",
    processPaths.M6_INTERCOM_EXTENSION,
    "-e",
    extension,
  );
  return {
    id,
    screen: () => tmux("capture-pane", "-p", "-S", "-"),
    enter: (line) => {
      tmux("send-keys", "-l", line);
      tmux("send-keys", "Enter");
    },
  };
}
