# Research: can Pi Fabric retire pi-mesh's execution or coordination machinery?

> Research for [ADR 0020](../adr/0020-use-pi-durable-for-agent-spawning.md),
> not an adoption decision. The scope decision stays in ADR 0020. Existing
> protocol and security requirements remain normative. This investigation
> changed no production code or dependencies.

## Conclusion

**No as an execution runtime; no as a LAN mesh; yes as a source of two
supervision mechanisms we should borrow.** Pi Fabric is a project-local
orchestration layer for Pi, not a peer-to-peer mesh and not a smaller agent
harness. Its durable execution path is built on the same primitive pi-mesh
already supervises: a headless `pi --mode rpc` child with an injected extension.
[F3, F4]

Three findings make adoption a net loss today:

1. **It is one layer above our substrate, not a replacement for it.** Fabric's
   durable residency starts `pi --mode rpc --no-session --no-tools --extension
   pi-entry.js` and hands control to a `ResidentHost`. Our
   `packages/agent/src/rpc.ts` supervises the same kind of child. Adopting
   Fabric's residency would move our execution into a third-party host that
   *still* spawns Pi RPC children. [F3, M2]
2. **Its only durable agent is narrower than our current one.** The published
   `pi-fabric/durable` adapter is a "tool-only Registry integration": no
   extensions, hooks, prompt templates or commands; **steering and follow-up are
   intentionally absent**; no image input, structured output, write confinement,
   scopes, actors or explicit compaction; compaction, retry and stream retries
   are disabled in the Harness settings. `session.steer` (M4) and the M5 prompt
   path cannot be expressed on it. [F4, F8, M5]
3. **Its mesh is not our mesh.** Fabric's "swarm" is a self-organizing team of
   *local project* actors over durable topics, mailboxes and compare-and-swap
   tasks. There is no network transport; peers are other root Pi sessions in the
   same project; control is files "writable by the same OS user"; the documented
   boundary is the single-user one. External grants let one outside process post
   to one topic with a scoped token - not peer authentication. [F5, F7, F9]

Fabric supplies nothing our irreducible surface needs - mDNS discovery,
per-request HMAC, pairing, execution opt-in, workspace/model validation,
admission and rate limits, owned-job control, unacknowledged-start cleanup,
A2A/SSE transport bounds - and it duplicates or degrades the execution path we
are already considering retiring onto pi-durable. ADR 0020's item 4 ("prefer an
upstream-owned execution service") must not be read as pointing at Fabric.

What it *does* supply is worth copying, not depending on: owner-liveness
identity and stale-command fencing. See "Borrowable mechanisms".

## Evidence and version boundary

- Inspected installed **`pi-fabric@0.106.0`** (npm `latest`; published
  2026-10-04T16:51:08Z; tarball integrity
  `sha512-hVM30AASP+EJeHtR+eFbJ2vaPQ29mSP/j1FjGoWsW5t6nT4Eiw+OJ3zXsgK6Ge4AuNmzp4v8UGpDQKRhDxoPXA==`).
  The registry publishes no `gitHead` for this release, so the **tarball is the
  pin**; repository links below are navigation aids, not pinned evidence. [F10]
- **License MIT**, `(c) 2026 monotykamary`, published by the third-party
  `fabric-runtime` org - not `@earendil-works`. It is a *different* upstream from
  ADR 0020's "upstream-owned execution service". [F2]
- **Node `>=24`** in `engines`. ADR 0020 raised the mesh floor to Node `>=22.19.0`
  and Pi `>=1.0.2`. Taking Fabric raises the Node floor again. Probed on Node
  `26.10.0`, Pi `1.0.3`. [F2, F10]
- Peer dependencies pin `@earendil-works/pi-durable@1.0.0` and
  `@earendil-works/chord@1.0.0`; the adapter checks installed versions and loads
  them lazily. ADR 0020 pins the spike at **1.0.2**. Adopting Fabric would either
  pin the mesh to 1.0.0 or leave that version check unsatisfied. [F2, F4]
