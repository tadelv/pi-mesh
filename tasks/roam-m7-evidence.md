# M7 correlation evidence — before choosing a wire contract

Source trace only. This is **not** a claim of reboot, crash or remote acceptance.
Independent reviews of stock Roam 1.12.0 and Pi RPC produced the following
constraints. Paths in the first two columns are relative to the installed
`@earendil-works/pi-roam` and sibling `pi-durable/dist`, respectively.

| Observation | Roam and Durable evidence | Mesh RPC evidence (`packages/agent/src/`) |
| --- | --- | --- |
| Admission | `plugins/sessions/session-control.ts:60-74` namespaces the request by author and returns null after submit. `harness/submissions.js:171-180` deduplicates per conversation; even a previous unanswered request may return done. | `rpc.ts:554-567` correlates command IDs, `skills.ts:708-739` returns job, session and PID, not a turn ID. |
| Busy / idle | `harness/submissions.js:162-170` describes queuing; `plugins/sessions/contract.ts:144-166` has no submission identity in cached run state. A worker can retire between observations. | `jobs.ts:717-753` queue snapshot separates streaming from lifetime, private to owner. Steering can start a turn on idle. |
| Human decision | Server request rows (`dist/src/things/request-store.js`) identify requests, not a delegation attempt. | `decisions.ts:9-19` private job-bound handles, not durable decision history. |
| Settlement | `types.d.ts:502-532` queued, placed and done/unanswered; `harness/generation.js:1132-1146` several inputs can share an answer. `harness/run-ends.js` hooks are volatile. | `jobs.ts:468-483` volatile settlement revision can include abort. Durable JSONL can show an assistant stop reason but no proof of a delegation outcome. |
| Stop / crash | `harness/submissions.js:103-116` cannot withdraw placed input. `plugins/harness/contract.ts:303-308` plugin-authored queued input survives Stop. Interrupted generations can resume. | `jobs.ts:685-693,838-882` abort submission and process exit are not attempt outcomes. |

**Consequences.** Do not poll SessionControl for passive reads: acquiring it can
wake a worker. Do not equate settlement with completion. Keep pending automatic
continuations outside a stopped worker's plugin inbox, recheck authorization
at dispatch, and fence a stop before submitting. Acquire explicit attempt-bound
outcomes from the destination; unknown after a gap is an honest answer.

**Dogfood observation.** The Artemis receipt job `20314e1e-8d54-44ee-be16-848135690d54`
returned session `01a2bd45-b946-74fd-8416-b9ca9a58c025`. `session.steer` was
refused for lack of an active lease or verified paired origin. New transcript
events and working-tree changes confirmed activity independently. These did
not prove completion. No second steer or replacement job was issued.

## Isolated post-canary implementation — 9fe3d68

- Artemis `d8ab27f` ended with a final transcript response and an exact local
  commit. Phobos fetched it and retained the new deadline and independent
  broker guards in `f31713d`. Five Artemis mutations caught original grant,
  one-use reservation, generation, real loopback and broker-as-proof faults.
- Stock primary and secondary stayed available over two idle intervals after
  final withdrawal. The ordinary scope saw only its own listing sender; the
  signed roster had zero exports. Rebinding and surviving-broker maintenance
  also have focused regression tests. Mutating out scope or the pair guard
  failed scoped isolation or the primary-alone assertion respectively.
- Both packaged tests passed on Phobos, including Chromium, manual terminal
  Pi, two stock installations, accepted versus stopped/withdrawn placement,
  two return selections, single explicit reply, no automatic return, replay,
  withdrawal, re-export, reload and restart. These are isolated loopback mTLS
  tests, not post-change physical LAN evidence.
- Recursive build, typecheck, plugin typecheck, lint, formatting, 896 workspace
  tests and 33 Playwright cases passed on Phobos. Four real-Pi cases were
  skipped under isolated HOME/PATH. No live service or credential changes.

## Passive pane and origin records

- Artemis `bfff99a`, job `49ae2879-62de-4cf5-9b68-ad9fe8ca19bf`, session
  `01a2bd57-fc87-73ed-8292-13f6df132c21`: a final transcript answer and
  independently fetched commit existed while the process still lived and
  `process.list` returned no visible jobs. Neither the empty inventory nor
  the PID identified a turn. Phobos independently reran the three stock
  [store cases](roam-m71-verification.md) and merged through `6e3cc4d`.
- The packaged plugin test populated two conversation partitions via the
  trusted server API. The owner panel saw only the current main conversation's
  attempt, including after Apply and server restart. No export was resurrected.
  This is not a real remote execution result. The owner view shows the first
  50 records and labels overflow. No browser method creates or binds work.
- The stock two-host fixture checked a non-owner refusal, passive observation
  before any worker existed, a separate Chromium pane at desktop and phone
  widths, a real reported idle turn, no implicit sharing, and an explicitly
  shared snapshot over the distinct observer binding. The destination stayed
  asleep. 57 focused agent tests passed including M6/observer isolation. The
  pane has no run controls. Snapshots are manual; they are not an unattended
  delegation feed. Budget and failure history are not inferred from run state.

## ADR 0049: one-start proof, not remote execution

With Node 26 and stock Roam 1.12.0, copy `experiments/roam/start-fence.test.mjs`
and the sibling `fence-fixture/` into a temporary directory with stock
`node_modules` and run `node --test start-fence.test.mjs`. The harness loads the
fixture as a required test plugin, **not** from an optional user root. No
operator device policy was installed. Never install this fixture on a real Pi.

Two cases passed. Server-authored private workspace under a test project,
explicit ThisDevice/folder and scripted provider, resolved main, one real
worker with a scripted answer. Wrong principal denied before stop. Ordinary
runner stop and durable terminal stop independently denied a subsequent
start through the composed runner after retry and restart. Repeated terminal
stop succeeded. Scratch mutations removing permit consumption, peer match and
tombstone write failed respectively at `stock retry does not rearm the start
fence`, `different origin cannot stop`, and `slot survived restart`.

