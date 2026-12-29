// SPDX-License-Identifier: GPL-3.0-or-later
import { unlinkSync } from "node:fs";
import { defineFacet } from "@earendil-works/pi-roam/v1";
import { SessionRemoved } from "@earendil-works/pi-roam/v1/server/sessions";
import { recorder, type Pin } from "./serve.ts";

// One lifetime per disposable root. Only the test operator can opt in.
export function lifetime() {
  let target: Readonly<Omit<Pin, "digest">> | undefined;
  let snapshot: Readonly<Pin> | undefined;
  let retired = false,
    writing = false;
  const disable = () => {
    retired = true;
    writing = false;
    snapshot = undefined;
    if (!target) return;
    const errors = [];
    for (const path of [target.path, target.path + ".new"]) {
      try {
        unlinkSync(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(errors, "Snapshot cleanup incomplete");
  };
  return {
    select(pin: Omit<Pin, "digest">) {
      if (target || retired) throw Error("Selection spent");
      target = Object.freeze({ ...pin });
      writing = true;
    },
    stopWriter() {
      writing = false;
    },
    disable,
    current: () => snapshot,
    facets: [
      {
        name: "test.recorder",
        facet: recorder(
          () => (writing ? target : undefined),
          (pin) => {
            if (!retired && writing) snapshot = pin;
          },
        ),
      },
      {
        name: "test.retention",
        facet: defineFacet((_host, self) => {
          self.contribute(SessionRemoved, async (session) => {
            if (session === target?.session) disable();
          });
        }),
      },
    ],
  };
}