- Fabric is a Pi extension (`pi.extensions`) *and* a library with subpath exports
  (`pi-fabric/durable`, `/runners`, `/protocol`, ...) and one binary. All probes
  below are read-only. [F2]

## What Fabric is, component by component

| Component | What it does | Reachable from our plain-Node agent? |
| --- | --- | --- |
| `agents` provider | `spawn`/`run`/`wait`/`steer`/`followUp`/`stop` over Pi, Claude Code and custom runners; transports process/tmux/screen/localterm/herdr | Only inside a Fabric host (a Pi process with the extension loaded) |
| Residency host | One hidden resident host per project root that owns durable actors and one-shot durable agents and outlives the TUI | Only by Fabric itself: a detached launcher starts a headless Pi child, which starts the host [F3] |
| `pi-fabric/durable` | `createPiDurableRunner`, a pi-durable-backed runner for one-shot hosted runs | Yes - imports in plain Node and exports `createPiDurableRunner` [F4, probe] |
| `mesh` provider | Durable topics, sequence cursors, CAS state, schedules, external grants, participant directory | Yes, but the store is project-local files and the CLI exposes only `mesh` and `decisions` [F5, F10, probe] |
| `decisions` | Pending approvals/questions with escalation and routed child dialogs | CLI + provider |
| `programs` | Saved, promoted programs invocable by a host event without a model turn | Provider + `/fabric run`; a host run needs a live session [F6] |
| `fabric-swarm` skill | A *pattern*: actors + topics + CAS tasks | A skill, not a runtime [F7] |

## Replacement map

| Our component | Fabric equivalent | Verdict |
| --- | --- | --- |
| `rpc.ts` (launch, decode, correlate, readiness, refusals) | Residency host spawns its own headless Pi child | Duplicate boundary, third-party-owned |
| `spawner.ts` (argv, session binding) | Runner/transport/model selection | Not equal: Fabric resolves runners, but workspace validation and secret filtering stay ours |
| `jobs.ts` (ownership, admission, ack, live rings) | Resident host plus mesh control routing with incarnation fencing | Partial overlap, local only; mesh job identity stays ours |
| `follow.ts` / live rings | `agents.steer`/`followUp`, participant subscriptions, `agents.log` | Real overlap, but only for Fabric's own participants |
| `stream.ts` / ADR 0018 SSE | `watchEvents` snapshot semantics inside the durable runner | Different shape; promises no resumption either |
| `sessions.ts` (normal Pi JSONL) | Fabric's project store is not a session reader | No replacement |
| `mesh.handoff` | `agents.handoff` forks a local session branch; the durable runner rejects handoff controls | No |
| Discovery, HMAC, pairing, grants, A2A, control-plane cache | None | Ours, unchanged |

## Blockers, in the order they would bite

1. **The durable runner drops product clauses.** Tool-only; no steering or
   follow-up; no extensions/commands/prompt templates; compaction, retry and
   stream retries disabled; tool-set changes and handoff controls rejected;
   `fabric_exec` forced `unsafe` for replay even if a host marks it safe. [F4, F8]
2. **Durable residency and confinement are mutually exclusive.** "A confined
   agent cannot start durable agents or actors, since the shared resident host
   does not inherit its confinement." Our ADR 0008 spawn policy and execution gate
   are the product; a durable path that cannot be confined is not a candidate for
   it. [F5, M4]
3. **Residency needs a trusted project and `mesh.enabled`**, and its store is a
   project-local durable directory. `@pi-mesh/agent` is stateless by rule except
   its credentials file and process map, so this needs the same explicit storage
   exception ADR 0020 already flags - with a third party owning the format.
   [F5, M6]
4. **The environment trap is not solved.** Fabric's durable adapter passes an
   `env` factory to pi-durable, and the published `NodeExecutionEnv` still builds
   `{ ...process.env, ... }` - the exact overlay ADR 0020 records as failing to
   remove inherited `PI_MESH_*` secrets. Fabric adds its own `PI_FABRIC_*`
   contract and no exclusion guarantee for ours. [F4, F5]
