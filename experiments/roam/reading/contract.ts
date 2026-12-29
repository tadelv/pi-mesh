// SPDX-License-Identifier: GPL-3.0-or-later
import {
  arr,
  bool,
  method,
  obj,
  oneOf,
  plugin,
  Server,
  str,
  type Static,
} from "@earendil-works/pi-roam/v1";
export const reader = plugin("mesh.reading");
const page = obj({
  session: str(),
  main: str(),
  saved: str(),
  earlier: bool(),
  rows: arr(obj({ role: oneOf("You", "Assistant", "Omitted"), text: str() })),
});
export type Page = Static<typeof page>;
export const History = reader.remote("text", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  methods: { read: method(obj({}), page) },
});
