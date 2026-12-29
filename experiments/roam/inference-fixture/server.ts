// SPDX-License-Identifier: GPL-3.0-or-later
import { constant, defineFacet, forbidden } from "@earendil-works/pi-roam/v1";
import {
  DEFAULT_PROMPT_CACHE,
  type ModelsRefreshedAt,
} from "@earendil-works/pi-roam/v1/providers";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
  ModelDefinitions,
  ModelRows,
  modelInfo,
  modelRows,
} from "@earendil-works/pi-roam/v1/server/providers";
import { model, Local, trial } from "./contract.ts";
const Catalog = trial.local("catalog", {
  version: 1,
  params: {},
  members: { rows: ModelRows },
});
const refuse = async () => {
  throw forbidden("Fixed offline trial");
};
export default defineFacet((host, self) => {
  host.serve(Catalog, (_, object) => ({
    rows: modelRows(object, constant([modelInfo(model)])),
  }));
  thingServer(host, Local, {
    implement: ({ self: object }) => ({
      info: constant({
        providerType: model.provider,
        providerName: model.name,
        method: "api_key" as const,
        status: "signedIn" as const,
        catalog: { kind: "listed" as const },
      }),
      models: object.list("models", object.get(Catalog, {}).rows).value,
      authorize: async () => ({ auth: {} }),
      signInAgain: refuse,
      refreshModels: refuse,
      modelsRefreshedAt: constant<ModelsRefreshedAt>({ kind: "none" }),
      promptCache: constant(DEFAULT_PROMPT_CACHE),
      setPromptCache: refuse,
    }),
  });
  self.contribute(ModelDefinitions, [
    {
      kind: Local.name,
      definition: async (_, id) => (id === model.id ? model : undefined),
      typed: async () => [],
    },
  ]);
});
