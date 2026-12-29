// SPDX-License-Identifier: GPL-3.0-or-later
import { method, obj, opt, Server, str } from "@earendil-works/pi-roam/v1";
import { trial } from "./contract.ts";
export const History = trial.remote("saved-exchange", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  methods: {
    read: method(
      obj({}),
      obj({
        session: str(),
        attempt: str(),
        state: str(),
        decision: opt(str()),
      }),
    ),
  },
});