This tests post-answer exit, not a crash during an active tool or model call.
The local test controller supplies the grant. It proves neither remote
authorization nor exclusive input admission on a running worker; the stable
request ID is not a verified submission receipt. No evidence yet for live
plugin changes or mixed-host recovery.

### Worker admission follow-up

The second version of the disposable fixture bypasses no harness policy:
it uses the public `SessionHarness` registry and `OpenHarness.submit` that
stock `SessionControl.send` uses, retaining the ID the latter discards. A
server-only worker contract consumes one short-lived permit via a reverse
worker-only call checking the owning session, current worker incarnation,
attempt and conversation. The worker checks the actual Durable `input`
record's ID, request and conversation. The receipt carries the numeric ID
as decimal text within that session. An unrelated first attempt was refused,
the matching placement gave a verified ID, and a second placement failed.
Terminal stop checks the persisted conversation as well. Both exit cases
passed again. This is a fixed fixture input, not a generic execution route.
An admitted input can still be queued. No task outcome is inferred.

### Observer review

`7c6ae85` joins reports and links to the same final roster and exact endpoint.
The packaged two-server test passed. Independent scratch mutations failed at
cross-profile proof rejection, wrong broker epoch, reply single-use, reply
host mismatch and the exclusive ticket deadline. CLI tests cover missing M6,
invalid observer config, second-bind failure, cleanup and no advertisement.

## M7.4/5 — outbox to a disposable origin

Artemis job `38ac9f60-8121-48cd-8da1-7f82f5eae56b`, session
`01a2bd64-bd57-7032-9298-8aed14ec4d3a`, ended with an assistant stop and
commit `a586a33`. Phobos fetched the three owned paths, reviewed the store,
merged `fd243bc` and reran all eight stock cases. Removing the host epoch
or the single-recheck condition separately failed the named restart and
one-pre-submit-recheck clauses. Both packaged cases passed with the pane:
a decision at two revisions appeared once, survived restart, remained pending
and stayed invisible to the other conversation. The private snapshot is v5;
public navigation is still v1.

For the updated start-fence test copy `experiments/roam/mesh-plugin/` beside
`experiments/roam/fence-fixture/` in the scratch directory as well. A synthetic
verified input request now drives the actual Chord outbox, controller and a
fresh origin worker. Busy deferred outside the inbox; ready reserved and
rechecked before acquiring the worker. Stock Durable confirmed one submission
of a fixed notice. In a second run the test intentionally lost that receipt.
Both got a scripted answer; only the former recorded acceptance. The latter
stayed unknown. Neither could issue another placement after server restart.
This fixture supplies trusted eligibility and destination evidence, not a
live adapter. It does not prove a stop race during submit or autonomous remote
reconciliation. Neither the fixture nor the controller ships in the plugin.

After independent review, two competing placements now race the actual server
claim. The test checks the committed input's text and author, counts exactly
one input and answer after idle, matches their entry IDs to the settled Durable
record, and checks the outbox's accepted ID directly before and after restart.
A separate projection loses eligibility between observations. Scratch changes
to the submitted text, server claim consumption, stored submission ID and
second eligibility observation each failed their own clause. At `17279b1` the
Phobos workspace passed build, typecheck, lint, 899 tests (4 skipped) and 33
Chromium cases. Format initially flagged `continue.ts`; corrected and reran
`pnpm format:check` successfully. No live changes.

## ADR 0050 — local adapter before transport

`experiments/roam/destination.test.mjs` uses the same required test plugin as
`experiments/roam/start-fence.test.mjs`. Each disposable server has one
approved private workspace. Check the current parent, privacy, machine,
canonical folder, model and main before admission and again during the
incarnation-bound claim. Only a fixed destination-installed task is possible.
The two IDs and peer must all match; concurrent calls cannot consume the
same approval. Revoke at claim: real worker present but zero durable inputs.
Withdraw before dispatch: zero workers. Positive control: one expected input.
This deliberately calls the adapter directly, not the agent transport.

## ADR 0051 — destination outcome, no remote read yet

The scripted stock model calls the isolated main-only `report_attempt` tool.
An initial test produced a real failed tool result because a code-mode-only
tool was called directly. The projection correctly stayed unknown. The test
now explicitly enables only direct model calls. The controller resolves the
placement receipt first, retaining that same worker route long enough to check
its settled input/answer IDs, the single successful report call and matching
result. Only a fixed projection is retained in Chord. A passive read after
server restart returned the same decision ID without starting a worker.

Ten isolated stock cases passed: both continuation exit modes; allowed,
revoked and withdrawn destination; decision-like words and completion-like
words alone, two conflicting calls (all three withheld); a completion call;
a failure call despite success-like answer text. A reported success remains
a claim to verify against artifacts. No real model, second decision, remote
read, approval or live rollout is inferred.

## ADR 0053 — isolated local terminal stop

The fixture durably binds the accepted delegation and submission to the
existing one-attempt slot before releasing a receipt. A separate volatile
stop grant is checked by generation inside the transaction. An admitted
worker held a pending scripted tool, confirmed by its own signal and the
server's busy report. A second case settled before stop. In both, placement
and read access alone failed; wrong caller, wrong tuple fields and a grant
withdrawn and replaced before execution failed. Confirmed exit, idempotent
stop, no post-stop report release or recovery worker. The third case forced
runner stop failure with a live worker: the durable fence existed but exit
was not confirmed. A new explicit operator action discarded its response;
passive recovery after restart found the tombstone without reissuing work.

22 stock cases passed. Scratch mutations dropping the generation check,
active tool signal and distinction between fenced and exited failed the
corresponding named clauses. These calls use the isolated local adapter;
no remote stop, general-purpose authorization or recovery of volatile grants
is implied.

## ADR 0054 — held-turn steering and abort

