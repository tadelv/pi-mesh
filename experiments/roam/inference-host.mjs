// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal */
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import {
  BACKGROUND_CONTEXT as c,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { Local } from "./inference-fixture/contract.ts";
import { witness, mode } from "./inference-fixture/scenario.ts";
export const leaveOut = [
  "prompt",
  "mcp",
  "tools",
  "terminals",
  "model-tools",
  "subagents",
  "ssh",
  "radius",
  "backup",
  "agent-to-agent",
  "shell-env",
  "ports",
  "git",
  "vcs",
  "files",
  "public-address",
  "host-bridge",
];
export const inference = {
  plugin: resolve("inference-fixture"),
  leaveOut,
  async create(server, admin, workspace) {
    if (mode !== "delegate") throw Error("Not a delegated trial");
    return server.host.root(
      async (ctx) =>
        (
          await makeThing(
            await ctx.get(Things, {}),
            Local,
            {
              workspace,
              by: { kind: "person", person: admin.person },
              name: "Isolated model",
              input: {},
            },
            ctx,
          )
        ).thing,
      withAbortSignal(AbortSignal.timeout(5000), c),
    );
  },
  async witnessed() {
    return (
      (await readdir(witness)).sort().join(",") === "declare,report,settle"
    );
  },
};
