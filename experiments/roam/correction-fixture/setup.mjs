// SPDX-License-Identifier: GPL-3.0-or-later
/* global URL */
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, copyFile, writeFile } from "node:fs/promises";
import { BACKGROUND_CONTEXT as c } from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { correctionView } from "./flow.mjs";
export async function fixtures() {
  const view = await mkdtemp(join(tmpdir(), "view-")),
    model = await mkdtemp(join(tmpdir(), "model-"));
  const src = (name) => new URL(`./${name}`, import.meta.url);
  for (const [dir, name] of [
    [model, "mesh.marker"],
    [view, "mesh.correction"],
  ])
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name,
        version: "0.0.1",
        type: "module",
        peerDependencies: { "@earendil-works/pi-roam": "1.12.0" },
      }),
    );
  await writeFile(
    join(model, "plugin.json"),
    JSON.stringify({
      name: "mesh.marker",
      version: "0.0.1",
      title: "Conditional marker",
      description: "Offline correction check",
    }),
  );
  await copyFile(
    src("../inference-fixture/server.ts"),
    join(model, "server.ts"),
  );
  await copyFile(src("marker/contract.ts"), join(model, "contract.ts"));
  const { Local } = await import(join(model, "contract.ts"));
  const create = (server, by, workspace) =>
    server.host.root(
      async (ctx) =>
        (
          await makeThing(
            await ctx.get(Things, {}),
            Local,
            {
              workspace,
              by: { kind: "person", person: by.person },
              name: "Conditional marker",
              input: {},
            },
            ctx,
          )
        ).thing,
      c,
    );
  await copyFile(src("marker/worker.ts"), join(model, "worker.ts"));
  for (const name of ["web.tsx", "contract.ts"])
    await copyFile(src(name), join(view, name));
  await writeFile(
    join(view, "plugin.json"),
    JSON.stringify({
      name: "mesh.correction",
      version: "0.0.1",
      title: "Correction trial",
      description: "Isolated result",
    }),
  );
  return { model: { plugin: model, create }, view: correctionView(view) };
}