On a real active scripted tool, placement, read and stop grants did not allow
turn control. The requested operation, caller, tuple, original route, active
submission and current approval must match. A replacement grant and revocation
inside the last callback each refused control. Steer placed a second input
on the same run and both submissions named the same answer; abort settled the
original as unanswered/aborted with no additional input or queued work. Both
kept the same worker. An idle attempt refused fresh controls. A separate
server restart **during** the held tool lost its active route, reported no
outcome, and admitted no replacement worker. Independent review also changed
terminal stop to consume one grant; an authorized duplicate needs a new one.
This is a held-turn test only, not a way to control an arbitrary session.

## ADR 0055 — injected actions and outcome matrix

`5d1aa12` and the expanded `experiments/roam/delegation.test.mjs` use real
loopback mTLS and disposable stock workers. All three control adapters refused
read-only authority and a changed submission while the tool remained held.
Each independently approved command returned its exact tuple and verified
state. Only terminal stop removed the worker. Separate transport tests check
cross-profile refusals, opt-in, execution gate, replay and malformed results.
Unknown action results must not cause another dispatch.

After both Roam servers restarted, each explicit `completed`, `failed` and
`input-required` transition produced one fixed local notice and one verified
origin submission. A second origin restart did not repeat delivery. An
opted-out completion remained notification-only, with zero origin starts.
This still uses an explicit controller invocation, not a background scheduler.

32 isolated cases passed. Additional scratch mutations removed final
revocation checking, allowed release after terminal stop and treated text as
completion. Each failed its named assertion. Agent tree `5d1aa12`: recursive
build, typecheck, lint, formatting, 909 workspace tests passed (4 skipped),
33 browser tests, plugin typecheck and both packaged cases passed. No live
installation or production control route was enabled.

## ADR 0056 — bounded controller watch

33 stock cases passed. The controller now opens a fresh store scope on each
pass. One overlapping signal was refused per trial. Each automatic outcome
encountered an injected busy observation before admission, then a real idle
origin and one verified follow-up without another controller invocation.
The busy observation is synthetic, not a simultaneous user turn. Opt-out
finished in one pass without wake. Withdrawal stopped at the first refusal.
A separate cancellation test interrupted eligibility before reservation.
Neither an ambiguous read nor a lost delivery receipt is a retry signal.

## ADR 0057 — held confirmation, local controller only

39 stock cases passed. A scripted main tool blocked on a fresh opaque handle.
Both boolean choices were tested independently; two concurrent submissions
of the authorized choice yielded one confirmed receipt. The committed call,
result, marker, fixed input, transcript order and settlement were checked.
Wrong caller, tuple, handle, type, value and unrelated grants left the same
request pending. Expiry, abort, terminal stop and Roam restart retired it.
The receipt records attribution, not the choice. This is a disposable custom
tool, not a production Pi permission prompt or a remote decision method.

Independent review found a grant installation race and incomplete transcript
checks. Scratch mutations bypassing the grant epoch, changing the original
input, reversing the boolean marker or breaking the expected transcript
sequence all failed their named assertions. Review also distinguishes
reservation from application: withdrawal cannot recall a dispatched answer.

## ADR 0059 — clean cold destination process replacement

The test parent waits for a successful controller exit before starting each
new Node process. The writer admitted one real scripted worker and committed
an explicit decision. Each reader reopened the same data and plugin paths,
not the new server's empty home, without provisioning another workspace. It
had no placement callback, a closed execution gate and no inherited grants.
New loopback agents used fresh trial credentials and the same pinned IDs.
The parent compared the exact original decision ID, revision and tuple with
the recovered result; the reader did not receive the expected projection.

Read denied before fresh authorization, after withdrawal, with a mismatched
submission, with a changed provider, and in a separate stopped-store case.
Two authorized reads agreed. Replacing a grant invalidated pending release.
Zero successful worker starts in each reader through shutdown. Scratch
mutations restoring permission and ignoring the terminal fence each failed
their named refusal assertions. All 44 isolated cases passed.

This was orderly shutdown, not power loss, live credential recovery or a
cold origin dispatcher. The first test harness left its mesh listener open;
its timeout was not counted. Closing the listener before preserving the
Roam store allowed a clean exit and independent reopen.

## ADR 0060 — both controllers cold, accepted and lost receipts

46 isolated cases passed. In each paired case three separate sequential
processes hosted both controllers on loopback. The seed placed the task once,
recorded its binding and stopped both servers. The parent passed neither the
acceptance nor expected outcome into the next generation. A fresh reader
reconstructed the tuple from Chord, refused an ungranted read, then used new
explicit authority and mTLS to retrieve the exact decision. Changed origin
conversation, provider and folder were rejected.

One origin worker placed the fixed notice. Its committed author, text,
submission, request, single input and answer were verified outside the
dispatcher's error handler. Dropping the receipt after settlement produced
`unknown`; the positive control produced `accepted`. Each survived the third
process intact with the same notice ID, no handoff calls and zero admissions
on either host. Mutations bypassing origin matching and skipping settlement
audit failed the respective clauses. This was clean shutdown, not a crash
or a nine-hour disconnect.

### Nine-hour cold interval — passed on Phobos

`ADR 0060 both controllers cold: accepted receipt` passed once, with zero
failures or skips and exit status 0. The independent witness and the origin
controller checked the final log and exit file. The staged `cold.test.mjs`,
`fence-fixture/cold-pair.mjs` and `test-delegation.sh` match `e84e130` byte
for byte. This was the full run, not the shortened smoke test.

| Observation | Result |
| --- | --- |
| Cold interval began after seed PID 47789 exited | 2026-12-28 17:27:38.053 UTC |
| Recovery began | 2026-12-29 02:27:38.069 UTC |
| Monotonic elapsed | 32,400,009 ms |
| Wall-clock elapsed | 32,400,016 ms |

Both clocks exceeded 32,400,000 ms. After a fresh read grant, the origin
recovered the original decision, placed one fixed notice and verified its
single committed input and answer. The destination worker did not restart.
A third process found the same accepted notice with zero handoff calls and
zero worker starts on either side.

