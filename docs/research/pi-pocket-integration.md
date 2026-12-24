# Pocket integration: four source investigations

Static review, not runtime verification. Mesh baseline [458a7c6](https://github.com/tadelv/pi-mesh/tree/458a7c6128d4b8dbe045f714962d6dd1f6d37d72). External links pin reviewed revisions. [Product direction](../VISION.md) · [Roadmap](../../tasks/pi-pocket-roadmap.md).

## External ownership proof — deferred to M3

Can Pocket present a conversation whose only running Pi and authoritative transcript live on a mesh node? Test with an already-running job, not one created by Pocket. A second model run, imported transcript or remote shell is not equivalent. The selected path is a generic upstream external-session backend for native conversations. Validate mesh independently with terminal Pi or Paseo in M1–M2. No upstream agreement assumed.

## 1. Mesh — reuse before extraction

The existing [agent client](../../packages/agent/src/client.ts#L155) supports direct address resolution, handshake and signed calls. Its generic call is not a streaming client. The [control-plane client](../../packages/control-plane/src/client.ts#L205) already handles streaming; [streams.ts](../../packages/control-plane/src/streams.ts) handles fan-out. Reuse tested pieces without requiring the dashboard service. Keep credentials server-side and distinguish a paired client from a swarm member. Configure reachable endpoints explicitly across routed networks; do not require multicast over WireGuard.

[Protocol](../PROTOCOL.md) already covers spawn, handoff, steer, stream and Intercom. Live broker presence is not a managed job. [Spawn policy](../../packages/agent/src/spawn-policy.ts#L10) warns that shared-key peer labels are not independent authorization. A session on A delegating to B acts under agent authority, not the human's Pocket grants. Decide how to enforce that distinction before enabling writes. [Overseer settings](../../packages/pi-overseer/index.ts#L55) are not a general registration toggle. Verify opt-out against every live inventory source, including Intercom, separately from historical transcript visibility.

## 2. Pocket — remote workspace is not remote Pi

[Workspace providers](https://github.com/TannerMidd/pi-pocket/blob/789f3bad7c8332ce914c44be4114736bf9268814/docs/extensions/workspaces.md) supply execution environments. [Linked sessions](https://github.com/TannerMidd/pi-pocket/blob/789f3bad7c8332ce914c44be4114736bf9268814/src/server/host.ts#L140-L182) start Pocket workers and send them messages. These are useful for Pocket-native work, not evidence that an external job can own a Pocket conversation. [Terminal import](https://github.com/TannerMidd/pi-pocket/blob/789f3bad7c8332ce914c44be4114736bf9268814/src/server/pi-sessions.ts#L1-L15) copies a branch. None proves live attachment.

In M3, consider [authenticated extension routes](https://github.com/TannerMidd/pi-pocket/blob/789f3bad7c8332ce914c44be4114736bf9268814/docs/extensions/routes.md#L63-L76) for a read-only experiment. Enforce the viewer's access even for shared conversations. [Pending approvals](https://github.com/TannerMidd/pi-pocket/blob/789f3bad7c8332ce914c44be4114736bf9268814/src/server/pending-approvals.ts#L1-L12) are observations, not an API to answer a mesh question. Ask upstream about externally owned conversations before committing to a second chat UI.

## 3. Pi runtime — the immediate blocker is interactive input

[RPC launch](../../packages/agent/src/rpc.ts#L290-L315) uses the destination Pi binary, not Pi Durable. [ADR 0020](../adr/0020-use-pi-durable-for-agent-spawning.md) is not evidence of a deployed switch. `--no-approve` limits trust-gated project resources. Test actual global extension loading under the service account, not the interactive shell. [Resume](../adr/0019-resume-session-writer-safety.md) is not attachment; never open a second writer.

[The RPC handler](../../packages/agent/src/rpc.ts#L548-L602) immediately cancels interactive dialogs. An inbox alone cannot fix this. Propose explicit interactive mode with bounded waiting, retaining cancellation by default. While the daemon and job remain alive, the owner can retain pending requests across a Pocket restart and re-offer them to an authorized client. This need not require a new daemon database. Define expiry, cancellation, disconnect, concurrent answers and identity in an ADR first. A normal chat answer must not grant execution permission.

## 4. Paseo — copy user-visible guarantees, not its topology

[Pi steering](https://github.com/getpaseo/paseo/blob/a104cda3a9c2cc3885dcc842a060137929333e52/packages/server/src/server/agent/providers/pi/agent.ts#L1475-L1526) checks the active turn. Distinguish accepted steering from confirmed execution. [Connected hosts](https://github.com/getpaseo/paseo/blob/a104cda3a9c2cc3885dcc842a060137929333e52/docs/connected-hosts.md#L69-L100) restore subscriptions, avoid local fallback and report uncertain writes as unknown. Reconcile before retrying a lost spawn or answer. [Agent delivery](https://github.com/getpaseo/paseo/blob/a104cda3a9c2cc3885dcc842a060137929333e52/packages/server/src/server/agent/agent-messages/delivery.ts#L185-L224) is not proof of a global human inbox. Treat the unified decision inbox as our product requirement, not verified Paseo parity.