5. **Admission semantics are not ours.** Fabric persists the locator before
   start and rejects a changed task under the same run ID, but a crash between
   manifest and submission is *indeterminate*, not repaired, and `attach` never
   creates a conversation or submits input. A resident host also does not replay
   an interrupted spawn. Our unacknowledged-start cleanup needs a different
   story, not a smaller one. [F4, F5]
6. **Recovery is deliberately manual.** No automatic stale-lock stealing: any
   existing lock is a refusal, and recovery requires quiescing every contender,
   positively establishing that the previous process died, removing the exact
   lock, then reopening and attaching. That is a *better-specified* ADR 0019
   story than ours, but it is a procedure to adopt, not a capability to inherit.
   [F4]
7. **Cross-machine sharing is a filesystem, not a transport.** Fabric documents
   hosts and containers sharing `.pi/fabric` only in terms of clocks agreeing
   within the heartbeat TTL. Sharing that directory across machines would put
   mesh control behind a shared writable path, weaker than SECURITY.md's
   per-request HMAC. Reject. [F3]
8. **It is a second orchestrator with its own cadence** - MIT, third party.
   ADR 0020's promotion gate asks whether the adapter removes more maintenance
   than it introduces. Fabric adds a Node floor, a peer-version conflict and a
   foreign storage format while removing nothing we own. [F2, F4]

## Borrowable mechanisms

These are the reason to write this document rather than forget Fabric.

1. **Owner-liveness identity.** `kill(pid, 0)` answers only inside the caller's
   PID namespace and boot; the same number can be a stranger after PID reuse or
   in a container. Fabric records `hostname`, the Linux PID namespace, the boot id
   and the process start time, then judges: same host/namespace/boot - the signal
   probe decides, and on Linux a different `/proc/<pid>/stat` start time means
   reuse; another namespace/host/boot - only a heartbeat decides (10 s refresh,
   45 s stale); **`unknown` is never treated as death and a lock is never
   stolen.** Our job supervision and ADR 0019's writer safety have no equivalent,
   and the Portainer/Docker deployment makes the namespace case real. [F3, F9]
2. **Stale-command fencing across restart.** Owners keep their host ID across
   restarts, so each control-plane process gets a random `incarnation` stamped on
   every participant record; requesters copy it onto `steer`/`followUp`/`stop`/
   `ask`. A restarted owner replays its control log and refuses an unclaimed
   command naming an earlier incarnation instead of executing it, and the caller
   re-resolves rather than auto-retrying. That is precisely the failure mode our
   retained stop results and idempotent `process.stop` must answer after an agent
   restart. [F5, M5]
3. **Single-writer lock discipline.** An atomic `mkdir` of
   `sha256(runId).writer` grants exclusive ownership; an existing lock is a
   refusal whose message is "Never remove a stale lock until its owner is
   verified dead"; a process-global set rejects a second instance with the same
   identity; the base directory is canonicalized first so symlink aliases contend
   for the same lock; storage is closed before the lease is released; a failed
   close fails closed and keeps the lease. [F8]
4. **Default-unsafe replay.** Generated tools are
   `replay: tool.replay ?? "unsafe"`, and `fabric_exec` is forced `unsafe` even
   when a host declares it safe. The durable runner never blanket-marks tools
   safe, and an uncertain side effect is an error rather than a retry. That
   matches ADR 0020's "do not mark arbitrary bash or remote handoff replay-safe"
   and is worth mirroring if we ever expose a replay flag. [F8]
5. **Write confinement as narrowing-only and fail-closed.** A malformed write
   policy fails closed to read-only with shell denied; roots are checked by the
   lexical absolute path *and* the real path of the nearest existing ancestor, so
   a symlink cannot escape a root; confinement is inherited and can only narrow;
   and the documentation states plainly that it is not a sandbox and that an
   unconfined shell can write anywhere. Useful as defence in depth behind ADR
   0008 - never as the gate itself. [F5, M4]
6. **Idle-exit as a pure decision.** `residentIdleDecision` keeps the host alive
   while it owns a live durable participant, and pending schedules on a topic
   re-arm a wake timer to the earliest due time. A pure function for "may I exit
   now?" is a small, testable shape our job manager could reuse. [F3, F9]