This was a clean shutdown of **both controllers on one Mac**, using two
private stores and loopback mTLS. It was not a nine-hour LAN partition, a
worker left alive with a blocker, a lost-receipt trial or a test of the later
packaged pane. See [separate two-Mac trials](roam-m7-physical.md). Logs:
`/tmp/m6x.lzrIUS/night60/overnight.log` and `/tmp/m6x.lzrIUS/night60/overnight.exit`.

## ADR 0061 — remote snapshot advisories

The new observer read requests v2. Legacy reads retain the exact v1 shape;
legacy publishers remain visible without elapsed warnings. A real intercom
case caught the local wire key allowlist rejecting `observedAt`. The agent
now validates the optional sibling, with plugin publication defaulting to v1
until the operator opts in. No duplicate publication or new control grant.

The packaged observer verified an actual owner timestamp and carried two
synthetic busy rows through the pinned transport and private projection:
only long for one, only stale for the other. The source worker stayed asleep.
Unit tests checked ±24 h skew, threshold equality and +1 ms, invalid timing,
legacy negotiation, expiry, generation and failure boundaries. Substituting
receiver time and allowing fallback on denial each failed a named clause.
Both packaged cases and the expanded observer case passed. This is not a
physical clock-skew experiment or evidence of live budget/failure tracking.

## ADR 0062 — worker-local demand, not a budget projection

A scratch paired root with and without a `SessionSpend` self-reference
retired under the 500 ms idle setting. The committed paired case adds a live
watch, checks the matching main conversation inside the worker, compares
actual host activity during the probe and verifies natural retirement and no
restart. Forcing a `WorkerBusy` contribution for the watch alone failed
`idle retirement with subscription=true`. All 47 ordinary isolated cases
passed, not including the separate overnight wait. No amounts were published;
this is not evidence about the effect of worker-to-server reporting.

## ADR 0066 — select an off-page attempt, not a session

In one real disposable origin, 52 synthetic sibling bindings and transitions
preceded an actual mTLS decision from the same destination peer and session,
with distinct submission IDs. Only the exact selected attempt was observed.
After both servers restarted the selected notification reached a real worker
once, despite a controlled busy pass and caller reuse of the input object.
After another restart no delivery repeated. The 52 sibling notifications were
unchanged. Separate store cases withheld an authentic-but-unselected sibling
projection before mutation, a stale decision, a superseded attempt and an
opt-out; revision 3 resolved the existing revision 2 transition.

A scratch session-only matcher failed `valid sibling cannot be substituted`;
selecting the first visible notification failed `current transition must be
selected independently of the first notification page`. This proves scoped
selection against sibling history, not simultaneous execution of multiple
real submissions in a single destination worker or a general scheduler.

## ADR 0056 — real busy to stopped

One stock scripted `hold_test` origin with the exact active submission and a
busy main deferred a separate synthetic completion. At the first completed
watch pass the exact notification was still pending outside the worker, with
no placement callback. Independently authorized abort verified the original
unanswered input and empty inbox; its durable slot remained reserved. Only
then did a separate terminal grant seal the slot and confirm exit. The same
watch observed `busy → stopped`, suppressed the same request and did not
reopen it or start another worker after restart. Removing the stopped check
failed `stop suppresses the same request without dropping or replacing it`.
This does not turn the controlled busy-to-ready test into a real one.

## ADR 0067 — interrupted automatic startup

The seed controller exited abruptly during a live held tool in a disposable
stock 1.12.0 worker. Its exact placed submission and busy main were checked
before exit, and the worker disappeared before copying. The persisted agents
row had `busy=1`, `pending=1`. Two independent copies received no user input,
retry or worker request from the test. On the enforcing copy stock startup
attempted the original session, reported `No fresh attempt permit`, produced
zero observed worker forks through shutdown and left the row unchanged.
The inert same-name control actually forked the expected worker PID and a
new incarnation reported on the original main. This measures a start, not
successful execution or safe resumption of an interrupted external action.

Staging the inert facet in the protected copy failed the automatic-start
refusal clause. Disabling process observation failed the positive-control
fork assertion. The ordinary isolated suite passed 52 cases. No OS policy,
production store, live plugin, broken-load transition or Apply was exercised.

## ADR 0068 — real busy to ready

On the sole-writer scripted origin, one worker held the original submission.
An independently seeded completion became pending outside its inbox. After
the original tool finished normally, the same watcher saw actual `busy`,
`idle`, `idle` across its deferral and both eligibility checks. The fixed
notice on that same worker had a different verified submission and distinct
input/answer entries. No new start or delivery after restart. A separate
post-reservation refusal left one original input, zero queued inputs and
`unknown` without retry. This is not a shared-worker atomic idle gate.

Review narrowed the special grant to the initial `hold_test`, excluded
steering, checked denied queues and added ordinary-task negative controls.
Scratch changes admitting ordinary tasks, ignoring the separate grant and
reusing the answer ID failed their named clauses. The new queue count first
broke two older exact audit comparisons; both now require zero explicitly.

## ADR 0067 — broken required facet

A third copy of the interrupted store with a required server facet throwing
at initialization failed boot with `RequiredFailed` for `mesh.fence-fixture`
and the injected cause. The same independent fork probe saw zero worker
forks through startup rejection and the pending row was unchanged. Removing
the throw failed the named startup rejection. This covers that specific
load failure only: a valid inert facet still permits automatic recovery.

## Retained route after worker loss

The interrupted-store suite also holds a real `Placement` reference across
loss of the exact scripted worker. The child captured from Node's spawn
channel must match the runner PID and stock worker entry before termination.
The original turn is active with a durable busy/pending main and an exact
accepted delegation/submission. No call to retry or demand a replacement.
Both resolutions (link loss and recovery after the one-second backoff) fail
for that session with `No fresh attempt permit`. Only the original worker
forked. The pending main and binding remain unchanged; loss is not a report.
Substituting an unrelated failure tripped the spent-permit assertion. This
is not proof of OS-level enforcement or safe replay of interrupted tools.

