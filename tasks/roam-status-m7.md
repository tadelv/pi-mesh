# M7 investigation: how does the delegator learn the outcome?

Agreed M7 scope, not a wire change. In the first M6 delegation Artemis's Pi process was alive for nine hours after the turn ended with an architectural blocker. `process.list` was correct but it could not answer the operator's question.

## Acceptance status — isolated trials, not a cutover

**[M8 evaluated](roam-m8-trial.md#final-decision); no shared execution.** The
nine-hour cold test checks duration and duplicate suppression. The separate
52.46 s two-Mac test checks a real decision, discovery expiry, a living
worker, restarted origin and matching owner evidence. Together they justify
preparing the next trial; they do not close the combined M7.7 scenario.

| Area | Demonstrated | Still open |
| --- | --- | --- |
| M7.1 relationships | [Exact binding and opt-out through an actual model switch, compaction and restart](roam-m71-continuity.md); late passive outcome | Authenticated loopback placement also verified; not a physical or real-model compaction trial |
| M7.2 control | [Separate native Inbox start and terminal stop](roam-m7-physical.md#adr-0087--separate-native-start-and-terminal-stop), [worker-raised publication permission](roam-m7-physical.md#adr-0088--native-worker-permission-on-the-destination), held-turn actions and confirmations on two Macs | General session control, human approval of held actions and continuous start enforcement |
| M7.3 status | Owner reports, [bounded visible-pane updates](../docs/adr/0084-bounded-observer-sharing.md), independently expiring remote snapshots and source-time advisories; [one isolated session cost push](../docs/adr/0079-isolated-session-cost.md) | Background status, trustworthy budget and failure history |
| M7.4–5 outcomes | Exact pending confirmation read, three declared outcomes, opt-out, targeted reconciliation, [passive local busy → idle signal](../docs/adr/0070-local-readiness-signal.md) or terminal suppression, no retry after receipt loss, [one bounded remote signal on the LAN](roam-m7-physical.md#adr-0072--one-report-notification-on-the-lan), [two distinct settled decisions](../docs/adr/0076-isolated-second-settlement.md), [two automatic handoffs on one worker](roam-m7-physical.md#adr-0081--two-automatic-notices-on-one-original-worker) | Continuous monitoring, real decision answers and production recovery |
| M7.6 panel | Private paging, attention counts and [local recording time](../docs/adr/0080-private-recording-time.md), [historical review evidence](../docs/adr/0075-private-review-history.md), separate authorized navigation and observations, packaged owner snapshot matches physical cold delivery history | Native delegation and control require an enforceable admission boundary |
| M7.7 acceptance | [Nine-hour local cold recovery](roam-m7-evidence.md#nine-hour-cold-interval--passed-on-phobos), [two-Mac recovery after discovery expired with a living worker](roam-m7-physical.md#adr-0090--disconnected-origin-real-decision-worker-still-alive), [unattended native start to real-model decision and follow-up](roam-m7-physical.md#adr-0091--native-start-to-unattended-real-model-notice), [one unattended staged intent each way](roam-m7-physical.md#adr-0085--one-start-on-each-mac), [unrelated worker Apply](../docs/adr/0077-isolated-unrelated-apply.md) and [simulated admin policy](../docs/adr/0078-isolated-admin-policy.md) on interrupted data | Long LAN disconnect with a live blocked worker and sustained real-model operation remain unverified |

The [physical record](roam-m7-physical.md) covers the LAN trials; the
[isolated evidence](roam-m7-evidence.md) distinguishes a failed required
facet from an inert one. Stock startup can launch a worker with an inert
same-name facet. [Apply alone can revisit a denied start](roam-m7-evidence.md#adr-0082--apply-alone-can-revisit-a-denied-start)
when the test operator replaces the required facet with an inert one. **Do not enable execution on a shared installation.**

## Delivery plan

The originating Roam conversation owns its delegation records, not the current model, browser or worker. The destination remains authoritative for execution. A conversation reopening after a week must be able to show its own work without reconstructing relationships from chat history or matching project names.

1. **M7.1 — Persistent relationships.** Record the originating conversation, delegation and attempt IDs, verified destination, returned session and job references, and continuation choice. Preserve the relationship through compaction, model switches and restart. An unrelated conversation must not inherit it.
2. **M7.2 — Execution and control.** Prove one authorized start and correlated result, scoped approval, steer, abort and terminal stop against the exact destination. A relationship never grants control.
3. **M7.3 — Live status.** Observe activity and freshness separately from worker lifetime and task outcome. Mark disconnected observations stale.
4. **M7.4 — Actionable outcomes.** Deliver completion, failure and decision requests to the correct origin, including when the remote process remains alive.
5. **M7.5 — Continuation and recovery.** Apply ADR 0038, reconcile missed events and prevent repeated actions after reconnect.
6. **M7.6 — Native Roam panel.** Show this conversation's delegations on desktop and phone, with destination, assignment, status, last observation and available actions. Open the owning host rather than mirroring transcripts. Recheck permissions for every action.
7. **M7.7 — Multi-host acceptance.** Run the proofs below across hosts, including the original overnight blocker scenario. Verify the panel and agent agree after reconnect without manual SSH or transcript inspection.

## Separate the facts

- Host reachability and freshness: record the last confirmed observation. A disconnect makes live state stale, not failed. Silence is not evidence of a stall.
- Session and worker: a reachable Roam session can have a retired worker. A worker can be running with no active turn. Reading status must not wake it.
- Turn: active, waiting on a known request, settled, aborted or failed, based on host events. Settlement is not success. Never infer a decision request from elapsed time or classify free text as an authoritative result.
- Delegation: bind the verified destination, delegation ID, session and accepted attempt to its actual turn(s). Require an explicit outcome or input request from that work. A settled turn without one should surface as needing review, not silently report completion. A later unrelated chat must not resolve the delegation.

## Existing evidence to evaluate

`docs/PROTOCOL.md`: `mesh.watch` provides inventory snapshots and changes; `session.stream` live replay is bounded. `session.status` is model/usage, not completion. ADR 0032 queue revisions are volatile, paired-owner only, and include aborts. Existing A2A tasks expire after 15 minutes and do not survive restart. Do not expose confidential queues, rely on a live subscriber, or silently change existing task semantics.

## Proposed proof before choosing a wire contract

1. Trace Pi RPC and Roam separately for acceptance, busy, pending question, normal settlement, abort, crash and idle retirement. Identify exact durable records and their correlation to the initiating request. Verify which facts can be read with no worker. Report missing evidence explicitly.
2. Evaluate standard A2A task states/events for live notification plus an authorized destination snapshot reconstructed from existing append-only records, not an agent database. On reconnect reconcile against that snapshot and deduplicate by delegation, attempt and revision. If history cannot prove an outcome, return unknown. Never retry execution to recover status.
3. Deliver completion, decision needed and failure to the originating conversation, including after offline periods. Apply [ADR 0038](../docs/adr/0038-delegation-continuation.md): automatic continuation by default for new Roam delegations, with explicit per-delegation notification-only opt-out. Check recipient permission again at delivery. No transcript or result in swarm-wide presence.
4. Test a nine-hour disconnect, dropped final event, duplicate/out-of-order notification, restart on either host, closed grant, two delegations sharing one session, unrelated chat, stale result from a previous attempt, and an alive worker after a blocked turn. Require one visible actionable notification per distinct transition after reconciliation.
5. Test the default and opt-out across idle, busy, explicitly stopped and reconnected origins. Prove one follow-up for a current actionable outcome by default, none for opt-out, stale outcomes or repeated progress, and no bypass of human approval.

Open an ADR for any gap before implementing. Keep M6 limited to federation.

## Post-canary work and test origin

Vid authorized the current Phobos Roam coordination conversation as an Overseer
test origin. Use real project delegations alongside isolated fixtures, not a
blanket export or control grant. Record a denied or unavailable observation as
such. The first receipt implementation job was running on Artemis while its
`session.steer` was refused for lack of an active lease. Neither fact proves
completion or authorizes another launch.

Keep three signals distinct: an authenticated **input acceptance** receipt,
an **explicit chat reply** and a correlated **delegation outcome**. Ordinary
chat does not copy a model response or authorize a new turn on the source by
default. A reply requires a verified return address and a new reverse grant
check; until verified, select the exact recipient explicitly. Automatic
continuation applies to delegation outcomes under ADR 0038, never recursively
to replies. Include the [Overseer pane](roam-roadmap.md) in the M7 proofs.

## Isolated hardware checkpoint

See [the exact Phobos → Artemis trial](roam-m7-physical.md) and
[the evidence and limits](roam-m7-evidence.md). Persistent origin records,
preapproved placement, explicit decision projection and one restart-triggered
follow-up now work together in the disposable fixture. M7 remains open:
general control, real unattended scheduling and recovery, real decision
resolution, native actions and the full multi-host matrix are not established.

## Held-turn checkpoint

ADRs 0053–0055 now exercise independently approved terminal stop, steer
and abort over an injected loopback mTLS profile, not installed services.
The restart matrix includes completed, failed, input-required and opted-out
completion. See [the scope and gates](roam-m7-evidence.md). General turn
control, decision answers and unattended operation remain separate work.

## Scoped approval checkpoint

[Physical trials](roam-m7-physical.md) now include held controls and both
preauthorized boolean choices over the isolated binding. ADRs 0056–0058
add bounded busy deferral and a custom held confirmation. No standing grant,
general pending discovery, general session control or production activation.
ADRs 0064–0065 allow only an exact, separately granted positive snapshot
while the original confirmation route remains live.

## Native delegation evidence — M7.6 read-only slice

The owner-only Mesh Overseer pane now separates recorded assignments and
notifications, roster-authorized links, and expiring remote observations.
Only the existing participation-checked navigation result supplies links.
A recorded destination session string is not a workspace address or evidence
of a current run. Uncertain dispatch warns against retry even when collapsed.
No new contract, export, execution or approval control.

Packaged Chromium seeded 52 attempts and 51 outcomes, including the same
session string across peers and a visible notification whose attempt was
outside its page. Verified separate first-50 warnings, exact delegation IDs,
no controls or links on records, navigation without a shared run, wrapping a
long assignment at phone width, clearing on simulated page hide and local
history without links after withdrawal. Adding a fake assignment link to the
scratch package failed the recorded-evidence clause. Both packaged cases and
plugin typecheck passed. The transport tree also passed build, typecheck,
lint, formatting, 910 workspace tests (4 skipped) and 33 browser tests.

This is not a live action panel. Further work includes authority-preserving
remote status and trusted controls under ADR 0046.

## M7.6 private history paging — ADR 0063

Private Overseer v7 now provides independent first/next navigation outside
recorded evidence. The 52-attempt/51-notice Chromium fixture reached 2/50,
2/1, 50/1 and 50/50 without turning records into links or actions. Owner
reads refused exchanged and invented tokens, and a Viewer with a real token.
A separate 51-attempt session exercised a valid second page, denied transfer
between two sessions of the same owner, and rejected old tokens after Apply
and restart. Removing the scope comparison failed the cross-session clause.
Pages do not pin history or prove current remote status. No public API change.

## M7.6 inline delivery — ADR 0069

Private Overseer v8 displays the recorded decision and delivery beside each
assignment without paging through notifications. The packaged desktop and
phone tests showed a superseded decision (`suppressed`) and its same-peer,
same-session retry (`failed`, follow-up `pending`) side by side. The original
decision was at notification 51, reported at revision 2 with one transition
from revision 1. Mutating selection to the visible notification page or to
peer and session alone failed the off-page and retry clauses respectively.
The lifecycle case verified the inline decision and delivery after Apply and
restart. No action, remote grant or extra worker demand was added.

## Known issue — deferred: recovery after Apply (ADR 0082)

Stock 1.12.0 remains suitable for the isolated observer and federation work.
It is not a verified execution host. Required plugin selection alone did
not keep a denied pending start closed through an operator facet change.
No further permutations of that plugin test can establish a host invariant.

**Owner decision: defer host changes.** Keep stock Roam and retain the
[reproduction](../docs/adr/0082-denied-recovery-apply.md). No runtime fork,
prototype or further investigation is planned now. This does not block
other isolated M7 work or waive the live execution gate. Revisit when Roam
changes worker admission or recovery, or before proposing live execution,
whichever comes first.

Acceptance checks when revisiting:

1. Persist the requirement independently of plugin presence. Refuse missing
   or incompatible policy before the pending pass, including after an upgrade.
2. Enforce admission in the host before every start. Keep a denied pending
   session closed across Apply, retries, loss, backoff and runner changes.
3. Fence new inputs and queued recovery separately on already-running
   workers. Preserve exact durable receipts and terminal stop semantics.
4. Re-run the failing control from ADR 0082 with positive authorization on
   an independent copy. Prove a new worker actually starts only when allowed.
5. Keep ordinary unmanaged sessions working. Evaluate maintenance cost and
   fleet compatibility under ADRs 0020 and 0035 before proposing deployment.
