// SPDX-License-Identifier: GPL-3.0-or-later
import {
  arr,
  int,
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
  version: 2,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  methods: { read: method(obj({ session: str() }), page) },
});

// Only the session's current worker can contribute a local snapshot.
export const Feed = reader.remote("feed", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  methods: {
    select: method(obj({ main: str() }), str()),
    publish: method(
      obj({
        main: str(),
        answer: int({ min: 1 }),
        earlier: bool(),
        rows: arr(
          obj({
            role: oneOf("You", "Assistant", "Omitted"),
            text: str({ max: 8192 }),
          }),
          { max: 50 },
        ),
      }),
      bool(),
    ),
  },
});