## ADR 0056 — cancellation at final release

A direct, single-pass `reconcile` test cancelled after Chord committed its
final reservation check but before the call returned. It observed **one**
placement callback instead of zero: only the outer watch guarded release.
The shared reconciler now checks activity immediately before each observation
and handoff. The checked reservation stays `unknown` with zero dispatches
across restart; cancellation before reservation still leaves it pending.
Conversely the real failure-notice case cancels after Durable placement and
still records the exact accepted receipt. All 56 isolated cases passed.

The preceding tree passed recursive build, typecheck, lint, formatting,
33 browser tests, plugin typecheck and both packaged cases. During concurrent
fixture runs two agent tests failed (`jobs.test.ts` disconnected before the
handler started; `spawner.test.ts` prompt stderr not yet observed). A separate
workspace run passed 914 tests with four real-Pi skips. The isolated rerun
does not show that the timing failures are fixed.

## Workspace gates after the cancellation fix

`b1d506f` replaces the disconnect timer with an actual spawned job, client
disconnect and server-side close before releasing the handler. Prompt echo
now waits for stderr independently of stdout. A scratch 100 ms delay before
spawn and 150 ms delay on stderr passed; acknowledging disconnected output
and echoing the wrong prompt each failed its own clause. No runtime change.
Recursive build, typecheck, lint, formatting, 914 workspace tests and all
33 browser cases passed together in the isolated gate run (four real-Pi
cases skipped). The separate 56-case stock run included the cancellation fix.

## ADR 0070 — event-driven busy-to-idle handoff

The ADR 0068 cases now bind a real `roam.delegate` receipt from a second
scripted server over loopback mTLS. The destination commits an explicit
completion and restarts. A separately granted observation verifies the
binding and outcome while the original local worker holds its tool. The
first reconciliation leaves a pending notice outside the inbox. A new
passive `AgentKind.conversations` watch must attach at busy before the
operator finishes the tool. There is no periodic reconciliation during the
wait. A stock idle frame **and** independent original settlement permit
one new pass, including fresh outcome, eligibility and release checks.

- One origin worker, two distinct verified input/answer pairs, one accepted
  notice. No destination wake or second delivery after restart.
- Refusing the final one-use notice grant still leaves one original input,
  an empty inbox and `unknown`. A lost read grant instead yields `-32004`
  before reservation. Cancellation and lost read permission both preserve
  the pending notice with zero handoffs, including across restart.
- Suppressing the actual idle frame in a scratch copy left one pass, zero
  handoffs and the same pending notice despite real settlement, then failed
  the named stock-frame clause. Frame-level controls cover idle at attach,
  unrelated changes, closure, failure, retirement and a lost main.

This reacts to **local readiness for a known result**. It does not discover
new remote outcomes. The initial trigger and grants remain explicit, and the
one-writer fixture still excludes other inputs and changes of policy.

## ADR 0071 — passive destination report observation

An isolated server-local Chord live query tracks the single committed report
and terminal fence. Its initial value covers a commit between the authorized
absence check and watch attachment. Only a fresh exact read can release a
result. The test pauses publication after real worker settlement, not inside
a transaction. The first experiment exposed a required Chord private query
argument schema; a separate race control exposed premature release of the
fixture barrier. The corrected race requires `absent` before it commits.

All 68 isolated cases passed. Publication before, during and after attachment
released the exact recorded decision. Replacement grant, stop, cancellation
and deadline released nothing; the observer detached. Disabling only the
live frame handler failed `committed report must wake the pre-publication
observer` while the already-committed restart case passed. This is not a
remote signal or an automatic continuation.

## ADR 0072 — bounded remote signal to verified local handoff

The optional wait uses a single authenticated A2A request. No incoming
callback port or repeated snapshot poll. On two disposable Roam servers
with a real mTLS **loopback** binding, the origin starts the wait before a
scripted completion is published. A concurrent ordinary snapshot still
returns `-32004`. Before publication there are zero reconciliation passes,
zero outcome reads by the watcher and no notice. The fixture then releases
the destination publication barrier, not the origin controller.

The committed projection wakes the observer once. Its verified response
triggers fresh exact reads, **not** an outbox write from the hint. The real
busy origin waits for its own stock idle report and independent settlement,
then accepts one fixed follow-up. Restart causes no duplicate. Revoking the
read grant after the hint but before the fresh read instead causes a single
refusal with no notice, worker claim or handoff. No automatic rearm.

Agent tests cover the independent profile and grant, replay, invalid input
and result, overlap, disconnect, shutdown, deadline, and a credential change
while the read is in flight. Review reproduced a late success when the
synchronous grant callback itself crossed the deadline; the post-callback
check now rejects it. Scratch mutations bypassing the grant, disconnect
handler, 2500 ms bound or final pairing check failed by name. Workspace
build, typecheck, lint, formatting, 920 unit cases and 33 browser cases passed;
four real-Pi cases skipped. All 70 isolated stock cases passed. No production
service or CLI activation.

The attempted Artemis implementation assignment was refused with `-32104`
(maximum concurrent jobs). No retry, job termination or capacity change. The
implementation and tests ran locally on Phobos. An empty visible inventory
was not evidence of unused execution capacity.

## ADR 0051 — competing decisions in one settled submission

The original worker now witnesses two distinct successful report tool results
on the exact settled submission. Two input requests, an input request followed
by completion, and failure followed by completion all yield **no projection**.
The witness stays in the test fixture; it is not an outcome or a remote API.
A scratch last-declaration-wins mutation failed both new cases at `only a
single explicit report is actionable`; a single valid completion still passed.
All 72 isolated cases passed. Positive repeated revisions still require
independently authorized, independently settled evidence under a new ADR.

