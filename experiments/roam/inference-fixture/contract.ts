// SPDX-License-Identifier: GPL-3.0-or-later
import { editor, obj, plugin } from "@earendil-works/pi-roam/v1";
import {
  ModelProvider,
  type ProviderTypeId,
  type ModelId,
} from "@earendil-works/pi-roam/v1/providers";
export const trial = plugin("mesh.inference-fixture");
export const Local = trial.thing("local", {
  implements: ModelProvider,
  version: 1,
  make: { atLeast: editor, for: "people" },
  ticks: {},
  input: obj({}),
});
export const model = {
  id: "gemma4:12b" as ModelId,
  name: "Disposable inference",
  provider: "mesh-local" as ProviderTypeId,
  api: "mesh-local",
  baseUrl: "http://127.0.0.1:49439",
  reasoning: false,
  input: ["text" as const],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 8192,
  maxTokens: 128,
};
