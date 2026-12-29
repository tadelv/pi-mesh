// SPDX-License-Identifier: GPL-3.0-or-later
import { editor, obj, plugin } from "@earendil-works/pi-roam/v1";
import {
  ModelProvider,
  type ProviderTypeId,
  type ModelId,
} from "@earendil-works/pi-roam/v1/providers";
export const trial = plugin("mesh.marker");
export const Local = trial.thing("local", {
  implements: ModelProvider,
  version: 1,
  make: { atLeast: editor, for: "people" },
  ticks: {},
  input: obj({}),
});
export const model = {
  id: "faux-1" as ModelId,
  name: "Conditional marker",
  provider: "faux" as ProviderTypeId,
  api: "faux",
  baseUrl: "",
  reasoning: false,
  input: ["text" as const],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 8192,
  maxTokens: 128,
};
