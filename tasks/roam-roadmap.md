# Roam migration — acceptance roadmap

[ADR 0035](../docs/adr/0035-roam-session-host.md) sets the direction. These
are proposed gates, not shipped features. M5–M9 continue the [Pocket integration
track](pi-pocket-roadmap.md), not the older dashboard milestones. Keep the
current deployment usable throughout evaluation.

## M5 — Evaluate stock Roam first

[Trial evidence](roam-m5-verification.md): go for isolated M6, not cutover.

Before writing a plugin, determine whether the operator can use Roam directly.

1. Record the pinned package, Node version and host. Start with Roam 1.12.0
   (Node ≥26.15.1 for this trial only). Use isolated state, a disposable workspace
   and new sessions. Do not import live Pi JSONL, reuse production services,
   change default runtimes or expose a plaintext LAN endpoint.
2. On Artemis, check credentials and the actual tools, extensions, skills and
   commands used in daily work. Record missing or incompatible ones. Exercise
   model selection, thinking changes and a real compaction with enough history.
3. Open one session on desktop and phone over the operator's secure route.
   Disconnect during a turn, reconnect, answer a pending question once, and
   continue on desktop. Compare session identity, committed history and writer
   count. Check that a second answer is refused. Record any SSH intervention.
4. Check idle retirement, crash recovery and explicit stop separately. Repeat on
   Phobos with its own local worker and storage. Confirm work there continues
   without Artemis. Record what works without a cloud service.

Report results, blockers and a go/no-go for federation. A passing stock UI trial
is not evidence that mesh policy is enforced. If the UI fails, revisit the
choice before building a replacement bridge.

## M6 — Federate existing sessions

**Attended trial complete, rolled back.** [Hardware and rollback evidence](roam-m6-phobos-verification.md).
The following implementation notes describe the earlier sequence. The later
[isolated improvements](roam-m7-evidence.md) are not a production install.

Prove discovery, opt-out, mesh chat and navigation between independent hosts.
Include a manually launched terminal Pi. Verify no new session or delegation on chat, no
control through presence, no credentials in links and no substitution for an
offline host. Confirm the destination denies an unauthorized viewer.

[ADR 0036](../docs/adr/0036-roam-m6-admission.md) permits an authorized send to
wake the exact opted-in Roam session after idle retirement. Verify this with
[stock Roam](../experiments/roam/README.md) and through mesh. Listing and
refusals must not wake workers. Never replace missing targets or retry a send
whose outcome is unknown.

**Implemented for the isolated trial.** [ADR 0037](../docs/adr/0037-roam-m6-relay-admission.md)
adds a one-use destination claim before an existing Roam session may wake.
The [live test](../experiments/roam/README.md#live-relay-and-native-pane-about-15-seconds-on-artemis)
exercises two isolated stock Roam hosts and a manually launched terminal Pi
on Artemis. The live test holds a real idle-retiring worker at the boundary
and checks one input, one replacement worker, and refusal if consent is
withdrawn while waiting. [Phobos retested `1ab92b6`](roam-m6-phobos-verification.md)
on two Macs via temporary SSH forwards. That is not deployment evidence.
The [M6 completion plan](roam-m6-completion.md) separates confidential agent
transport, read-only navigation for an optional future plugin, packaging and
physical acceptance. No production cutover.

## M7 — Delegate work to the selected host

See the [delegation and status plan](roam-status-m7.md) and
[continuation policy](../docs/adr/0038-delegation-continuation.md).
Repeat the [cross-host proof](m3-5-verification.md) with a Roam worker, without
Pi RPC supervision. Prove one authorized start, correlated result, steer,
abort, terminal stop and approval scope. Test dropped replies, closed-gate
restart, unattended requests and duplicate answers. A recent answer alone is
not proof it belongs to a particular delegation.

[Physical checkpoints](roam-m7-physical.md): decision recovery in both
directions and three scoped held controls from Artemis to Phobos.
[Isolated tests](roam-m7-evidence.md) cover all three outcomes, opt-out and
both busy-to-ready delivery and busy-to-stop suppression. After nine hours
with both local controllers stopped, one verified follow-up arrived and the
next restart delivered none. In separate two-Mac trials the packaged owner
snapshot agreed with the durable dispatcher after physical cold restarts for
both accepted and unknown deliveries. Both preauthorized confirmation choices passed on the LAN.
Exact held-confirmation evidence now has an isolated independent read grant
(ADRs 0064–0065). A separately enabled one-shot mTLS wait now detects one
committed outcome without polling in isolation (ADRs 0071–0072). [A native owner Inbox start](roam-m7-physical.md#adr-0091--native-start-to-unattended-real-model-notice)
also led to one real local-model decision and automatic notice across the
LAN. A fixed scheduled read was selected instead of the short wait. No
general scheduler, decision discovery or personal approval trial yet.

### Alongside M7 — Roam Overseer pane

[Observation boundary](../docs/adr/0046-roam-overseer-observation.md); not an M6 blocker. Reuse `packages/pi-overseer` and existing Mesh
status and control capabilities rather than building a parallel monitoring system.

- Show authorized live sessions and subagent runs across hosts. Distinguish an unavailable host from a reachable host with no active work.
- Surface pending human decisions, possible stalls, repeated failures and budget warnings. Show why a run was flagged; silence alone does not prove a stall.
- Preserve M6 opt-in. Navigate to eligible sessions through [ADR 0040’s read-only contract](../docs/adr/0040-roam-federation-boundary.md). Offer steer, interrupt and stop only through a separate control surface that rechecks authorization for the exact target and action. Visibility never grants control.

## M8 — Daily-driver trial and cutover decision

**[Evaluation complete, 2026-12-29](roam-m8-trial.md#final-decision): no cutover.**
The attended phone run and automated same-conversation run passed separately.
The unattended daily-driver and fleet promotion gates did not pass. Temporary
sites withdrawn; retain production services. M9 is not authorized.
M7 demonstrated the long cold interval and the live-worker disconnection
separately. Do not count those as an overnight two-host run or a release gate.

Repeat the [M4 workflow](pi-pocket-roadmap.md#m4--daily-driver-trial) through
Roam. Verify [ADR 0020's promotion checks](../docs/adr/0020-use-pi-durable-for-agent-spawning.md#promotion-gate)
on macOS, Linux and the actual fleet. Record unresolved gaps, rollback steps
and the code and operational burden added versus retired. Seek approval before
switching production.

### Follow-up — one attended workflow

Owner scope: Phobos and Artemis host Roam; **devpi is Mesh-only**. Check
its existing Mesh role, not Roam installation or browser support. Linux
adapter evidence remains separate from the actual fleet check.

The remaining exercise combines ADR 0106's physical phone and ADR 0107's
original Coding conversation in one fresh run. Before inviting the owner,
rehearse a scoped signed-in setup and withdrawal. After provisioning, the
owner must be able to plan on Phobos, start on Artemis, close the desktop,
reopen on iPhone over WireGuard, steer and answer the pending decision,
then reopen the same desktop conversation and see one verified result.
Record identity, process and transcript checks and any operator intervention.
A separate result page or manual continuation does not pass. This does not
reopen prior grants, authorize production changes or require Pi-hosted Roam.

## M9 — Retire proven replacements

Only after cutover, remove unused RPC supervision (including the independent
model catalog helper), Pocket bridge and legacy control plane in separate,
verified steps. Account for existing readers, CLI users, pairing, deployment
and recovery before deleting a path. Preserve access to historical sessions.
