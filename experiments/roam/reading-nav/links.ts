// SPDX-License-Identifier: GPL-3.0-or-later
import type { NavigationHost } from "../mesh-plugin/contract.ts";
import type { Route } from "./contract.ts";
export function links(
  { peer, session, origin }: Route,
  hosts: readonly NavigationHost[],
) {
  const url = new URL(origin);
  if (
    url.origin !== origin ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && url.hostname === "127.0.0.1")
    )
  )
    return;
  const matches = hosts.filter((h) => h.peer === peer);
  if (matches.length !== 1 || !matches[0]?.available) return;
  const rows = matches[0].sessions.filter((r) => r.session === session);
  const live = `${origin}/at/w/${encodeURIComponent(session)}`;
  if (rows.length !== 1 || rows[0]?.href !== live) return;
  return {
    title: rows[0].title,
    saved: `${origin}/?app=mesh.reading.saved&savedSession=${encodeURIComponent(session)}`,
    live: live + "?app=pi.coding.app",
  };
}
