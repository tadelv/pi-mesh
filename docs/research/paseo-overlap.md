# Paseo overlap and migration assessment

Research date: 2026-11-14. Scope: assess replacing pi-mesh with Paseo, not perform a migration.

## Recommendation

Pause new pi-mesh feature development and trial Paseo on two existing machines. Its overlap is substantial enough that continuing to build a separate general-purpose remote-agent dashboard is difficult to justify without a demonstrated unmet requirement.

This is a docs/source-based recommendation, not a hardware-verified replacement claim. Keep pi-mesh intact during the trial. Prefer contributing small fixes or independently maintained plugins over rebuilding Paseo's existing surfaces.

## Evidence boundary

- Read the live official docs and inspected the upstream repository, including released tag **v0.15.4**, commit `1c00b365c9e0b74c1580eba33d905d693125ae21` (released 2026-11-10). Main at inspection was `c1d7d56b71960bca17ce86f8d358445b6135b809`.
- Cross-host registration, routed agent tools, and Pi extension adapters below exist at that release tag. Pi-related fixes also exist on main after that release; do not assume the latest website documents only stable behavior.
- Compared against this checkout's README, architecture, protocol, and security docs. The protocol includes newer run oversight and intercom capabilities beyond the README's milestone summary.
- Searched captured Atuin threads for Paseo; found no earlier assessment beyond this conversation. No historical thread findings were used.
- Did not install Paseo, launch providers, execute upstream tests, inspect deployed services, or change any existing service configuration.

## Where the overlap is real

| Need | Paseo evidence | Assessment |
| --- | --- | --- |
| Start, monitor, prompt, stop, resume coding agents remotely | CLI exposes run/list/attach/send/logs/stop; Pi adapter implements streaming, persistence, listing, model and thinking selection | Direct overlap with pi-mesh's main control surface |
| Run Pi without switching coding agents | Bundled Pi provider starts the installed `pi` CLI with `--mode rpc`; saved session resume supplies `--session` | Pi is natively supported, not merely an ACP wishlist entry |
| Delegate across machines and communicate with workers | Released connected-host registry; `list_hosts`; destination `serverId` on creation, listing, prompting and status/activity tools; remote-child completion observation | Overlaps mesh handoff and cross-host coordination, not just remote human access |
| Work without Paseo's hosted services | Bundled self-hosted web UI; direct connections; SSH transport to existing remote daemons; optional relay disabled on new installs | Core UI and remote control need not use a hosted app or relay; provider/cloud integrations have separate requirements |
| Use different agent products and parallel workspaces | Native Claude Code/Codex/OpenCode/Pi adapters, additional provider plugins and ACP catalog; local/worktree workspaces | Broader than pi-mesh's Pi-only execution model |

Primary sources:

- [Getting started](https://paseo.sh/docs), [providers](https://paseo.sh/docs/providers), [supported providers](https://paseo.sh/docs/supported-providers).
- [CLI](https://paseo.sh/docs/cli), [connectivity](https://paseo.sh/docs/connectivity), [self-hosted web UI](https://paseo.sh/docs/web-ui), [workspaces](https://paseo.sh/docs/workspaces).
- [Released connected-host contract](https://github.com/getpaseo/paseo/blob/v0.15.4/docs/connected-hosts.md).
- [Released routed tool registration and host discovery](https://github.com/getpaseo/paseo/blob/v0.15.4/packages/server/src/server/agent/tools/paseo-tools.ts#L737-L770), [list_hosts](https://github.com/getpaseo/paseo/blob/v0.15.4/packages/server/src/server/agent/tools/paseo-tools.ts#L1367-L1378).
- [Released two-daemon MCP delegation test](https://github.com/getpaseo/paseo/blob/v0.15.4/packages/server/src/server/connected-hosts/hosts.e2e.test.ts#L1355-L1410). Test source inspected, not executed; uses test providers, not real remote Pi processes.

The public orchestration guide describes injected tools as host-local and recommends the CLI for remote work. The released connected-host contract and implementation go further: selected tools accept a destination server ID. The broader claim above is grounded in released source, not inferred from marketing text.

## What is not a drop-in replacement

### 1. Networking model

pi-mesh uses mDNS discovery and A2A peer requests, with an optional control plane. Paseo uses client-to-daemon connections and explicitly registered daemon-to-daemon links. Connected hosts are directional, grant no reverse access, and routed APIs cannot select a second hop.

Paseo can coordinate machines without a central hosted service, but it is not the same automatically discovered A2A swarm. No mDNS/A2A equivalent was found in the inspected source. For a fixed fleet of owned machines, explicit SSH-connected hosts are likely an acceptable trade; that is a workflow judgment, not equivalent protocol support.

Sources: [pi-mesh architecture](../ARCHITECTURE.md), [released connected hosts](https://github.com/getpaseo/paseo/blob/v0.15.4/docs/connected-hosts.md), [connectivity](https://paseo.sh/docs/connectivity).

### 2. Existing terminal sessions

Paseo can discover persisted Pi JSONL sessions and resume their files. The adapter starts its own Pi RPC subprocess on resume; this is not a live attachment to an independently running terminal Pi process.

Do not trial resume against a session that is still open in another writer. No claim is made here about Paseo's complete concurrent-writer prevention: that was not exhaustively audited. The important distinction is that import/resume is not attachment.

pi-mesh's broker-backed `intercom.list`/`intercom.send` can address externally launched live Pi sessions. No matching pi-intercom bridge was found in Paseo. Paseo messaging addresses its managed agents instead. This matters if keeping ordinary Pi/Herdr terminal sessions as the primary interface is non-negotiable.

Sources: [released Pi resume path](https://github.com/getpaseo/paseo/blob/v0.15.4/packages/server/src/server/agent/providers/pi/agent.ts#L2644-L2689), [released Pi launch arguments](https://github.com/getpaseo/paseo/blob/v0.15.4/packages/server/src/server/agent/providers/pi/runtime.ts#L117-L144), [pi-mesh protocol](../PROTOCOL.md).

### 3. Pi extensions and run oversight

There is encouraging concrete support: the released extension registry includes `pi-subagents`, `pi-mcp-adapter`, question-dialog adapters, and other extension mappings. The `pi-subagents` fixture records real captured extension output, package version, Pi version, and capture date. This is evidence of a deliberate integration, not proof of compatibility with every current installed extension version.

Paseo bridges RPC select/input/editor/confirm dialogs into its questions UI. This does not reproduce arbitrary Pi TUI components, overlays, widgets, or custom rendering. Its ordinary Pi launch path does not disable normal extension loading, but the user's actual `pi-fabric`, `pi-lean-ctx`, `pi-intercom`, and current subagent workflow remain untested. No dedicated fabric/lean-ctx/intercom integration was found; that absence alone does not prove their non-UI functionality fails.

pi-mesh's fleet-wide reading and control of pi-subagents run artifacts, threshold findings, and broker-based external-session inventory have no confirmed equivalent in this assessment. Paseo's managed-subagent tracking, heartbeats, schedules, and plugins are related capabilities, not evidence of identical external-run oversight semantics.

Sources: [released extension registry](https://github.com/getpaseo/paseo/blob/v0.15.4/packages/server/src/server/agent/providers/pi/extensions/registry.ts), [pi-subagents fixture provenance](https://github.com/getpaseo/paseo/blob/v0.15.4/packages/server/src/server/agent/providers/pi/extensions/pi-subagents/fixtures/background.json#L1-L8), [dialog mapping](https://github.com/getpaseo/paseo/blob/v0.15.4/packages/server/src/server/agent/providers/pi/agent.ts#L945-L997), [pi-mesh protocol](../PROTOCOL.md).

### 4. Security and offline history

Paseo offers optional E2E-encrypted relay transport and direct SSH/VPN connections. pi-mesh's native LAN transport currently authenticates requests but does not encrypt transcript traffic. This is a meaningful transport advantage for Paseo, not a blanket security-audit conclusion.

Paseo's direct listener is loopback-only by default; its docs warn that a reachable direct daemon without a configured password is accessible to anyone who can reach it. Keep loopback binding and use SSH for the initial two-host trial. If exposing a direct network listener, configure authentication and confidential transport first. Password authentication alone does not encrypt traffic.

The released permission model distinguishes read/write/manage authority but is daemon-wide, not workspace-scoped. Do not assume pi-mesh's execution opt-in semantics transfer unchanged.

pi-mesh has a central SQLite transcript cache for offline viewing. Equivalent complete offline availability of a disconnected Paseo host's history was not established. Paseo's own persistence is not proof of that fleet-cache behavior.

Sources: [Paseo security](https://paseo.sh/docs/security), [released permission model](https://github.com/getpaseo/paseo/blob/v0.15.4/docs/permissions.md), [pi-mesh security](../SECURITY.md), [pi-mesh architecture](../ARCHITECTURE.md).

## Contributing there

Paseo's own license file states Apache-2.0 except for incorporated third-party components. GitHub's API returned `NOASSERTION`; the actual license text is the relevant evidence.

Its contribution policy is important to the decision:

1. Specialized workflows and integrations should generally be plugins; SDK-based external integrations are also supported.
2. Feature requests go to Discussions, not issues. Focused reproducible bug fixes are welcome.
3. **Core pull requests are closed by default** and selectively reopened. There is no merge commitment even after meeting QA requirements. Product and architecture decisions remain with the maintainer.

The sensible contribution route is use the product, identify a real gap, then discuss a small fix or build a plugin. Do not assume the project wants a pi-mesh subsystem transplanted into core. Do not copy GPL-only third-party contributions into an Apache project without appropriate rights/permissions; assess any code reuse separately.

Sources: [released contribution policy](https://github.com/getpaseo/paseo/blob/v0.15.4/CONTRIBUTING.md), [license](https://github.com/getpaseo/paseo/blob/v0.15.4/LICENSE), [plugins](https://paseo.sh/docs/plugins).

## Bounded pilot before retiring pi-mesh

Estimated operator effort: 60–90 minutes if provider credentials and SSH already work; extension debugging is additional, not included.

1. Install the stable desktop client on the Mac and the daemon on one remote machine. Leave pi-mesh running. Keep remote Paseo bound to loopback and connect over SSH.
2. Start a fresh Pi session in a disposable checkout. Exercise the actual installed skills, lean-ctx/Fabric tools, one question dialog, and one async subagent. Verify completion and follow-up delivery.
3. Register the remote host and delegate one read-only task there. Observe its transcript, send a follow-up, stop it, and confirm results on the destination. Use explicit workspaces/provider/model settings.
4. Restart a daemon and disconnect/reconnect a host. Check history, truthful status, and whether any required offline view survives. Import a closed old Pi session only after confirming its original writer has exited.
5. Spend a normal work session in Paseo. Retire pi-mesh services only after deciding whether external terminal-session messaging and run findings are needed, replaceable, or intentionally abandoned.

No migration, service shutdown, package installation, or code changes were performed for this assessment.
