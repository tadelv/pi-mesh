// SPDX-License-Identifier: GPL-3.0-or-later

import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  loadControlCredentials,
  saveControlCredential,
} from "../src/control-credentials.js";

const entry = {
  controlId: "control",
  credential: Buffer.alloc(32, 1).toString("base64"),
  pairedAt: "2026-01-01T00:00:00.000Z",
};
/**
 * A UUID with hex letters in every position that has a case, so its uppercase
 * and lowercase spellings actually differ. A digits-only UUID spells the same
 * either way and cannot tell a case-sensitive comparison from a canonical one.
 */
const mixedCaseControlId = "ABCDEF01-2345-4678-9ABC-DEF012345678";
const lowerCaseControlId = mixedCaseControlId.toLowerCase();

describe("control credential storage", () => {
  it("loads missing as empty, round trips, upserts, and writes 0600", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-controls-"));
    const path = join(dir, "nested", "credentials.json");
    expect(await loadControlCredentials({ path })).toEqual([]);
    await saveControlCredential(entry, { path });
    await saveControlCredential(
      { ...entry, credential: Buffer.alloc(32, 2).toString("base64") },
      { path },
    );
    const records = await loadControlCredentials({ path });
    expect(records).toHaveLength(1);
    expect(records[0]?.credential).toBe(Buffer.alloc(32, 2).toString("base64"));
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("stores a mixed-case control id in one canonical spelling and rotates it", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-controls-"));
    const path = join(dir, "credentials.json");
    const rotated = Buffer.alloc(32, 2).toString("base64");
    const other = {
      controlId: "99999999-9999-4999-8999-999999999999",
      credential: Buffer.alloc(32, 3).toString("base64"),
      pairedAt: "2026-01-01T00:00:00.000Z",
    };
    await saveControlCredential(
      { ...entry, controlId: mixedCaseControlId },
      { path },
    );
    // The stored file carries the canonical spelling, so one principal has one
    // representation on disk and in memory.
    const stored = JSON.parse(await readFile(path, "utf8")) as {
      credentials: { controlId: string }[];
    };
    expect(stored.credentials.map((item) => item.controlId)).toEqual([
      lowerCaseControlId,
    ]);
    expect(await loadControlCredentials({ path })).toEqual([
      {
        controlId: lowerCaseControlId,
        credential: entry.credential,
        pairedAt: entry.pairedAt,
      },
    ]);

    // Rotation: the same principal re-saved in the other spelling replaces its
    // credential rather than adding a second entry for a "different" control.
    await saveControlCredential(other, { path });
    await saveControlCredential(
      { ...entry, controlId: lowerCaseControlId, credential: rotated },
      { path },
    );
    const records = await loadControlCredentials({ path });
    // Positive control: the unrelated control is still there, and the id has
    // exactly one entry carrying the rotated credential.
    expect(records).toContainEqual(other);
    expect(
      records.filter((item) => item.controlId === lowerCaseControlId),
    ).toEqual([
      {
        controlId: lowerCaseControlId,
        credential: rotated,
        pairedAt: entry.pairedAt,
      },
    ]);
  });

  it("loads a hand-written mixed-case control id canonically", async () => {
    // A file written before canonicalisation, or by hand, names the same
    // principal: the load is what every lookup reads.
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-controls-"));
    const path = join(dir, "credentials.json");
    await writeFile(
      path,
      `${JSON.stringify({
        credentials: [{ ...entry, controlId: mixedCaseControlId }],
      })}\n`,
      { mode: 0o600 },
    );
    expect(await loadControlCredentials({ path })).toEqual([
      {
        controlId: lowerCaseControlId,
        credential: entry.credential,
        pairedAt: entry.pairedAt,
      },
    ]);
  });

  it("throws on malformed JSON rather than resetting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-mesh-controls-"));
    const path = join(dir, "credentials.json");
    await writeFile(path, "{");
    await expect(loadControlCredentials({ path })).rejects.toThrow(
      "Malformed control credentials",
    );
  });
});
