// SPDX-License-Identifier: GPL-3.0-or-later

import { execFile } from "node:child_process";
import { realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { ErrorCode, PiMeshError } from "@pi-mesh/shared";

export function resolveWorkspaceRoot(
  explicit?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = explicit ?? env.PI_MESH_WORKSPACE ?? homedir();
  if (configured.trim() === "") {
    return resolveWorkspaceRoot(homedir(), env);
  }
  if (!isAbsolute(configured)) {
    throw new Error(
      `PI_MESH_WORKSPACE must be an absolute directory: ${configured}`,
    );
  }
  try {
    const root = realpathSync.native(configured);
    if (!statSync(root).isDirectory()) throw new Error("not a directory");
    return root;
  } catch (error) {
    throw new Error(
      `PI_MESH_WORKSPACE is not a usable directory: ${configured}`,
      { cause: error },
    );
  }
}

function inside(root: string, candidate: string): boolean {
  const rest = relative(root, candidate);
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

export function assertInsideWorkspace(root: string, candidate: string): string {
  const realRoot = realpathSync.native(root);
  const realCandidate = realpathSync.native(candidate);
  if (
    candidate.split(sep).includes("..") ||
    !inside(realRoot, realCandidate) ||
    !statSync(realCandidate).isDirectory()
  ) {
    throw new Error(
      `cwd is outside the configured workspace: ${candidate} (workspace ${realRoot})`,
    );
  }
  return realCandidate;
}

function identity(path: string): string {
  const stat = statSync(path, { bigint: true });
  return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

const run = promisify(execFile);
// Vitest runs the TypeScript source; installed agents run tsc's sibling JS.
const helper = fileURLToPath(
  new URL(
    import.meta.url.endsWith(".ts") ? "./workspace-io.ts" : "./workspace-io.js",
    import.meta.url,
  ),
);

/** ADR 0027. Preserve the configured spelling too: a retargeted operator
 * symlink must revoke the old root, not silently select either directory. */
export function pinWorkspace(configured = process.env.PI_MESH_WORKSPACE) {
  const explicit = Boolean(configured?.trim());
  const source = explicit ? configured! : homedir();
  const root = resolveWorkspaceRoot(source);
  const pinned = identity(root);
  let active = 0;

  function checkRoot(): void {
    if (realpathSync.native(source) !== root || identity(root) !== pinned) {
      throw new Error("workspace root changed since startup");
    }
  }

  return {
    explicit,
    cwd(requested = root): string {
      checkRoot();
      // Do not join before rejecting traversal: join normalizes it away.
      if (requested.split(sep).includes(".."))
        throw new Error("workspace traversal");
      const cwd = assertInsideWorkspace(
        root,
        isAbsolute(requested) ? requested : join(root, requested),
      );
      checkRoot();
      if (!inside(root, cwd)) throw new Error("workspace escape");
      return cwd;
    },
    async directories(path?: string, name?: string) {
      if (!explicit)
        throw new PiMeshError(-32004, "requires an explicit workspace");
      if (
        path !== undefined &&
        (!isAbsolute(path) ||
          path.includes("\0") ||
          Buffer.byteLength(path) > 4096 ||
          !validUnicode(path))
      ) {
        throw new PiMeshError(
          -32602,
          "workspace requires an absolute directory path",
        );
      }
      if (
        name !== undefined &&
        (!name.trim() ||
          name === "." ||
          name === ".." ||
          /[/\\\p{Cc}]/u.test(name) ||
          !validUnicode(name) ||
          Buffer.byteLength(name) > 255)
      ) {
        throw new PiMeshError(
          -32602,
          "workspace.create requires one valid directory name",
        );
      }
      const denied = new PiMeshError(
        ErrorCode.SpawnDenied,
        "workspace directory is outside the permitted tree or unavailable",
      );
      try {
        checkRoot();
      } catch {
        throw denied;
      }
      if (path === undefined)
        return { directories: [{ name: basename(root) || root, path: root }] };
      if (!inside(root, path) || join(root, relative(root, path)) !== path)
        throw denied;
      if (active >= 4)
        throw new PiMeshError(-32603, "workspace concurrency limit exceeded");
      active++;
      try {
        const { stdout } = await run(
          process.execPath,
          [helper, JSON.stringify({ root, pinned, path, name })],
          {
            env: {},
            timeout: 5000,
            maxBuffer: 512 * 1024,
          },
        );
        checkRoot();
        const names = JSON.parse(stdout) as string[];
        if (name !== undefined)
          return { directory: { name, path: join(path, name) } };
        return {
          directories: names.map((entry) => ({
            name: entry,
            path: join(path, entry),
          })),
        };
      } catch (error) {
        const code = (error as { code?: number }).code;
        if (code === 2)
          throw new PiMeshError(-32602, "workspace.create name already exists");
        if (code === 3)
          throw new PiMeshError(-32603, "workspace listing limit exceeded");
        throw denied;
      } finally {
        active--;
      }
    },
  };
}

function validUnicode(value: string): boolean {
  return Buffer.from(value).toString() === value;
}
