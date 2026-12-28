// SPDX-License-Identifier: GPL-3.0-or-later
import { randomUUID } from "node:crypto";
import { ErrorCode, PiMeshError } from "@pi-mesh/shared";
import type { SessionPresence, RoamExport } from "./presence.js";

interface Route {
  source: string;
  binding: RoamExport;
  peer: string;
  destination: string;
  until: number;
}

/** ADR 0044. An address proof, never a substitute for an execution grant. */
export class RoamReturns {
  private readonly routes = new Map<string, Route>();
  constructor(
    private readonly presence: SessionPresence,
    private readonly now = () => performance.now(),
  ) {}
  private prune() {
    const now = this.now();
    for (const [key, r] of this.routes)
      if (r.until <= now || this.presence.roamExport(r.source) !== r.binding)
        this.routes.delete(key);
  }
  issue(
    source: string,
    instance: string,
    epoch: string | undefined,
    peer: string,
    destination: string,
  ) {
    this.prune();
    const binding = this.presence.roamExport(source, instance);
    if (!binding || binding.endpointEpoch !== epoch) return unavailable();
    if (this.routes.size >= 128)
      throw new PiMeshError(-32004, "Roam return address capacity reached");
    const key = randomUUID();
    this.routes.set(key, {
      source,
      binding,
      peer,
      destination,
      until: this.now() + 600000,
    });
    return key;
  }
  resolve(key: string, peer: string, destination: string) {
    this.prune();
    const route = this.routes.get(key);
    if (!route || route.peer !== peer || route.destination !== destination)
      return unavailable();
    return route.source;
  }
  consume(
    key: string,
    peer: string,
    destination: string,
    source: string,
    binding: RoamExport,
  ) {
    if (
      this.resolve(key, peer, destination) !== source ||
      this.routes.get(key)?.binding !== binding
    )
      return unavailable();
    this.routes.delete(key);
  }
}
function unavailable(): never {
  throw new PiMeshError(
    ErrorCode.UnknownSession,
    "Roam return address unavailable",
  );
}
