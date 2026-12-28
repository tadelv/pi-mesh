// SPDX-License-Identifier: GPL-3.0-or-later
import { meshPlugin } from "./contract.ts";
import type { Bridge } from "./bridge.ts";

export const Engine = meshPlugin.registry<Bridge, Bridge | undefined>(
  "engine",
  { version: 1 },
);
