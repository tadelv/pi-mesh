// SPDX-License-Identifier: GPL-3.0-or-later
import { defineFacet, untilAborted } from "@earendil-works/pi-roam/v1";
import { admitOwner } from "@earendil-works/pi-roam/v1/server";
import { mkdtemp, copyFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Result } from "./contract.ts";
// One fixed owner on a disposable test server. No worker hold or input method.
export async function makeView() {
  const dir = await mkdtemp(join(tmpdir(), "codec-view-"));
  const plugin = { name: "mesh.codec", version: "0.0.1" };
  await writeFile(
    join(dir, "plugin.json"),
    JSON.stringify({
      ...plugin,
      title: "Test results",
      description: "Isolated RPC check",
    }),
  );
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({
      ...plugin,
      type: "module",
      peerDependencies: { "@earendil-works/pi-roam": "1.12.0" },
    }),
  );
  for (const name of ["contract.ts", "web.tsx"])
    await copyFile(join(import.meta.dirname, name), join(dir, name));
  let latest;
  const listeners = new Set();
  const facet = defineFacet((host) => {
    host.serve(
      Result,
      (_, principal, _admitted, self) => {
        if (!latest || principal.kind !== "person")
          throw Error("No recorded check");
        const receipt = self.writable(latest);
        const update = (value) => receipt.set(value);
        self.onLive(async (ctx) => {
          listeners.add(update);
          try {
            update(latest);
            await untilAborted(ctx);
          } finally {
            listeners.delete(update);
          }
        });
        return { receipt: self.derive([receipt], ([value]) => value) };
      },
      { admit: admitOwner },
    );
  });
  return {
    dir,
    facet: { name: "test.codec-view", facet },
    publish(value) {
      latest = value;
      for (const listener of listeners) listener(value);
    },
  };
}
