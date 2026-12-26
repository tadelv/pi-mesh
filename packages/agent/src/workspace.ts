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

export interface WorkspaceOptions {
  workspaceRoot?: string;
  workspaces?: readonly { name: string; path: string }[];
}

/** ADR 0027. Preserve the configured spelling too: a retargeted operator
 * symlink must revoke the old root, not silently select either directory. */
function pinRoot(source: string, name?: string) {
  const root = resolveWorkspaceRoot(source);
  const pinned = identity(root);
  function checkRoot(): void {
    if (realpathSync.native(source) !== root || identity(root) !== pinned) {
      throw new Error("workspace root changed since startup");
    }
  }
  return { root, pinned, checkRoot, name: name ?? (basename(root) || root) };
}

function pinNamedRoots(entries: NonNullable<WorkspaceOptions["workspaces"]>) {
  if (!Array.isArray(entries) || !entries.length)
    throw new Error("workspaces must be a nonempty array");
  const roots: ReturnType<typeof pinRoot>[] = [];
  for (const entry of entries) {
    if (
      !entry ||
      Object.keys(entry).length !== 2 ||
      typeof entry.name !== "string" ||
      !entry.name.trim() ||
      entry.name.trim() !== entry.name ||
      /\p{Cc}/u.test(entry.name) ||
      !validUnicode(entry.name) ||
      typeof entry.path !== "string" ||
      !isAbsolute(entry.path) ||
      entry.path.split(sep).includes("..") ||
      !validUnicode(entry.path)
    ) {
      throw new Error("expected a workspace name and absolute path");
    }
    const next = pinRoot(entry.path, entry.name);
    if (Buffer.byteLength(next.root) > 4096)
      throw new Error("workspace path too long");
    if (
      roots.some(
        ({ root, pinned, name }) =>
          name === next.name ||
          pinned === next.pinned ||
          inside(root, next.root) ||
          inside(next.root, root),
      )
    ) {
      throw new Error("workspace names must be distinct and roots disjoint");
    }
    roots.push(next);
  }
  return roots;
}

export function pinWorkspace({ workspaceRoot, workspaces }: WorkspaceOptions) {
  if (workspaces !== undefined && workspaceRoot !== undefined)
    throw new Error("configure either workspaceRoot or workspaces");
  const configured = workspaceRoot ?? process.env.PI_MESH_WORKSPACE;
  const explicit = workspaces !== undefined || Boolean(configured?.trim());
  const roots =
    workspaces === undefined
      ? [pinRoot(explicit ? configured! : homedir())]
      : pinNamedRoots(workspaces);
  let active = 0;

  // Select before resolving links: a path under one root cannot be redirected
  // to a different grant, even when both roots are configured (ADR 0030).
  function select(path: string) {
    const match = roots.find(({ root }) => inside(root, path));
    if (!match) throw new Error("outside configured workspaces");
    return match;
  }

  return {
    explicit,
    cwd(requested?: string): string {
      if (workspaces !== undefined && (!requested || !isAbsolute(requested)))
        throw new Error("named workspaces require an absolute cwd");
      const path = requested ?? roots[0]!.root;
      // Do not join before rejecting traversal: join normalizes it away.
      if (path.split(sep).includes(".."))
        throw new Error("workspace traversal");
      const { root, checkRoot } =
        workspaces === undefined ? roots[0]! : select(path);
      checkRoot();
      const cwd = assertInsideWorkspace(
        root,
        isAbsolute(path) ? path : join(root, path),
      );
      checkRoot();
      if (!inside(root, cwd) || (workspaces !== undefined && cwd !== path))
        throw new Error("workspace escape or noncanonical cwd");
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
      let selected;
      try {
        if (path === undefined) {
          return {
            directories: roots.map(({ name, root, checkRoot }) => {
              checkRoot();
              return { name, path: root };
            }),
          };
        }
        selected = select(path);
        selected.checkRoot();
      } catch {
        throw denied;
      }
      const { root, pinned, checkRoot } = selected;
      if (join(root, relative(root, path)) !== path) throw denied;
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
