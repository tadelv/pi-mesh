// SPDX-License-Identifier: GPL-3.0-or-later
import { obj, oneOf, plugin, Server, str } from "@earendil-works/pi-roam/v1";
export const trial = plugin("mesh.codec");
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
