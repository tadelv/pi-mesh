// SPDX-License-Identifier: GPL-3.0-or-later
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { projectText } from "./project.ts";
export async function saveText(path, pins, page) {
  const rows = [];
  // AgentConversation returns chronological items even for the newest page.
  for (const entry of page.items) {
    const row = projectText(entry, pins.person);
    if (row) rows.push(row);
    else if (rows.at(-1)?.role !== "Omitted")
      rows.push({ role: "Omitted", text: "Entries omitted" });
  }
  const { session, main } = pins;
  const bytes = JSON.stringify({
    person: pins.person,
    project: pins.project,
    session,
    main,
    page: {
      session,
      main,
      saved: new Date().toISOString(),
      earlier: page.more,
      rows,
    },
  });
  if (Buffer.byteLength(bytes) > 131072) throw Error("Snapshot too large");
  await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  return createHash("sha256").update(bytes).digest("hex");
}
