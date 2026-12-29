// SPDX-License-Identifier: GPL-3.0-or-later
import { obj, oneOf, plugin, Server, str } from "@earendil-works/pi-roam/v1";
export const trial = plugin("mesh.correction");
export const Result = trial.remote("receipt", {
  version: 1,
  params: {},
  hostAddress: () => Server(),
  admission: obj({}),
  state: {
    receipt: obj({
      attempt: str(),
      status: oneOf("waiting", "steered", "denied", "unknown"),
    }),
  },
  methods: {},
});