## ADR 0073 — local settlement review is not an outcome

Two ordinary text answers (including apparent success) left outcome reads
empty but produced a separate authorized review marker. The original worker
verified the Durable request, conversation, single input, matching answer,
empty queue, normal text-only termination and absence of tools. Competing
reports, a normal reported outcome, lost authority and a changed main at the
publication barrier produced no review. Roam restart preserved the correct
review without another worker start; a durable stop blocked it.

Review found two gaps: checking main only before the publication window,
and a report overtaking an outstanding review. Added a passive main watch
and target recheck, and invalidation inside the report write transaction.
The latter test injects a synthetic conflicting server report, not another
model result. Five scratch mutations failed by name: omitted stop check,
replacement grant acceptance, skipped original authorization, missing report
invalidation and skipped target recheck. This proof assumes the isolated
sole writer and immutable main; a folded watch is not cross-plugin locking.

## ADR 0074 — separately authorized passive review

In the isolated stock fixture an apparent success in free text did not
produce a report. A denied `roam.outcome` did not call `roam.review`.
The latter required its own grant and returned only the accepted tuple and
`needs-review` over loopback mTLS. The outcome verifier rejected it. An
incorrect submission, grant replacement during release, withdrawal and stop
were unavailable. Roam restart preserved the observation without a second
worker. A scratch release-check bypass failed `review must recheck the
independent grant`. Build, typecheck, lint, formatting, 921 workspace cases
and 33 browser cases passed, with four real-Pi cases skipped.

## ADR 0075 — private historical review

The isolated controller persisted a released mTLS review on its exact
origin binding. A refusal and a grant lost before release left history
empty. Duplicate reads were idempotent. Explicit withdrawal, terminal stop
and an origin restart preserved only the previous observation: no further
remote call, origin worker, delivery or outbox notification. The standalone
store proof covered both origin IDs, supersession, same-session retry,
job refusal, invalid data and outcomes arriving before, after or concurrently.
Scratch mutations bypassing the binding and retaining review over a newer
outcome failed the corresponding assertions.

The packaged Chromium fixture seeded 53 attempts, one review marker and 51
notifications. Exactly one desktop and phone summary identified previously
observed review, with no follow-up, controls or link. Pages remained
independent. Both packaged cases passed, including the manual terminal path
and reload/removal lifecycle. This is separate from the two-Mac trial.

## ADR 0076 — two independently settled submissions

One isolated destination worker and a notification-only origin. The first
scripted request was published and recorded before the independent local
operator offered a one-use fixed status step. No answer, permission choice
or peer prompt entered that step. Two distinct accepted input/answer pairs
and tool results produced decision A → decision B, or decision A → declared
completion. Real loopback mTLS reads retained the original submission ID.
The private origin recorded exactly two distinct notices and no worker
starts. Restart and replay added no third notice. The first in-flight
projection lost release authority at the second commit.

Review identified a truthy asynchronous authorization and an unbounded wait
inside the progress operation. Require literal `true` and a two-second
window including settlement. Wrong decision, asynchronous or denied grant
left one actual input. Competing declarations and withdrawal before commit
left two inputs but only revision 1. Replaying a spent claim was refused.
A separate held second turn outlived observer expiry and required its own
terminal stop. The test samples queue state; it cannot exclude a transient
queue promotion. Scratch changes accepting a promise, ignoring the decision,
removing the final grant check or matching the second answer to the first
failed the revision-2 assertion. No support for general multi-writer sessions,
real decision resolution or automatic execution of a later step.
All 87 isolated stock cases passed, including nine ADR 0076 cases.

## ADR 0077 — unrelated worker Apply, then loss

The disposable server detected a new optional directory as `set: true`,
not a dirty existing plugin. The exact held worker's rollout was `reloaded`
with only `mesh.inert-apply` added, no changed or removed plugins. PID,
incarnation, active submission, accepted binding and durable busy row were
unchanged. After terminating that exact worker, the retained route produced
the expected spent-permit refusal immediately and after stock backoff.
No replacement fork through shutdown and no outcome. The original no-Apply
control also passed. A server-only mutation failed `the exact held worker
must actually reload`; a different denial failed `automatic recovery hit
the spent permit`. This does not cover an Apply of the fence itself or
promise continuous enforcement during rollout.

## ADR 0078 — interrupted private copies under simulated admin policy

`test-delegation.sh --policy` on Phobos passed the baseline and seven
additional copies. The stock test server compiled each private admin file.
Its switch projection identified both the fence and federation as explicit
admin requirements, not tested plugins. An owner-off preference did not
remove the fence. The real enforcing copy refused the exact interrupted
session, preserved the busy row and original acceptance, and forked no
worker through shutdown. The inert same-name operator copy, under the same
policy, actually forked the worker and changed its incarnation.

A missing fence with an owner copy failed `RequiredRefused` for that admin
file with owner roots both disabled and enabled. A throwing operator facet
failed `RequiredFailed` with the injected cause. The ordinary and shared
owner probes appeared only in the enabled control. Stock source staging
refused the local fixture under `allowSources: []` and staged the same kind
of repository with an exact folder allowance while owner roots stayed off;
the test discarded it without publishing. Removing explicit requiredness,
opening the source allowance or opening the owner roots each failed its
named policy assertion. The test trusts the user as the administrator and
uses a synthetic model. It does not test OS permissions or prove that a
valid named operator artifact enforces the intended policy.

## M7.6 — recorded attention without live inference

The owner pane summarizes only the visible page of authorized attempts.
Packaged Chromium checked five input requests including a superseded one,
one historical review and three unconfirmed deliveries (uncertain dispatch,
reserved and unknown). The same page showed the exact decision IDs and
suppressed, notification-only, accepted-input-only and do-not-retry labels
without opening the assignments. The next attempt page showed zero in all
three categories, independently of notification paging. Phone width, hidden
page clearing and withdrawal behavior remained covered. Excluding reserved
follow-ups failed the specific unconfirmed delivery count assertion. No
new query, action, permission, browser write or remote observation.

