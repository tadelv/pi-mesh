// SPDX-License-Identifier: GPL-3.0-or-later

// Node-side API for the isolated Roam facet; no listener or process control.
export { handshake, sendSkill, type A2AClientOptions } from "./client.js";
export {
  loadRoamTlsConfig,
  resolveRoamTlsPeer,
  type RoamDiscoveryRow,
  type RoamTlsConfig,
  type RoamTlsPeer,
} from "./roam-tls.js";
export {
  IntercomClient,
  createIntercomFrameReader,
  encodeIntercomFrame,
} from "./intercom.js";
export { isLoopbackRemoteAddress, type PresencePrincipal } from "./presence.js";
export type { PeerRecord } from "./registry.js";
export { ROAM_ENDPOINT_PREFIX, ROAM_NOTICE_PREFIX } from "./roam-admission.js";
export { loadSwarmKey } from "./swarm-key.js";
// Same pure evaluator as pi-overseer; no filesystem scan or control client.
export { evaluateRules, DEFAULT_RULES } from "@pi-mesh/runs/rules";
export {
  parseRunReport,
  observedRuns,
  observationRows,
  activityWarnings,
} from "./roam-observer.js";
