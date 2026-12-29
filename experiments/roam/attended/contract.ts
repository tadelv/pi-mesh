// SPDX-License-Identifier: GPL-3.0-or-later
import {
  editor,
  obj,
  plugin,
  method,
  str,
  bool,
  Server,
  Session,
  SessionId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  ModelProvider,
  type ProviderTypeId,
  type ModelId,
} from "@earendil-works/pi-roam/v1/providers";
export const trial = plugin("mesh.attended");
export const Local = trial.thing("notice", {
  implements: ModelProvider,
  version: 1,
  make: { atLeast: editor, for: "people" },
  ticks: {},
  input: obj({}),
});
export const model = {
  id: "notice-only" as ModelId,
  name: "M8 notice only (no inference)",
  provider: "mesh-notice" as ProviderTypeId,
  api: "mesh-notice",
  baseUrl: "",
  reasoning: false,
  input: ["text" as const],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32768,
  maxTokens: 256,
};
export const Notice = trial.remote("notice-input", {
  version: 1,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: {
    deliver: method(obj({ main: ConversationKey, id: str() }), str()),
  },
});
export const notice = "A delegated attempt needs input.";
export const answer =
  "Artemis reported a missing test value. Its owner approved sharing that status. No value was supplied and no further work was started.";
export const Check = trial.remote("notice-check", {
  version: 1,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  methods: {
    consume: method(
      obj({ main: ConversationKey, id: str(), provider: str() }),
      bool(),
    ),
  },
});
