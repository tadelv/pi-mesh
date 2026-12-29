// SPDX-License-Identifier: GPL-3.0-or-later
import type { EntryRecord } from "@earendil-works/pi-roam/v1/worker";
import type { Page } from "./contract.ts";
import {
  INPUT_ENTRY,
  inputAuthor,
  saidParts,
} from "@earendil-works/pi-roam/v1/harness";

// Shared projection: never retain the raw model envelope.
export function projectText(
  entry: EntryRecord,
  person: string,
): Page["rows"][number] | undefined {
  if (entry.model?.length !== 1) return;
  const [message] = entry.model;
  if (!message || typeof message.content === "string") return;
  let role: "You" | "Assistant", parts;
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
    .flatMap((p) => (p.type === "text" ? [p.text] : []))
    .join("\n");
  if (text.trim() && text.length <= 8192) return { role, text };
}
