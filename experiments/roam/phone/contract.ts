// SPDX-License-Identifier: GPL-3.0-or-later
import { obj, oneOf, Server, str } from "@earendil-works/pi-roam/v1";
import { phonePlugin as trial } from "./plugin.ts";
export { trial };
export const Result = trial.remote("result", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  state: {
    receipt: obj({
      attempt: str(),
      session: str(),
      status: oneOf(
        "held",
        "queued",
        "accepted",
        "notification-only",
        "stopped",
        "aborted",
        "denied",
        "unknown",
      ),
    }),
  },
  methods: {},
});
