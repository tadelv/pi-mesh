// SPDX-License-Identifier: GPL-3.0-or-later

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { mkdtempSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  MAX_STEER_MESSAGE_BYTES,
  stopRun,
  writeSteerRequest,
} from "../src/index.js";

const NOW = 1_800_000_000_000;

function makeRunDir(tag: string, options: { control?: boolean } = {}): string {
  const runDir = path.join(
    mkdtempSync(path.join(tmpdir(), `runs-${tag}-`)),
    "run-1",
  );
  mkdirSync(runDir, { recursive: true });
  writeFileSync(
    path.join(runDir, "status.json"),
    JSON.stringify({ runId: "run-1", state: "running", startedAt: NOW - 1000 }),
  );
  if (options.control !== false) {
    mkdirSync(path.join(runDir, "control"), { recursive: true });
  }
  return runDir;
}

const packageDir = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

const BUILT_CONTROL_RUNNER = `
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
const fixture = process.env.FIXTURE;
const root = fs.mkdtempSync(path.join(process.env.TMPDIR ?? "/tmp", "runs-built-"));
const dist = ${JSON.stringify(packageDir)};
try {
  for (const file of ["control.js", "version.js"]) fs.copyFileSync(path.join(dist, "dist", file), path.join(root, file));
  const pkg = path.join(root, "node_modules/pi-subagents");
  fs.mkdirSync(path.join(pkg, "src/api"), { recursive: true });
  const version = fixture === "unsupported" ? "0.79.0" : fixture === "missing-version" ? undefined : "0.78.0";
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "pi-subagents", type: "module", ...(version === undefined ? {} : { version }), exports: { "./control-channel": "./src/api/control-channel.js" } }));
  const upstream = pathToFileURL(path.join(dist, "node_modules/pi-subagents/src/api/control-channel.js")).href;
  fs.writeFileSync(path.join(pkg, "src/api/control-channel.js"), "export * from " + JSON.stringify(upstream) + ";");
  const api = await import(pathToFileURL(path.join(root, "control.js")).href);
  const out = {};
  for (const verb of ["stop", "steer"]) {
    const run = path.join(root, verb);
    fs.mkdirSync(run); fs.mkdirSync(path.join(run, "control"));
    fs.writeFileSync(path.join(run, "status.json"), JSON.stringify({ runId: verb, state: "running", startedAt: 1 }));
    const r = verb === "stop" ? api.stopRun(run) : api.writeSteerRequest(run, { message: "x", ts: 1 });
    out[verb] = { ok: r.ok, code: r.ok ? null : r.code, published: fs.existsSync(path.join(run, "control", verb + "-requests")) };
  }
  console.log(JSON.stringify(out));
} finally { fs.rmSync(root, { recursive: true, force: true }); }`;

type BuiltFixture = "valid" | "unsupported" | "missing-version";
type BuiltResult = Record<
  "stop" | "steer",
  { ok: boolean; code: string | null; published: boolean }
>;

function runBuiltControl(fixture: BuiltFixture): BuiltResult {
  const child = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", BUILT_CONTROL_RUNNER],
    { encoding: "utf8", env: { ...process.env, FIXTURE: fixture } },
  );
  expect(child.status, `built fixture failed: ${child.stderr}`).toBe(0);
  return JSON.parse(child.stdout.trim()) as BuiltResult;
}

