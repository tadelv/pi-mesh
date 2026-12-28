// SPDX-License-Identifier: GPL-3.0-or-later
import {
  bool,
  method,
  obj,
  oneOf,
  plugin,
  SessionId,
  str,
} from "@earendil-works/pi-roam/v1";
export const fixture = plugin("mesh.fence-fixture");
// Only the isolated test controller holds this local. No wire or page surface.
export const reference = {
  session: SessionId,
  attempt: str({ min: 1, max: 64 }),
  peer: str({ min: 1, max: 64 }),
};
export const Fence = fixture.local("control", {
  version: 1,
  params: {},
  members: {
    reserve: method(obj(reference), bool()),
    terminal: method(obj(reference), bool()),
    phase: method(obj({}), oneOf("empty", "reserved", "stopped")),
  },
});
