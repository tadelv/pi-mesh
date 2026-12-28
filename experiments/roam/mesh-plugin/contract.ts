// SPDX-License-Identifier: GPL-3.0-or-later
import {
  arr,
  bool,
  method,
  obj,
  opt,
  plugin,
  Server,
  SessionId,
  str,
} from "@earendil-works/pi-roam/v1";

export const meshPlugin = plugin("mesh.federation");
const endpoint = obj({ peer: str(), id: str(), name: str(), href: opt(str()) });

export const MeshPanel = meshPlugin.remote("panel", {
  version: 1,
  hostAddress: () => Server(),
  params: { session: SessionId },
  admission: obj({}),
  methods: {
    status: method(obj({}), bool()),
    participate: method(obj({ enabled: bool() }), bool()),
    list: method(obj({}), arr(endpoint)),
    send: method(
      obj({
        peer: str({ min: 1, max: 256 }),
        id: str({ min: 1, max: 256 }),
        text: str({ min: 1, max: 4096 }),
      }),
      str(),
    ),
  },
});
