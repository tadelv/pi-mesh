// SPDX-License-Identifier: GPL-3.0-or-later
import {
  arr,
  bool,
  method,
  obj,
  opt,
  Server,
  SessionId,
  str,
  type Static,
} from "@earendil-works/pi-roam/v1";
import { meshPlugin } from "./plugin.ts";

// The only public import. A session id is a workspace, never an Intercom target.
const host = obj({
  peer: str(),
  available: bool(),
  sessions: arr(obj({ session: SessionId, title: str(), href: opt(str()) })),
});
export type NavigationHost = Static<typeof host>;
export const MeshNavigation = meshPlugin.remote("navigation", {
  version: 1,
  hostAddress: () => Server(),
  params: { session: SessionId },
  admission: obj({}),
  methods: { list: method(obj({}), arr(host)) },
});
