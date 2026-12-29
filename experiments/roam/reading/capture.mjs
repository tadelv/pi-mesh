// SPDX-License-Identifier: GPL-3.0-or-later
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import {
  INPUT_ENTRY,
  inputAuthor,
  saidParts,
} from "@earendil-works/pi-roam/v1/harness";

// No lookup or worker acquisition. Only the trusted test driver supplies
// entries from its existing authorized main conversation hold.
export function projectText(entry, person) {
  if (entry.model?.length !== 1) return;
  const [message] = entry.model;
  if (!Array.isArray(message.content)) return;
  let role, parts;
  if (entry.kind === INPUT_ENTRY && message.role === "user") {
    const author = inputAuthor(entry);
    if (author?.kind !== "person" || author.person !== person) return;
    role = "You";
    parts = saidParts(message.content, entry);
  } else if (
    entry.kind === "pi.assistant" &&
    message.role === "assistant" &&
    message.stopReason === "stop"
  ) {
    role = "Assistant";
    parts = message.content;
  } else return;
  const text = parts
    .filter((p) => p.type === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
  if (text.trim() && text.length <= 8192) return { role, text };
}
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
