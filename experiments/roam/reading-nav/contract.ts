// SPDX-License-Identifier: GPL-3.0-or-later
import {
  obj,
  plugin,
  Server,
  SessionId,
  str,
  type Static,
} from "@earendil-works/pi-roam/v1";
export const directory = plugin("mesh.library");
const route = obj({
  source: SessionId,
  peer: str(),
  session: SessionId,
  origin: str(),
});
export type Route = Static<typeof route>;
export const Binding = directory.remote("binding", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  state: { route },
  methods: {},
});