## ADR 0079 — worker-originated session total

Two fresh workers watched stock SessionSpend through actual scripted answers.
Only the worker whose server installed an independent sink returned a total.
Its main had a known last answer. The faux provider's actual total was zero;
that is not a price accuracy or budget warning test. The sink received just
the summed session number. The four worker activity counts matched the
watch-only fixture during the blocked reverse call and after delivery. Both
workers retired naturally and restart produced no replay or new worker.

A separate trial released the original worker demand **without** unblocking
the server sink. That worker also retired at its natural idle setting; only
then did the fixture release the callback. Injecting an amount and forcing
worker busy during delivery each failed the corresponding named assertion.
This does not authorize exporting totals from live sessions, allocating them
to an attempt or drawing a budget conclusion. The pane still reports no data.

## ADR 0080 — local recording time

Stock store tests edited only the separate time table in a disposable
SQLite database, reopening between fixtures. A future review time survived
a duplicate but yielded to an outcome despite apparent clock rollback. A
missing time stayed absent on a duplicate; a higher revision of the same
decision stamped new evidence without a second notification. A timestamp
from a different revision was hidden. Removing the revision match failed
that exact assertion. Packaged Chromium checked UTC time on the original,
retry and review card, not on uncertain dispatch. No remote refresh.

### ADR 0079 independent review follow-up

The worker now reports attempted publication independently of acceptance.
Opt-out made zero attempts. A synthetic challenge during a blocked sink and
after a throwing sink was refused without another observed-data send. The
blocked retirement test captured the exact stock child, saw it live, then
observed the idle grace, exit 0 without signal and no failed runner state.
The task behavior is identical after decoding opt-in. Distinct nonzero
synthetic amounts test only arithmetic, including a non-main conversation;
unknown main answer, invalid amount and overflow fail closed. Removing
one-use consumption failed the blocked challenge. Dropping a conversation
failed the summation assertion. The actual provider still charges zero.

## ADR 0081 — checked decision then completion

Four loopback mTLS cases verified two receipts, loss of either receipt and
wrong second permission. Unknown first delivery withheld destination progress;
unknown second delivery left two real inputs but only the first accepted ID.
Wrong permission left one input. Replay and restart never dispatched again.
The ordinary continuation refused a second notice. The first checked offer
had no prestarted origin. The decision fixture independently verifies plain
answers and exact ordered entries, without granting report-tool access.

