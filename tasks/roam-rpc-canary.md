# Pi RPC canary — release decision and rollback

**Historical hold; see production rollout below.** ADRs 0102–0105 are an operator-staged proof, not an
installable release. `test-rpc.sh`, `mesh.fence-fixture`, the test owner
login, trial listener and the full federation plugin are **not** canary
packages. Never point them at a signed-in installation. The existing
Artemis job limit, sessions, Roam worker and agent stay as they are.

## Completed human trial (historical scope)

[ADR 0106 passed once and was withdrawn](roam-m8-trial.md#final-decision).
The following was its approved scope. Do not repeat it or rearm the sites.

Proposed scope: one fresh attempt, one pinned offline check at `5425334`,
no shell, provider grants or project access beyond the three reviewed
inputs. Use a new private trial workspace, not a pre-existing conversation.
Phobos is the only browser authority. Use the existing signed-in temporary
M8 HTTPS origin for owner questions only after checking owner and deployment
drift and independently testing a dedicated narrow adapter. No change to
production, no new DNS, and no restart of the host holding the question.
A separate disposable controller may own the attempt and trial conversation;
it must not be presented as continuing a production conversation.

1. Before arming, record current production PID, parent and creation time,
   M8 build, active writers, open trial requests, owner, project and main.
   Stop on drift or a competing writer. Stage fresh ephemeral identities,
   isolated credentials, suite pins and a separately bounded agent. Refuse
   any other caller. Never reuse the previous approval or marker files.
2. Test an exact, single-use local bridge with a disposable signed-in server
   first. Keep the existing sandbox. Only the controller has the paired
   key. One specific job and attempt, explicit deadline under the Pi dialog
   expiry; display the remaining window. Verify forged, stale, withdrawn,
   lost, wrong-owner and changed-main cases before attaching an owner.
3. Desktop Start → phone over WireGuard chooses one intervention. If steering,
   separately authorize the pending tests. Observe desktop receipt without
   refresh. Verify identity, report and continuation independently. A real
   phone, an automated viewport and an operator action count separately.
4. On expiry, error or cancellation close admissions first. No additional
   dispatches, answer attempts or continuations. Shut down the dedicated
   controller and its own isolated agent; match identities before teardown.
   Preserve spent markers and redacted evidence. Withdraw only this adapter,
   verify the previous plugin list and original workers, both HTTPS origins,
   Pocket and dashboard. Confirm trial ports closed. Stop on drift. Never
   force a production restart or issue a second uncertain stop.

## What still blocks production

- A separately reviewed, minimal origin adapter for the owner's actual
  conversation, including membership, idle and one-use admission at the
  point of placement. A test worker's startup guard is not a production
  permission. Keep the deferred Roam-native worker recovery out of scope.
- An operationally provisioned, revocable paired client with a narrow
  execution grant and confidential route, not a temporary test CA, exported
  key, swarm label or an implicit trust of a proxy. No unrestricted shell.
- A stop-aware backend for any additional task. The held test dialog does
  not guarantee general steering, recall of a queued action, or cancellation
  of a child process after work begins. Lost outcomes must stay unknown.
- Confirm rollback against a clone and get explicit owner authorization for
  a named live change and its withdrawal. Do not select, stop or restart any
  unrelated worker to free capacity. Apply the M8 promotion gates separately.

## Production rollout — ADR 0108

Owner waived a repeated attended exercise and approved production deployment
and restarts conditional on no interruption. This supersedes the prior
approval hold, not an authorization to interrupt or adopt running work.
No activation yet. Phobos hosts the operator session. At preflight, Artemis
Mesh had four Pi children; do not infer safety from a caller-filtered list.
Both Roam services also had workers. No restart or Apply.

First staged component: `packages/agent/src/codec-grant.ts` restricts the
destination registry for the fixed codec check only. No CLI, default registry
or active service change. Removing its one-use check failed both concurrent
and lost-receipt dispatch assertions. The production client, dedicated
transport, lifecycle guard and private origin integration are still required.

### ADR 0109 — 29 December 2026, 19:02 UTC

Installed the [inactive codec release](../operations/m8/README.md) on both
Macs. Manifest digest `1795c777adb7789e85caa036a64d8f715e990e3e08432689dd145260ce050b76`,
all nine entries verified per host. Not selected for automatic launch. No
credential, grant, active service or Roam plugin installed. Both production
state trees are separate from the single-run verification data.

Exercised these exact installed bytes with fresh private operator roots,
65-second lease, separate disposable Phobos Roam and desktop/phone Chromium.
Artemis job `e1bc1b6a-d9e4-4891-a832-4a79ba7a03ba`, session
`01a2c32e-eb46-7479-abd3-b757217a5945`, input `7148733d`, PID 32913.
One dispatch, six authenticated session reads, independently checked 27
passes and zero skips. Same Phobos session
`01a2c32e-d9d9-7285-8734-eae33a74973f` worker 88192 before/after, entries
8/12 and 13/16. Listener 41003 closed after expiry, job and dedicated
server gone, both harness exits 0. Both original HTTPS sites 200. No
production restart. Four existing Mesh children and Roam worker unchanged.

20 RPC checks passed, including automatic expiry during a live dialog,
rejected HTTP bootstrap and refused nonce reuse. Removing nonce consumption
in a scratch bundle failed `spent grant cannot restart`. The owner waiver
covered the attended rerun. This automated release check is **not** a live
origin deployment or evidence for arbitrary work. Production origin authority
and supervision remain required.

### ADR 0110 — 29 December 2026

Installed the fixed supervisor on Artemis and staged the owner-pinned
`mesh.codec` plugin in Phobos's own plugins folder. No production Apply or
restart during the rollout turn. Both Roam instances already online. The
current rollout conversation is shared and not eligible for execution.

Automatic provisioning, native Inbox decisions and a verified same-turn
result passed twice with disposable stock Phobos origins and actual Artemis
Pi. The original owner-only main received the fixed result, shared origin
was refused, and a second invocation was refused. Separate decline passed.
The 20 RPC regressions passed during integration. Strict TS and stock plugin
check passed on the staged package. A fresh loopback CLI installation loaded
the staged package via Apply. No claim that the live Phobos instance has
loaded it until its own plugin list confirms that. All four existing Pi
children and the Artemis Roam worker were left in place.

### Live phone verification — ADR 0110

Vid confirmed steering and approving the Artemis codec check from his
iPhone over WireGuard without operator intervention. The result appeared
on the phone without a reload. This passes the attended mobile workflow
for the fixed check.

Vid then reopened the original Phobos Roam session
`01a2c348-86be-775b-94f3-cd55623d3658` in desktop Safari and confirmed
that all messages loaded. This confirms desktop reopening for the same
attended workflow. These observations are owner testimony, not a separate
audit of the attempt, process or transcript. No full cutover or M9
retirement follows.