## Measured probe

Read-only, against the installed package, Node `26.10.0`, macOS arm64:

| Check | Result |
| --- | --- |
| `import('pi-fabric/durable')` from a plain Node process | Pass - exports `createPiDurableRunner` only; no Pi host needed to import |
| `pi-fabric --help` | Commands `mesh` and `decisions` only - no execution or daemon surface |
| Network listeners in `dist` | None in mesh or residency; the only `listen(` is the CPython kernel backend |
| `engines.node` | `>=24`, against our documented `>=22.19.0` |
| Registry pin | `pi-fabric@0.106.0`; integrity recorded above, no `gitHead` published |

**Not verified, and the conclusion does not depend on it:** no
`createPiDurableRunner` run, no resident host started, no durable actor created,
no two-client attachment, no cross-host `.pi/fabric` share, no Node 24 versus 26
comparison. The blockers above are structural - an absent steering API, a
tool-only registry, a mutual exclusion between confinement and residency, a Node
floor - not performance claims a run would settle.

If Fabric is ever reconsidered, the check that matters is not "does a durable run
complete" but **"do an interrupted durable run, a stopped actor and a second
writer each fail by name"** on macOS and Linux, plus the ADR 0020 two-client
attachment demonstration.

## Recommendation

1. **Do not adopt Fabric as ADR 0020's migration destination.** Keep the pinned
   pi-durable 1.0.2 spike as scoped, and keep the current RPC supervisor until a
   spike removes more maintenance than the adapter adds.
2. **Borrow the two mechanisms**, independently of that decision: owner-liveness
   identity (host + PID namespace + boot id + start time, heartbeat TTL, `unknown`
   is not death) and stale-command incarnation fencing. Both are small and
   testable, and both are directly relevant to ADR 0019 and to `process.stop`
   after an agent restart. That needs its own issue; this document does not
   implement them.
3. **Treat `fabric-swarm` as precedent, not a dependency.** If multi-actor local
   work ever becomes a mesh feature, the actors + durable topics + CAS-claim
   pattern is worth copying into our own code rather than taking a second runtime.
4. **Revisit only on evidence of a supported headless execution surface** with
   steering, extension compatibility and a usable Node floor - the same bar ADR
   0020 sets for upstream's own coding-agent server.

## Primary sources

Fabric paths are relative to the installed `pi-fabric@0.106.0` tree; repository
links are navigation aids at `main`, not pinned evidence.

- [F1] Repository: <https://github.com/fabric-runtime/pi-fabric>
- [F2] `package.json` - version, `engines`, exports, `bin`, peer dependencies, `pi.extensions`
- [F3] `docs/residency-runtime.md` - purpose, process topology, files, context and lifecycle, stale commands after restart, containers and PID namespaces, validation
- [F4] `docs/durable-pi.md` - host setup, storage and ownership, admission/attach/reporting, tools and limitations
- [F5] `docs/agents.md` - durable participant residency, write confinement, scope narrowing, child environment contract, unified participants and steering, stale commands after restart, durable mesh coordination, scheduled events, external grants
- [F6] `docs/programs.md` - host runs, mesh-triggered runs, trust boundary
- [F7] `skillsets/typescript/fabric-swarm/SKILL.md` - the swarm pattern
- [F8] `dist/durable.js` - single-writer lock, default-unsafe replay, Harness settings
- [F9] `dist/residency/host.js` and the bundled chunk carrying `residentIdleDecision` and owner liveness (source path per [F3] is `src/core/atomic-write.ts`)
- [F10] npm registry metadata for `pi-fabric@0.106.0` - publish time, integrity, absent `gitHead`, `engines`
- Mesh comparisons: [M1] `packages/agent/src/skills.ts`, [M2] `jobs.ts`, [M3] `sessions.ts`, [M4] `docs/adr/0008-spawn-policy.md`, [M5] `docs/PROTOCOL.md`, [M6] `docs/ARCHITECTURE.md`, [M7] `docs/adr/0018-dashboard-live-streaming.md`
