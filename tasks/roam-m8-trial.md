# M8 — Daily-driver trial record

**Evaluation closed 2026-12-29: do not cut over.** [Final evidence and rollback](#final-decision).
The following entries are chronological. Temporary sites are now offline;
previous URLs, deadlines and one-use approvals are historical, not instructions.
Baseline: `feat/roam-m6` at `75e6893` on Phobos and Artemis. Both shared
installations remain on their restored configuration. Use disposable data,
identities, grants and isolated services only. Never install a fixture on
an existing server or expose either test harness to the LAN over HTTP.

## Attended access preflight

Vid confirmed both existing Roam sites worked from his phone over WireGuard:
`https://roam-phobos.tadel.net` and `https://roam-artemis.tadel.net`. The
separate desktop check returned HTTP 200 on both. This verifies access to
the restored sites only, not a disposable viewer route, an Inbox answer,
steering or cross-host execution. No new routes or sessions were created.

## Temporary viewer setup

Vid approved temporary instances and private DNS/HTTPS routes. On 29 Dec
both `m8-phobos.tadel.net` and `m8-artemis.tadel.net` resolved privately to
Apollo. The existing LAN/WireGuard allowlist applies. Each separate Roam
server listens only on loopback; the temporary TLS gateways required the
trial client certificate (both rejected requests without it and returned
200 with it). Chromium with empty storage showed Signed out on each trial
origin. Both original HTTPS sites still returned 200. Vid then confirmed both trial sites showed Signed out on his phone over
WireGuard. This verifies the pre-login page, not owner access or rejection
from outside the allowed networks.

These are fresh stock servers with distinct homes, not installations of the
M7 execution fixture. No user sessions or credentials imported. Temporary
backend certificates expire 2027-01-01 09:33 UTC; clean up before expiry.
For withdrawal use the private Phobos operations copy of `route.py` (under
`~/development/scratch/roam-m8-1229/ops/`) on Apollo, `withdraw-routes`
then `withdraw-dns`. Stop if drift is detected. Unload only the temporary
`net.tadel.m8trial.tls` and `net.tadel.m8trial.roam` jobs on both Macs;
verify trial listeners and routes gone, original services healthy. Preserve
trial evidence and confirm scope before disposing of trial data and keys.

## Entry assessment

[The M7 matrix](roam-status-m7.md) supports preparing an attended trial,
not claiming production readiness. Compare [the original workflow](pi-pocket-roadmap.md#m4--daily-driver-trial).
A scripted Chromium owner, a phone-sized viewport and Vid on a physical
phone are three different witnesses. None substitutes for the others.

| M7 clause | Evidence | Limit carried forward |
| --- | --- | --- |
| Authorized start and exact outcome | ADRs 0085–86, 0090–91: authenticated acceptance, Durable submission, real local model and packaged history | One fixed isolated assignment; not arbitrary project execution |
| Steer, abort, irreversible stop | [Physical controls](roam-m7-physical.md), ADRs 0053–55 and 0087 | Dedicated held turn or exact accepted target; no general shared-session control |
| Scope, unattended decisions, duplicate answers | ADRs 0057–58, 0086–88: both choices, expiry, changed access, missing grant, wrong invocation and duplicate refusal | Automated owner; no standing approval delegation |
| Lost reply, restart and permission loss | ADRs 0059–60, 0067, 0081: unknown stays unknown, new authority required, enforcing fixture refuses interrupted worker start | ADR 0082 operator replacement exception deferred by owner; no shared execution |
| Disconnection and one visible notification | [Physical expiry with a living worker](roam-m7-physical.md#adr-0090--disconnected-origin-real-decision-worker-still-alive), [nine-hour local cold case](roam-m7-evidence.md#nine-hour-cold-interval--passed-on-phobos), ADR 0091 unattended sample | Complementary tests, **not** a single overnight two-host run. M7.7 combined scenario remains unverified |

## First attended run — not started

Prerequisite: record approval for a specific isolated setup, secure viewer
route and cleanup. The present fixtures do **not** implement the complete
phone-driven workflow. Keep this table unpassed until it works without
operator commands. Use an actual answerable request, not the historical
`input-required` label or its notice.

1. On desktop, select the two private sessions. Record host, origin/main,
   worker incarnation, assignment, target, attempt and expected writer count.
2. Start once. Match authenticated acceptance and submission. Disconnect
   the origin and restart its disposable Roam server while work is pending.
3. On the physical phone over WireGuard, authenticate independently on the
   owning host. Answer the original pending request once. Confirm a stale
   answer cannot act. Neither a link nor a follow-up is permission.
4. Exercise a separately authorized steer on the intended active turn.
   Reopen the original desktop conversation. Compare exact identities,
   transcript entries, process counts and panel decision with agent evidence.
5. Record every manual workaround, duplicate, unavailable state or SSH step.
   A manual recovery cannot pass the no-intervention gate. Preserve uncertainty;
   never repeat an unconfirmed start, control, approval or handoff.

## Promotion and rollback

[ADR 0020](../docs/adr/0020-use-pi-durable-for-agent-spawning.md#promotion-gate)
and [ADR 0035](../docs/adr/0035-roam-session-host.md#before-switching) still
apply. Record build, platform, configuration and dated evidence per cell.

| Required check | Isolated macOS | Linux | Actual fleet including Pi |
| --- | --- | --- | --- |
| Configured Pi, extensions and model compatibility | Partial M5 and local inference | Open | Open |
| Closed execution gate after restart; terminal stop | Fixture only, known host limitation | Open | Open |
| Two clients, writer exclusion and TUI attachment | Open; terminal participation is not attachment | Open | Open |
| Secret filtering, overflow, reconnect | Partial transport and reconnect | Open | Open |
| Independent operation without a control plane | Two disposable Macs | Open | Open |

**Rollback:** abort the trial on wrong identity, uncertain action or access
loss. Withdraw only trial grants, stop only identified disposable listeners
and workers, verify no trial routes remain and confirm original HTTPS,
signed Mesh, Pocket and dashboard access. Keep evidence separate from
private keys. Do not remove historical readers, change service launch files,
redirect production traffic or replace a credential to finish a test.

**Maintenance:** additional adapters, scoped grants, outbox, diagnostics,
fixture upkeep, certificate renewal and independent Roam operations are
costs. Nothing was retired in M7. Measure operator steps, recovery burden,
code and service count against the existing stack before proposing removal.
No demonstrated net reduction yet. Require a separate owner decision before
cutover; no M9 removals follow from starting M8 planning.

## Attended owner preflight — 2026-12-29

Vid confirmed owner sign-in on both desktop sites, then both phone sites.
The [Inbox check](../docs/adr/0092-attended-inbox-preflight.md) was staged on
**temporary Artemis only**. Stock plugin check: no findings. The separate
stock two-client test confirmed one question, dismissal on the other client,
stale answer refused, no workers and no repeat after restart. Allowing an
overwrite of the reservation failed the restart assertion. The actual
attended request `01a2c13f-04ce-719d-971e-6849af6bb4ec` was raised once;
no worker running. **Attended sync passed:** Vid answered “Visible on phone”
on his phone and saw the desktop Inbox update without a refresh. A read-only
check of the same request confirmed a closed, resolved outcome with that
choice. This was an Inbox synchronization check, not a worker approval.

Vid reported difficulty signing in to OpenAI and selected OpenCode Go instead.
That is a provider setup observation, not a verified inference call. Both
trial servers restrict outbound IP connections to loopback. Do not copy
provider credentials, infer account failure, or change network policy based
on the sign-in result. Keep the keyless local-model worker separate.

## M8 Artemis — local provider

The trial data directory initially had no `models.json`. The normal Ollama
catalog was reachable from the trial network profile, but that does not
populate Roam's picker. Staged `ollama-m8` only in the temporary Artemis
data directory. Stock `config check` reported applied/kept, without restart.
A separate local-only Ollama process (`net.tadel.m8trial.ollama`, loopback
49438) uses a private copy-on-write clone of the verified Gemma 4 12B
manifest and weights, cloud disabled, no pulls. The normal daemon was not
changed. From the trial's network profile, one fixed `/v1/chat/completions`
probe returned exactly `READY` and stopped. This checks the endpoint, not
a Roam session or delegation. No Mesh approval follows from selecting it.
Include the temporary Ollama job, its model files and trial-only provider
configuration in withdrawal; do not touch the ordinary Ollama installation.

**Attended Roam inference passed.** Vid reported the exact expected reply
`Artemis is ready.` from the M8 Artemis conversation. The private daemon
logged two successful loopback chat POSTs in total: the 13.65 s preflight
and a subsequent 43.84 s request. The latter is endpoint timing, not a
correlated Mesh receipt. It exceeds ADR 0091's 18 s sample and 28 s overall
budget. Do not rely on that schedule for interactive work, classify a missed
sample as failure, or resend. No cross-host execution was tested here.

## ADR 0093 — Attended delegation staged

Vid approved one isolated cross-host delegation. The owner on Phobos
starts one fixed missing-value task; the Artemis owner may release only
its verified status and decision ID. The destination uses a separate
fenced worker, not the existing user conversation or its provider account.
The phone decision authorizes disclosure, not the supply of a missing value.
The private planning conversation on Phobos has a deterministic, tool-free
notice provider, not a second inference model. No live steering, restart
while pending or production recovery is claimed. See [ADR 0093](../docs/adr/0093-attended-delegation.md).

Before arming: scoped lint, strict stock typecheck, packaged plugin checks
on both Macs and ten focused tests passed. From the repo root, copy
`experiments/roam/attended.test.mjs` and the sibling `attended`,
`fence-fixture` and `mesh-plugin` directories into a short private scratch
path beside stock 1.12.0 `node_modules`. Use a disposable HOME and TMPDIR,
ESM package and Node 26.15.1; run `node --test attended.test.mjs` there.
The client tests shorten the sample in scratch copies only. A real failure
caught a busy snapshot after Durable settlement: recording the verified
receipt rechecks identity but does not require the previous turn's idle
snapshot. The pre-submit claim still needs idle and an empty history.

A separate two-Mac rehearsal used disposable stock servers, automated
owners, fresh pinned mTLS discovery, a 25 s sample and the isolated Gemma
model (two real POSTs). One dispatch, three reads and an accepted notice
for decision `01a2c155-b85c-733f-ad6d-3bbef2566fad`. Both operators exited,
private model listener closed. The initial sandbox profile failed before
any dispatch because macOS only permits localhost or wildcard TCP host
filters. Phobos permits outbound TCP to the selected port; the agent pins
the destination IP, certificate and peer, not the sandbox.

Attended run: origin `01a2c158-ac32-765c-aa16-63c883201c71`, attempt
`01a2c158-ac4e-765c-aa16-6419dfa6d074`, destination
`01a2c158-c065-7433-9294-59bbd06a0cab`. One pending Phobos owner request
`01a2c158-c61c-765c-aa16-641baf224de3` as of 10:29 UTC. No placement at
staging. Both temporary controller jobs are one-shot and non-persistent;
include their scoped trial material in withdrawal. Never reload to retry.

**Attended result, 2026-12-29 (UTC):** Phobos recorded Start at 10:33:23
and bound Artemis submission 8 at 10:33:24. Gemma declared decision
`01a2c15c-d70c-7433-9294-5a720dcfe081`; the Artemis owner approved release
in request `01a2c15c-d721-719d-971e-6b594686fe95`. At 10:37:26 the Phobos
outbox showed one accepted continuation (submission 9, same decision),
matching the operator receipt. Vid confirmed the already-open desktop
conversation appeared without refreshing. No retry or manual recovery.

**Early-open defect remains:** at 10:34:52 opening that same conversation
produced three `resolve_failed` events from the trial worker start guard.
The UI showed a loading shimmer until the scheduled continuation admitted
the worker. Automatic display passed; readable waiting state did not.
Future trials need a visible pending state without granting a worker start
on navigation, including when no continuation will arrive.

## ADR 0094 — restart rehearsal (not attended)

[Separate Start and read phases](../docs/adr/0094-attended-restart.md)
passed a two-Mac rehearsal on separate stock servers with automated owners.
The original Phobos operator exited after binding, the disposable origin
was stopped, then a different process reopened the origin while the Artemis
question was pending. Attempt `01a2c164-eb89-73bf-908d-f0540c35baa8`,
reopened at +12,944 ms, scratch-only 42 s sample, one accepted notice for
`01a2c165-29ce-735a-b27d-2bca2b420085`. Three reads, two isolated Gemma
POSTs, private listener closed. The first harness rejected its own reader
role; a separate preflight encountered the occupied model port. Neither
was resumed. Thirteen focused tests passed. Removing the stop-marker check
failed “stopped origin must not connect to a cold reader”.

The attended variant must additionally witness the same open phone request
before, during and after stopping only the temporary origin. The supervisor
uses SSH to observe that request and provisions the fresh reader; this is
not unattended recovery or a pass on the no-operator requirement.

## ADR 0094 — attended supervised restart, 2026-12-29 UTC

Phobos `01a2c16b-d643-765c-aa16-679bb04af6ca`, main 1, attempt
`01a2c16b-d65e-765c-aa16-67ea419b5ae2` bound Artemis
`01a2c16b-e947-72d4-b2a3-75ec1da63c91` submission 8 at 10:50:36.
The supervisor observed Artemis request `01a2c16c-a45b-719d-971e-6cf32f45dffa`
open at 10:50:53, while temporary Phobos PID 29191 and its listener were
gone at 10:50:55, and after PID 51627 reopened the same attempt at
10:50:58 (+21,771 ms; zero workers). Vid's approval at 10:51:24 matched
that request. At 10:54:37 the reader receipt and single accepted outbox row
agreed on decision `01a2c16c-a451-72d4-b2a3-76a4c5d5f6aa`, origin submission
8. No repeated Start. Desktop visibility still needs human confirmation.
This was a supervised restart with a fresh reader, not automatic restoration
of authority or a restart of the host holding the pending request.

**Desktop reopen failed.** Vid saw only a shimmer. At 10:59:50 UTC, 313 s
after acceptance, the same origin had three `resolve_failed` events in
`mesh.restart`'s `start` wrapper. No worker remained. The closed worker
store last changed at 10:59:37. Read-only inspection of main 1 confirmed
one submission (8, done), fixed input 7 and matching fixed answer 11.
Artemis recorded three reads, two model POSTs and listener closure.
The ADR 0093 early-open defect also affects late reads after worker exit:
the stock conversation view needs a worker, but the single-use admission
was consumed. Do not retry delivery or restore execution authority to read
history. Test a passive owner-visible receipt with no worker next. The
native conversation reopening requirement remains failed independently.

## ADR 0095 — separate read-only receipt

[The read path](../docs/adr/0095-attended-read-only-history.md) is a
separate Roam app, `/?app=mesh.restart.history`, on temporary Phobos only.
It displays the verified fixed exchange using the ADR 0094 wording and
recorded decision. It does not retrieve arbitrary transcript text. Coding
still attempts to start a worker when its original session is opened.

Run `bash experiments/roam/test-attended.sh` with `ROAM_MODULES` set to
stock 1.12.0's absolute node_modules directory. Add `--browser` with
`CHROMIUM_BIN` set to the absolute Chromium headless shell. Uses scratch
homes and test-only sign-ins, not a human browser profile. 13 focused tests
passed, including pre-acceptance, non-owner and changed-main checks. The
separate headless test on macOS reproduced blocked Coding admission after
actual idle eviction and again after another server restart. The app opened
and refreshed at desktop and phone sizes with the correct session, decision
and fixed words, zero further admission requests and zero workers. Removing
the decision from the scratch view failed the named decision assertion.
Strict TypeScript, scoped lint/format and stock plugin check passed.

2026-12-29 11:27 UTC: temporary M8 Phobos only, idle and both reservations
spent. Applied the server and web update; same PID 51627, no workers,
original row still accepted submission 8, HTTPS 200. No new execution or
owner sign-in. Signed-in display on this specific installation is not
verified by those health checks. Native Coding late reopen remains failed.

Vid confirmed the signed-in temporary Phobos app displayed “Read-only
receipt · Phobos” and “Verified exchange”. At 12:00 UTC, the same server
PID reported no workers and the attempt still had one accepted row for
submission 8. This passes attended receipt visibility, not native Coding
reopen. The no-start-request assertion comes from the headless test, not
from the point-in-time worker count.

## ADR 0096 — steering rehearsal with an automated owner

[Held-turn steering](../docs/adr/0096-inbox-held-steering.md), 2026-12-29:
Phobos headless Chromium answered a native Inbox question on a disposable
stock server. A fresh swarm and mTLS binding reached a separate disposable
Artemis server over LAN discovery. Neither signed-in M8 installation took
part. Origin `01a2c1b3-ef60-7063-86ee-3250ab0f8e31`, attempt
`01a2c1b3-ef70-7063-86ee-327fbe735d5d`, destination
`01a2c1b3-f188-74df-a452-4b050029644d`, original submission 8, question
`01a2c1b3-f781-7063-86ee-32d7a71259c2`. The operator observed the held tool
and separately permitted one steer. The authenticated result was `steered`.
PID 44757 before and after; one start, one correction, two inputs sharing
one final answer, zero queued inputs. No work report or origin start.
Both controllers exited 0. Scripted model, not Gemma or an attended steer.

With the stock modules and headless shell set as above, run
`bash experiments/roam/test-delegation.sh --inbox` in a built checkout.
Five browser cases passed, including steer approval and refusal with the
correction and target visible. Seven focused steering cases and six stop
regressions passed. Withdrawing local permission before the answer sent
nothing; revoking destination permission preserved the held turn. A lost
receipt stayed unknown without another send. Removing the last local
permission check in scratch failed the named withdrawal assertion.

### Two-browser correction (ADR 0097, 29 Dec 2026)

- `bash experiments/roam/test-delegation.sh --inbox` (same stock install
  and headless shell as ADR 0096): two independently issued owner sign-ins,
  separate storage, desktop native Start, then an open passive result view,
  then phone-sized native Inbox steer. The test checks the same desktop
  document before and after the phone answer. Decline leaves the tool held;
  losing the receipt **after** the verified correction shows unconfirmed,
  not GREEN. Neither sends again. Mutating the offline provider to require
  a different correction failed `verified correction receipt only` with
  `unknown` instead of `steered`. Eight Inbox browser cases passed.
- Physical fresh-swarm discovery/mTLS run (`h97/lan.log`, exits 0/0):
  Phobos `01a2c1d5-7ce9-70bc-b375-e02705fcb3c9`, Start
  `01a2c1d5-840f-70bc-b375-e0962c3960a0`, attempt
  `01a2c1d5-7cfd-70bc-b375-e054f218ed89` → Artemis
  `01a2c1d5-7f38-7223-accc-ec0dc9d9c67d`, submission 8. Separate question
  `01a2c1d5-915a-70bc-b375-e17794f842d9` after confirmed hold. One dispatch,
  one steer, same worker (PID 50835), one start, two inputs sharing one
  answer, zero queued. The destination checked the actual final answer
  `Corrected marker: GREEN` before returning `steered`; the already-open
  Phobos view displayed GREEN without reload. Zero Phobos worker starts.
- Disposable stock servers only, both browsers on Phobos. The test harness
  navigates to the result once after Start. This is a fixed control receipt
  with a deterministic conditional provider, not a general transcript,
  real-model steer, automatic continuation, physical iPhone test or change
  to either signed-in M8 installation. Native reopening remains blocked.

## ADR 0098 — reading ordinary conversation text without a worker

On 29 Dec 2026 the [snapshot experiment](../docs/adr/0098-private-text-snapshot.md)
passed on stock Roam 1.12.0. Run `bash experiments/roam/test-reading.sh`
with `ROAM_MODULES` and `CHROMIUM_BIN` as for the Inbox tests. No Mesh
attempt, notice or hardcoded exchange in the reader. Two ordinary owner
inputs and two scripted answers with fresh random markers, including
literal HTML and a line break, matched the committed text in order.

- Desktop after actual idle eviction; separately signed-in phone viewport
  after test-server restart. Two opens each; zero additional worker start
  requests. Control: the first ordinary turn admitted one worker; a direct
  `AgentConversation` read after restart hit the spent guard. Bound that
  negative read with cancellation; a timeout alone does not pass the test.
- Missing snapshot, non-owner, stale main and modified snapshot refused.
  Removing the live main comparison failed `saved main must still be the
  current main`. The extraction test excludes sender metadata, mention
  expansion, chat context, images, thinking and non-final answers.
- The operator in the disposable test retains the pin across restart and
  saves one page from the existing authorized hold (latest 50 entries,
  8,192 characters per message, 128 KiB total). The reader is independent
  of that hold. No automatic capture, recovery of pins, cross-host copy,
  historical backfill or deployment to either signed-in site. This is not
  a fix for native Coding or a production retention policy.

## ADR 0099 — automatic capture milestone, 29 Dec 2026

`f697db1` supersedes ADR 0098's manual snapshot step for a fresh opted-in
private test session. [Decision](../docs/adr/0099-opt-in-automatic-text.md).
`bash experiments/roam/test-reading.sh` passed independently on Phobos
and Artemis (2/2 each, stock 1.12.0, separate disposable installations).

- One ordinary worker start. Two answered turns automatically published
  distinct local snapshots; a third turn committed after withdrawal but
  did not change the saved text. Browser principals could not use the feed.
  Removing publication and ignoring withdrawal in separate scratch runs
  each failed the corresponding assertion by name.
- Desktop Chromium after eviction and separately signed-in phone-sized
  Chromium after restart read the same first two exchanges on each Mac,
  without a single start request. A native worker read still triggered the
  spent guard. No real user conversations were captured or synchronized.
- This closes the isolated capture experiment only. The operator still
  selects the disposable session up front and retains its pin. No production
  retention, unattended deployment or M8 promotion. Native Coding's worker
  dependency on navigation is distinct from the owner-deferred ADR 0082
  recovery-after-Apply issue; neither gate has been relaxed.

## ADR 0100 — snapshot lifetime, 29 Dec 2026

The isolated reader now distinguishes stopping publication from retiring
storage. `test-reading.sh` exercises both feature disablement and permanent
removal of a newly created disposable session through stock Roam after
restart. Each retired the pin, removed both the saved file (mode 0600) and
a staged replacement, rejected another read and refused rearming. A second
cleanup was harmless. Removing the stock `SessionRemoved` callback in a
scratch run failed `retirement revokes even the in-memory pin`. This does
not erase copies already delivered to a browser or enable live retention.

## M8 checkpoint — 29 Dec 2026, do not promote

**Reader:** `1d7683a` (retirement), `cce5f19` (MeshNavigation consumer).
Run `bash experiments/roam/test-reading.sh`, then `bash experiments/roam/test-reading.sh --navigation`
with the stock modules and Chromium paths. The latter requires a built
agent and pi-intercom/tsx (`INTERCOM_MODULES`, default `~/.pi/agent/npm/node_modules`).

| Host | Evidence | Limitation |
| --- | --- | --- |
| Phobos, macOS 27.2.1 arm64 | Three capture/retention cases and separate navigation test passed | Disposable loopback pair |
| Artemis, macOS 26.6.2 arm64 | Same three cases and navigation passed; repeated navigation from an isolated rebuilt checkout without warnings | Existing agent dist lacked newer observer exports; not rebuilt in place |
| Linux arm64, Docker on Phobos | Three `--server-only` cases passed with no external network, unprivileged user, read-only root and temporary test directory | Not a Pi, no Linux browser or Mesh pair |

All used Node 26.15.1, stock Roam 1.12.0 and synthetic turns. Linux used
`node:26.15.1-bookworm-slim` (digest `sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214`),
stock dependencies with lock-verified esbuild Linux arm64 0.28.2, and the
repository TypeScript compiler. `--server-only` omits Chromium, not the
worker admission, committed text, lifecycle or access assertions.

Each Mac independently ran two stock servers, real brokers and authenticated
Mesh agents. Desktop and phone-sized Chromium followed the exact saved-text
link from the independent consumer. Source login alone landed signed out on
the destination. Separate destination login revealed the exact saved input
and answer. An incorrect selector failed without falling back to Coding.
Withdrawal removed both links from a fresh roster. No source worker request,
only the original destination start. These are not cross-Mac browser runs.

**Decision:** retain the current services. The supervised trials required
operator provisioning, SSH and separate restart coordination. The physical
phone, correction and passive reopen proofs remain separate; no single
no-terminal M4 workflow, native late reopen, direct TUI attachment, actual
Pi compatibility or host-enforced recovery proof. The two Macs' production
HTTPS endpoints returned 200; both reported stock 1.12.0, no Mesh plugin
and no active `roam-mesh.json`. No production rollout or trial withdrawal
performed. The earlier rollback rehearsal is not a rollback of the current
temporary sites. Preserve the withdrawal deadline above.

**Maintenance:** since `75e6893` through `cce5f19`, 64 changed files,
5,681 added and 38 removed lines including documentation. The trial adds
local snapshot storage/cleanup, two UI surfaces, worker observation,
pinned bindings, transient services and verification harnesses. No existing
service retired. No evidence yet of a net reduction. The isolated execution
fixtures are not deliverable plugins. The current federation bundle includes
chat and a worker runner wrapper, not just the passive Overseer. A passive
production canary needs a constrained artifact and separate approval.

### ADR 0102 — Real Pi RPC in a disposable Roam workflow (29 December)

`bash experiments/roam/test-rpc.sh` with absolute `ROAM_MODULES`,
`CHROMIUM_BIN` and `TEST_PI_CLI` (Pi 1.12.0 `dist/bundle/cli.js`). On
Phobos six Chromium cases passed, plus 24 existing held-control and Inbox
regressions. Desktop Start → phone-sized Steer → separate phone-sized answer
to the actual Pi tool's confirmation → one automatically audited Roam notice.
One Pi run, the same recorded tool call, two user inputs, a nonce file, a
conditional final answer, empty queues and an independent `agent_settled`.
Replacing Green with Red failed “correction reached the original Pi run”.
Separate fresh jobs: abort settled with process retained; stop exited;
withdrawal, decline and a lost answer receipt produced no follow-up or replay.
The last case deliberately does **not** infer that no file was written.

This is a fixed offline provider and a fresh private Roam origin, not user
work, cross-host control or general conversation delivery. The approved
assignment is synthetic. The origin receives a completion notice, not the
artifact or model text. No installation, live grant, limit or recovery change.

### ADR 0103 — Phobos controls a real Artemis Pi process (29 December)

The six ADR 0102 cases also passed on Artemis from an isolated checkout of
`4efa210` (no live dist rebuild). Next, replace controller filesystem access
with signed `session.read`, add linear parent checks, read back the tool
artifact and use direct mutual TLS. Seven local cases including notification
only. The positive TLS path also rejected the wrong server pin, a different
CA-issued client leaf and a wrong paired key. The physical clients separately
rejected a wrong server pin and a missing client certificate. No proxy.

Physical automated trials, fresh agent, project, PKI and paired controller
per row. Phobos desktop and phone-sized Chromium → Artemis Pi 1.12.0.

| Action | Attempt | Job | Artemis session | Result |
| --- | --- | --- | --- | --- |
| Queue correction, answer native confirmation | `01a2c242-1b20-7562-a44f-a4ad7e4740b6` | `4f6475ee-839f-4dcc-82da-269e83fa57c8` | `01a2c242-25c9-74b9-ada9-ed56a5099844` | PID 79266; six signed entry reads, one audited notice at origin `01a2c242-1b0e-7562-a44f-a46978e54ad5` |
| Abort pending run | `01a2c242-74d4-76f7-b6f5-5be083c71cec` | `7ae6a356-11f6-4a9d-9eeb-134c17bceae8` | `01a2c242-7dca-705d-9b53-9f8585bffa07` | PID 79947; idle, still running before cleanup, no artifact or notice |
| Stop pending process | `01a2c242-95f7-7533-a8e3-cec5715eba59` | `ea4f3715-34c9-4623-9fd7-dabc1d1d3300` | `01a2c242-a169-7050-b901-497e4aaff48d` | PID 80442; exited, no artifact or notice |

Each side independently matched the job, session and PID, one dispatch,
one agent start and settlement, process exited after cleanup, harness exits
0/0. A preliminary staging check rejected `/tmp` vs `/private/tmp` before
Start; fixed the expected canonical path in the operator script. The
pre-existing production worker retained PID, parent and creation time. A
second production worker appeared separately; neither was targeted or read.
Both original HTTPS sites returned 200. No change to production capacity.

Still a scripted provider with fixed tool, transient credentials and operator
setup. The worker's question is mapped to a second, exact Inbox question.
Abort, stop and steer were separate preselected offers, not a simultaneous
choice of live actions. This does not install a user-facing control surface.

### ADR 0104 — Owner chooses the intervention, same held job

The operator no longer advances the workflow. One owner Inbox question
shows Steer once, Abort run, Stop job and Do not authorize. The queued
correction alone progresses to the separate marker permission. Eight local
Chromium cases passed, including leaving the control unanswered by Mesh,
plus eight prior Inbox browser regressions. Real packaged Mesh Overseer
owner snapshot reads before and after the chosen action retained the
original entry, job and session and caused no additional worker starts.
This tests the read facet, not the interactive Coding panel. A stopped or
aborted run has no completion notice, not a durable stop receipt.

Physical repeat with Phobos desktop still open, separately signed-in
phone-sized Chromium on Phobos, direct mTLS to a disposable agent and
actual Pi 1.12.0 on Artemis. One dispatch each, independent exact PID,
session and job matches at teardown, all harnesses exited 0/0:

- Correct + approve `55fa724b-f6be-4fb0-a521-783646702062`: accepted once
  in `01a2c246-d333-7636-83dd-0321882f939b`, six signed transcript reads.
- Abort `4093a36f-2074-4b3a-bf89-5e9293d21dd4`: no write or continuation.
- Stop `973a04e5-d2e4-4a2d-8e29-01f7ddbe0246`: no write or continuation.

The original production worker retained PID, parent and creation time.
The additional production worker seen earlier was no longer present before
this repeat. Neither worker's conversation or job was accessed. The seven
ADR 0103 cases also passed on Artemis at `4e93319` from an isolated build;
Phobos workspace build, typecheck, lint, formatting, unit and dashboard
browser gates (33 passed) succeeded on that implementation.

### ADR 0105 — A real project check, fixed workflow

The workload now executes the actual offline inference codec and approval
suite pinned at `5425334`, not a marker file. The model remains scripted.
The phone-sized browser selected Steer (include pass and skip counts), then
separately approved the run. Phobos desktop held the same receipt document
through waiting → queued → accepted. The owner-only read facet displayed
**27 passed, 0 skipped** without a reload. The original conversation received
the fixed completion notice, not arbitrary remote text. A synthetic local
provider answered it. This is not a general conversation transcript view.

Phobos `01a2c24a-f70d-76b1-aa24-9c61e870834e`, attempt
`01a2c24a-f721-76b1-aa24-9ca47b57ac76`, Artemis job
`95a8b1f4-4672-4ef0-98f9-feac830de038`, session
`01a2c24b-054b-71d5-bf20-21f97a2a70f4`, PID 86765. One dispatch, one
settlement, six signed reads and one origin start. Both harnesses exited 0.
Independent read of the Artemis report: 27 named passing cases, zero failed,
cancelled, skipped or todo. Original production worker unchanged; disposable
Pi exited. No production config changes or live dist rebuild. See the
[canary decision and rollback](roam-rpc-canary.md) before any deployment.

Automated checks include strict stock TS/TSX, eight real RPC/Chromium paths
and an independent staged-source and TAP check. The latter initially failed
before testing anything: macOS canonicalized `/var` to `/private/var` and
Node's narrow read permission did not match. Canonicalizing the test root
preserved the permission boundary. Removing the second pin check in a
scratch copy failed the named `Reviewed suite pin changed` assertion.
The lost-receipt case verifies an actual passing report on the destination
but no accepted origin result; the desktop must say unconfirmed. Workspace
build, typecheck, lint, formatting, unit and 33 dashboard browser cases
passed separately (the normal workspace runner excludes real Pi).

### ADR 0106 — Phone adapter rehearsal

Owner approved a temporary Phobos Inbox and receipt adapter, one fresh
isolated Artemis job and no production changes. The trial conversation is
separate. `bash experiments/roam/test-rpc.sh` passed 16 cases, including
forged, withdrawn, lost, repeated, changed-main and wrong-owner channel
checks. The staged plugin passed stock plugin check. Two disposable
installations on Phobos (controller and signed-in UI), desktop and phone
Chromium and a separate Artemis Pi passed the physical rehearsal. Attempt
`01a2c26f-031d-733e-ac28-fac89c3145b9`, job
`214b1f27-fa8e-4277-b2d2-bd6152a8b98a`, one dispatch, six reads, one
accepted follow-up, exits 0/0. This is not a physical phone result.

### ADR 0106 — Attended run and withdrawal, 29 December 2026

Vid confirmed the dedicated desktop receipt: **27 passed, 0 skipped**, one
accepted follow-up. The displayed origin `01a2c270-f8fa-73cf-8bf8-635d7814b7ff`
(main 1) and attempt `01a2c270-f90e-73cf-8bf8-63a13393c569` match both
controller evidence and the signed-in temporary Phobos Inbox. UTC answers:

| Request | Action | Time |
| --- | --- | --- |
| `01a2c271-0165-74d8-ab18-ec311327b404` | Start once | 15:37:17 |
| `01a2c272-e0ae-74d8-ab18-ecbd512d8df1` | Steer once | 15:38:14 |
| `01a2c273-bcda-74d8-ab18-ecfe1360fba4` | Run tests once | 15:38:19 |

One dispatch, six authenticated reads, one settled Pi run, one origin start.
Artemis job `0789c29b-b42a-4da3-97ed-3c25958898b8`, session
`01a2c272-df77-73eb-baeb-611a9fb676f8`, PID 97614; independent TAP check
found 27 passing entries and zero failures, cancellations, skips or todo.
Both controllers exited 0. No pending question. Removed only `mesh.phone`;
the plugin list matched the pretrial list byte for byte. Temporary Phobos
PID unchanged, no workers; Artemis trial listener closed, trial Pi exited,
production worker retained its pretrial PID, parent and creation time.
Both production HTTPS origins and temporary Phobos returned 200.

**Attended phone trial passed and closed.** Vid confirmed he steered the
worker and approved execution on his iPhone over WireGuard. The desktop
receipt updated without a manual refresh. These device and network details
come from Vid, not from the Inbox logs. The continuation was in a separate
disposable conversation, not an ordinary signed-in session. At this checkpoint M8 remained open;
no production promotion.

## Final decision

**Close the evaluation, retain the current stack.** The M4 daily-driver
workflow did not pass as a single operator-free exercise. No deployment,
retirement or transfer of authority follows. The evidence below supersedes
the entry matrix, not the unresolved M7.7 or ADR 0082 findings.

### Original conversation — 29 December, 17:51 UTC

[ADR 0107](../docs/adr/0107-existing-plan.md), implementation `8143b10`.
On Phobos an automated desktop owner typed a plan into native Coding,
saw the answer and closed the browser. The worker stayed live. A fresh
browser accepted Start. On Artemis a separate mTLS paired RPC agent ran
real Pi with the pinned offline provider and test tool. Phone-sized Chromium
steered and authorized the pending check in separate browser sessions.
Two fresh desktop clients reopened the original Coding URL, not a result
page. Both saw the prior exchange, **27 passed, 0 skipped**, and the reply.
The result text was local and fixed, not a remote model assertion.

- Phobos `01a2c2ed-e736-7066-a9f8-b796f85e7ffe`, attempt
  `01a2c2ed-f39b-7066-a9f8-b94195d1792c`, PID 68290 throughout. Entries
  8/12 unchanged, 13/16 added. One worker start and one accepted continuation.
- Artemis job `00ec9915-38a5-45b5-89da-3bacc8bb50aa`, session
  `01a2c2ed-f92f-7464-a756-4a66e908d4e8`, input `58ea18d0`, PID 19874.
  One dispatch, six signed reads, one tool run and one settlement. Independent
  report inspection: 27 tests, 27 passes, no failures, cancellations, skips
  or todo. Job exited; both harnesses exited 0.
- An intervening settled owner turn prevented dispatch. The stock lock was
  acquirable before opening, then blocked the independent contender. Using
  a wrong lock name failed `independent writer must wait for the session lock`.
  This is **not** exclusion of concurrent human sends during placement.

The physical phone/WireGuard evidence belongs to ADR 0106, not this run.
Browser reconnection is not restarting the session host. ADR 0094 needed
operator setup and a replacement controller; it did not restart a host with
an unanswered request. ADR 0095's cold Coding reopen failure still stands.
No claim that an ordinary production thread, arbitrary workload or model
can use this adapter. No direct TUI attachment or Pocket restart in this run.

### ADR 0020 disposition

| Check | Evidence and missing requirement |
| --- | --- |
| Configured fleet | Both Apple Silicon Macs ran stock Roam and Pi 1.12.0, Node 26.15.1. Real tool, scripted provider, no ambient extensions. Local Gemma separately. Not configured-provider parity. Debian arm64 `devpi.local`: Pi 1.5.0 and Node 22.23.2 satisfy the Mesh floor, not Roam 1.12.0's `>=26.15.1`. `node --test-isolation=none --version` also refused the fixed test flag. No upgrade or workload there. |
| Closed restart and terminal stop | ADRs 0103–0104 distinguish abort from exit on real Macs. No production-safe closed restart proof; deferred ADR 0082. Linux successful job cleanup is not an interruption test. |
| Clients and writers | Two Mac browser clients, one worker, stock lock contention on macOS and Linux. No TUI attachment or atomic idle-to-submit guarantee. |
| Secrets, overflow, reconnect | Clean environment and pinned paired TLS refusals; existing spawner, decision and stream suites. Fresh clients see committed history. No end-to-end overflow or configured secret-filtering proof across the fleet. |
| Independent operation | Two Macs and Linux worked without a control plane. Requires disposable provisioning and a controller; no operator-free installation. |

Linux arm64: same pinned Bookworm image and isolation as the reader run
above, no network. Built agent modules bundled for Node; stock CLI and its
`jiti` loader mounted read-only. Without that loader `-32105` was a harness
failure, not a policy refusal. With it, both plan cases passed twice using
stock owner APIs rather than Chromium. `experiments/roam/test-rpc.sh --plan-server-only`
selects that subset on a built host with matching Pi
and Roam dependencies. Phobos: 18/18 focused, both plan cases again after
lock-test cleanup, build, typecheck, lint, formatting, 921 workspace tests
passed (four skipped) and 33 dashboard Chromium tests passed.

### Cost and withdrawal

`git diff --shortstat 75e6893 8143b10`: 97 files, +8,713/−101; experiments
alone 77 files, +7,727/−101. Includes tests and documents, not installed
production code. Two temporary sites, two TLS gateways, separate Ollama,
private routes and DNS, manual identity provisioning, per-run controllers,
agent staging and independent verification. **Zero existing services retired.**
No maintenance reduction. Reconsider only with a supported fleet, scoped
installable adapter, closed restart and writer guarantees, and one complete
unstaged workflow. Seek separate approval before any production change.

At 17:55 UTC both trial request queues were empty and neither temporary
server had a worker. Verified exact staged configuration and DNS before
withdrawal. Restored Apollo's original dynamic file byte-for-byte, checked
both temporary Host routes returned 404, removed only the two DNS entries
(41 → 39), checked no private answers. Unloaded five scoped launch jobs
per Mac including inactive controllers. No temporary listeners on 17478,
58328 or 49438. Preserved offline trial data, spent markers, private key
material and evidence pending separately scoped disposal; this is service
withdrawal, not erasure. Both offline SQLite quick checks returned `ok`.

Both original HTTPS sites, both Pocket agent cards and Apollo dashboard
returned 200. Signed Mesh process and Intercom queries succeeded. Original
Roam workers on Phobos (35126/81778) and Artemis (91460/84400) retained
PID, parent and start time across withdrawal. Normal Ollama 20545 remained
on 11434. No production restart or credential replacement.

### Post-evaluation fleet clarification

Vid designated devpi Mesh-only. Its previous Roam runtime mismatch is not
an M8 deployment blocker. After the shell upgrade, a new SSH session reported
Node 26.15.1; the active Mesh agent still uses its pinned Node 22.23.2.
Mesh discovery and signed `process.list` worked. `intercom.list` returned
`-32004` (local broker unavailable), not an empty session list. Neither
service was restarted. Both Mac Roam HTTPS sites returned 200 and Artemis
answered both signed reads. The [combined attended check](roam-roadmap.md#follow-up--one-attended-workflow)
remains outstanding; this is not a change to the historical cutover decision.
