// SPDX-License-Identifier: GPL-3.0-or-later
import {
  method,
  obj,
  str,
  SessionId,
  Server,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { meshPlugin } from "./plugin.ts";
export const Check = meshPlugin.remote("check", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  methods: {
    run: method(
      obj({ main: ConversationKey, call: str({ min: 1, max: 256 }) }),
      str({ max: 256 }),
    ),
  },
});