function steerFiles(runDir: string): string[] {
  const dir = path.join(runDir, "control", "steer-requests");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

function stopFiles(runDir: string): string[] {
  const dir = path.join(runDir, "control", "stop-requests");
  return existsSync(dir) ? readdirSync(dir).sort() : [];
}

describe("writeSteerRequest", () => {
  it("writes a file that parses and matches upstream's shape and bounds", () => {
    const runDir = makeRunDir("steer-ok");
    const result = writeSteerRequest(runDir, {
      message: "  keep going  ",
      id: "req-1",
      ts: NOW,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.path).toMatch(
      /control[/\\]steer-requests[/\\]\d{13}-cmVxLTE\.json$/,
    );
    const payload = JSON.parse(readFileSync(result.path, "utf8")) as Record<
      string,
      unknown
    >;
    expect(payload).toMatchObject({
      type: "steer",
      id: "req-1",
      ts: NOW,
      message: "keep going",
    });
    expect(typeof payload["ts"]).toBe("number");
    expect(
      Buffer.byteLength(payload["message"] as string, "utf8"),
    ).toBeLessThanOrEqual(MAX_STEER_MESSAGE_BYTES);
  });

  it("a pre-existing closed marker refuses with no file left behind", () => {
    const runDir = makeRunDir("steer-closed");
    mkdirSync(path.join(runDir, "control"), { recursive: true });
    writeFileSync(
      path.join(runDir, "control", "steer-inbox-closed.json"),
      JSON.stringify({ version: 1 }),
    );
    const result = writeSteerRequest(runDir, { message: "hello" });
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.code).toBe("steer-inbox-closed");
    expect(steerFiles(runDir)).toEqual([]);
  });

  it("a marker appearing after the write removes the request and refuses", () => {
    const runDir = makeRunDir("steer-race");
    const checks: number[] = [];
    const result = writeSteerRequest(
      runDir,
      { message: "hello", id: "race-1", ts: NOW },
      {
        // Closed on the second (post-write) check only: a pre-write-only
        // implementation would report success here.
        isInboxClosed: () => {
          checks.push(checks.length);
          return checks.length > 1;
        },
      },
    );
    expect(checks).toHaveLength(2);
    expect(result.ok).toBe(false);
    if (result.ok) {
      return;
    }
    expect(result.code).toBe("steer-inbox-closed");
    const dir = path.join(runDir, "control", "steer-requests");
    const expectedName = `${String(NOW).padStart(13, "0")}-${Buffer.from("race-1").toString("base64url")}.json`;
    expect(existsSync(path.join(dir, expectedName))).toBe(false);
    // No request and no leftover temp file.
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses malformed requests without writing", () => {
    const runDir = makeRunDir("steer-bad");
    expect(writeSteerRequest(runDir, { message: "   " }).ok).toBe(false);
    expect(
      writeSteerRequest(runDir, {
        message: "x".repeat(MAX_STEER_MESSAGE_BYTES + 1),
      }).ok,
    ).toBe(false);
    expect(
      writeSteerRequest(runDir, { message: "hi", id: "has space" }).ok,
    ).toBe(false);
    expect(writeSteerRequest(runDir, { message: "hi", ts: 0 }).ok).toBe(false);
    expect(steerFiles(runDir)).toEqual([]);
    // Exactly at the bound still passes.
    const atBound = writeSteerRequest(runDir, {
      message: "x".repeat(MAX_STEER_MESSAGE_BYTES),
    });
    expect(atBound.ok).toBe(true);
  });
});

describe("stopRun", () => {
  it("writes exactly one stop request for a live run", () => {
    const runDir = makeRunDir("stop-ok");
    const result = stopRun(runDir);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(stopFiles(runDir)).toHaveLength(1);
    const payload = JSON.parse(
      readFileSync(result.requestPath, "utf8"),
    ) as Record<string, unknown>;
    expect(payload["type"]).toBe("stop");
  });

  it("converts the closed-inbox throw into a typed refusal with no file", () => {
    const runDir = makeRunDir("stop-closed");
    mkdirSync(path.join(runDir, "control"), { recursive: true });
    writeFileSync(
      path.join(runDir, "control", "stop-inbox-closed.json"),
      JSON.stringify({ version: 1 }),
    );
    let result: ReturnType<typeof stopRun> | undefined;
    expect(() => {
      result = stopRun(runDir);
    }).not.toThrow();
    expect(result?.ok).toBe(false);
    if (result === undefined || result.ok) {
      throw new Error("expected a refusal from a closed stop inbox");
    }
    expect(result.code).toBe("stop-inbox-closed");
    expect(stopFiles(runDir)).toEqual([]);
  });
});

function refusalCode(
  result: { ok: true } | { ok: false; code: string },
): string {
  return result.ok ? "ok" : result.code;
}

describe("control facility guard", () => {
  it("requires a real control directory, allows lazy request subdirs, and keeps blocked leaves as I/O failures", () => {
    const symlinked = makeRunDir("symlink-control", { control: false });
    const target = path.join(path.dirname(symlinked), "elsewhere");
    mkdirSync(target, { recursive: true });
    symlinkSync(target, path.join(symlinked, "control"), "dir");
    expect(refusalCode(stopRun(symlinked))).toBe("unrecognised-layout");
    expect(
      refusalCode(writeSteerRequest(symlinked, { message: "hello" })),
    ).toBe("unrecognised-layout");
    expect(readdirSync(target)).toEqual([]);
    const lazy = makeRunDir("lazy-inbox");
    expect(readdirSync(path.join(lazy, "control"))).toEqual([]);
    expect(
      writeSteerRequest(lazy, { message: "hello", id: "lazy-1", ts: NOW }).ok,
    ).toBe(true);
    expect(stopRun(lazy).ok).toBe(true);
    expect(steerFiles(lazy)).toHaveLength(1);
    expect(stopFiles(lazy)).toHaveLength(1);
    const blocked = makeRunDir("blocked-leaf");
    writeFileSync(path.join(blocked, "control", "steer-requests"), "blocked");
    writeFileSync(path.join(blocked, "control", "stop-requests"), "blocked");
    expect(refusalCode(writeSteerRequest(blocked, { message: "hello" }))).toBe(
      "steer-failed",
    );
    expect(refusalCode(stopRun(blocked))).toBe("stop-failed");
    expect(
      readFileSync(path.join(blocked, "control", "steer-requests"), "utf8"),
      "blocked steer leaf stays untouched",
    ).toBe("blocked");
    expect(
      readFileSync(path.join(blocked, "control", "stop-requests"), "utf8"),
      "blocked stop leaf stays untouched",
    ).toBe("blocked");
  });
});

describe("version gate", () => {
  it("an injected unsupported version refuses instead of writing", () => {
    const runDir = makeRunDir("version-stop", { control: false });
    const stopped = stopRun(runDir, { installedVersion: "0.77.0" });
    expect(stopped.ok).toBe(false);
    expect(stopped.ok ? "" : stopped.code).toBe("unsupported-version");
    const steered = writeSteerRequest(
      runDir,
      { message: "hello" },
      { installedVersion: "9.9.9" },
    );
    expect(steered.ok).toBe(false);
    expect(steered.ok ? "" : steered.code).toBe("unsupported-version");
    expect(existsSync(path.join(runDir, "control"))).toBe(false);
  });

  it("production discovery refuses unsupported or missing installed metadata for both writers", () => {
    expect(runBuiltControl("valid")).toEqual({
      stop: { ok: true, code: null, published: true },
      steer: { ok: true, code: null, published: true },
    });
    for (const fixture of ["unsupported", "missing-version"] as const) {
      expect(runBuiltControl(fixture), fixture).toEqual({
        stop: { ok: false, code: "unsupported-version", published: false },
        steer: { ok: false, code: "unsupported-version", published: false },
      });
    }
  });

  it("an unrecognised layout refuses instead of writing", () => {
    const runDir = mkdtempSync(path.join(tmpdir(), "runs-layout-"));
    const stopped = stopRun(runDir);
    expect(stopped.ok).toBe(false);
    expect(stopped.ok ? "" : stopped.code).toBe("unrecognised-layout");
    expect(existsSync(path.join(runDir, "control"))).toBe(false);
  });
});