The first full run caught a regression: the held busy-origin script has a
tool-call assistant message as well as two final answers. Requiring exactly
two assistant messages broke both actual busy handoffs. The fixture now
checks three there, two for the plain decision script. All 96 cases passed.
Mutating approval, one-use consumption, accepted submission ID and ordered
entries each failed the corresponding assertion. See the [two-host trials](roam-m7-physical.md#adr-0081--two-automatic-notices-on-one-original-worker), including missed deadlines.

## ADR 0082 — Apply alone can revisit a denied start

**No-go for live execution on stock 1.12.0.** The opt-in `--policy` test
now checks nine simulated admin scenarios. Two copies of the interrupted
private data started with an exact spent-permit refusal and zero worker
forks. On each, stock Apply reported only the required test server facet
changed, with neither a failed facet nor a stopped rollout. The explicit
admin requirement and owner exclusion were unchanged.

- A replacement still enforcing the fence refused the same session with
  its distinct error. No worker forked through teardown.
- An inert replacement bearing the same required name caused one stock
  worker fork and a new reporting incarnation on the same main. The
  original accepted delegation and submission were unchanged. There was no
  new worker request, grant, input, server restart or operator retry.

Forcing both replacements to enforce failed the new-incarnation assertion;
forcing both inert failed the second-refusal assertion. This is a new
start-pass observation, not proof of a repeated tool effect. Only the
simulated operator's disposable test code changed, not a locked owner
preference, system policy or live plugin. No change to production authority.

## ADR 0083 — staggered expiry on the phone-width pane

Before the fix, expiration of the earliest report discarded the whole
remote list. Packaged Chromium reproduced the failure at “shorter snapshot
expires without dropping its still-fresh sibling”. Two additional actual
disposable sessions on one host each opted in and shared; the test only
increased their reported ages to exercise two separate deadlines before the
next refresh. Both sleeping worker states were initially visible. First one,
then both, showed expiry without worker or run details. Neither started a
worker. The inventory check accounts for exactly the sessions the setup
created. No new remote visibility or automatic publication.

## ADR 0084 — opt-in updates from the visible owner pane

Real Chromium owner action, packaged plugin, loopback pinned observer mTLS.
The report cache received two fresh source observations five seconds apart.
Stop and simulated hide each prevented the next send; returning did not
rearm. The other owner could see the fresh session report. Actual browser
layout change can remount the pane, which correctly ends sharing. The test
clicks in a settled desktop pane before moving to phone width. Simulated
discovery was refreshed after the timer tests, not given a longer TTL.

Two real exports with the same title stayed asleep. Viewer, wrong main,
cross-session token, duplicate concurrent pulse and withdrawal followed by
re-export failed. A fresh window ended at 12 publications. Removing the
main check and token consumption failed the corresponding named assertions.
This tests count and cancellation, not minute-long delivery or background
publication. Both packaged tests and plugin typecheck passed.

## ADR 0085 — Unattended single intent

`intent.test.mjs` stages both ends before calling `start`. Real test servers,
packaged owner evidence and a pinned mTLS listener verify all three outcome
kinds, opt-out, same-instance and independent coordinator races, lost receipt,
cancellation during placement, denied reads, permission loss and restart.
An in-flight cancellation retained the binding without observing it. Lost
acceptance retained uncertainty, never launching a second placement.

Review found that recording uncertainty alone could admit a superseded
original. Private store v6 now checks branch activity inside the dispatch
claim transaction. Staging a retry before the original starts leaves the
original recorded, with zero requests. Removing this check or the execution
check violated the ineligible-intent assertion. Removing observation or
continuation permission checks yielded `accepted` instead of `bound` or
`not-reserved`. The 111-case ordinary suite passed before the additional
short-budget case. See also the [two physical runs](roam-m7-physical.md#adr-0085--one-start-on-each-mac).
The 16 focused cases passed including a 3 s budget with the real destination withholding its receipt for 4 s: uncertain, no observation and no replay.

## ADR 0086 — Native owner start decision

Eight authenticated client cases: yes, no, decline, cancel, expiry, loss of
privacy, server replacement and execution permission denied. A Viewer could
not answer. Duplicate and expired answers rejected; a valid answer after
restart did not revive the watcher. All non-affirmative or ineligible cases
made zero requests with zero starts. Reversing the affirmative text check
failed “only a current exact owner start decision admits dispatch”. The first
probe incorrectly called `get` on a plain cancellation context, so even yes
failed; the corrected watch runs under the actual server root. An unanswered
browser probe expired without execution.

With `ROAM_MODULES` and `CHROMIUM_BIN` set, run
`bash experiments/roam/test-delegation.sh --inbox` for the separate
Chromium test. It passed, as did [the physical trial](roam-m7-physical.md#adr-0086--native-owner-inbox-on-phobos-assignment-on-artemis).
This tests a real owner answer path for a fixed isolated **start**, not
standing approval, a real model or an answer to a later worker question.

## ADR 0087 — Native terminal control after completion

Six focused owner-client cases, plus the separate `--inbox` Chromium path
and [two-Mac proof](roam-m7-physical.md#adr-0087--separate-native-start-and-terminal-stop).
An incorrect submission could not raise a question. An answer for start
could not answer the stop form. Keeping the worker, withdrawing local control
or advancing the same outcome to a newer revision prevented a send. Remote
revocation preserved the original PID. A lost receipt left the origin unsure
even though the independent destination observed exit. No second stop.
Removing the revision check, removing the final local permission check or
inverting the stop choice each failed the dedicated stop assertion with
`exit-confirmed` rather than `denied`.

## ADR 0088 — Destination worker raises a stock permission

`permission.test.mjs`: six focused cases passed including expiry after
45 seconds. Both native boolean answers also passed in the `--inbox`
Chromium run alongside start → stop. No extra input. The original owner
must approve the invocation **and** the destination must still permit
publication. No, decline, withdrawal, changed privacy at the publication
barrier and actual expiry left the exact accepted slot without a report.

The first positive exposed a duration variable shadowing Roam's `until`;
rename restored the owner read. Independent review added the authenticated
request/attempt/main/tool-call join and final synchronous guard. Removing
the responder or tool-call comparison failed the wrong-person or substituted
invocation clause. With the hook disabled, the executor independently
refused; disabling that check too failed “unhooked executor cannot declare
completion”. The initial expiry test hit the 30 s simulated discovery TTL.
The corrected test separately requires stock `expired`, durable `absent`,
and rejection of stale discovery, without extending either deadline.

[Physical evidence](roam-m7-physical.md#adr-0088--native-worker-permission-on-the-destination).
Final gate: 132 ordinary cases, 3 Chromium Inbox cases and workspace build, typecheck, lint, formatting, unit and browser gates all passed after the fixture readiness fix. Four credential-dependent Pi cases skipped in the isolated workspace.

## ADR 0089 — Isolated inference checks

`node --test experiments/roam/inference-codec.test.mjs`: 27 tests. With
`ROAM_MODULES` set, `bash experiments/roam/test-inference.sh text` and
`bash experiments/roam/test-inference.sh declare` use a local stub, not a
model. Optional second argument for `declare`: `input`, `other`, `extra`,
`redirect`, `oversize` or `settlement`. All eight stock offline runs passed.
Unrelated input sent nothing; refused first responses released no tool;
a refused settlement retained one prior declaration but no positive answer.
The stub requires exact constant-built payloads without credentials. Checks
also reject mismatched results, a missing success flag, wrong main and a
consumed grant. An early offline plugin load used a registry outside its
object scope; the corrected contribution loads and serves both scenarios.
Strict standalone typecheck, scoped lint and formatting passed.

## ADR 0090 — Delegated declaration and positive settlement

After building the agent, run `bash experiments/roam/test-inference.sh delegate`
with `ROAM_MODULES`. A fresh listener uses pinned mTLS; only inference is
stubbed. Also run `delegate settlement` (valid declaration followed by an
invalid final response) and `delegate witness` (positive transcript, missing
publication witness). All three passed. A failed submission cannot be
audited as if answered: verify the original successful tool result and final
error from the authenticated conversation instead. Neither negative produced
a readable outcome. The [real-model proof](roam-m7-physical.md#adr-0090--real-delegated-inference-phobos--artemis)
used a separate isolated operator controller.

## ADR 0091 — Scheduled sample

`bash experiments/roam/test-inference.sh delegate scheduled` and the variants
`scheduled-late`, `scheduled-passive`, `scheduled-revoked` each ran a real
18-second window with a stub only for inference. One delivery vs none for
all three controls. First read no earlier than 18 seconds; 3/1/1/0 reads,
no waits, one dispatch each. Release late publication after the sample;
confirm the real declaration ultimately published. Reopening the intent
cannot recover it or repeat dispatch. The ordinary stock delegation suite
passed 132/132 before the scheduled option was introduced.

At `07627ff` build, typecheck, lint, formatting, 921 workspace tests and 33
browser tests passed; four real-Pi cases skipped in the isolated environment.
Removing the publication witness gate failed “an isolated declaration requires
settlement and independent witnesses”. Sampling at 200 ms instead of 18 s
failed “no early read”. The later idle-grace-only change is covered by the
[disconnected origin trial](roam-m7-physical.md#adr-0090--disconnected-origin-real-decision-worker-still-alive).
