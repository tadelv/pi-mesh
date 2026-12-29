# M7 isolated hardware checkpoint — 28 December 2026

Not deployment approval. Two Macs, separate disposable homes, Roam 1.12.0
`testServer`s, two real local workers with scripted models, mDNS, fresh swarm
identities, temporary certificates and native pinned mTLS. The ordinary agents
in the trial bound only loopback; the explicit destination profile listened on
the private LAN. SSH staged and coordinated the test; no traffic forwarding,
production credentials, installed extension, service changes or GitHub push.

## Exact origin and result

Artemis job `b52fc820-97eb-424a-be04-ce296112e790`, session
`01a2bd77-48bc-7542-984f-c52c9603952a`, completed `8385bdd` and returned a
final response. Phobos fetched the nine changed paths, merged `a9b4db8`, and
ran 51 focused transport, gate and control cases. ADR 0052 added a separate
read grant after that branch. The first hardware trial used a draft; a second
used `25d83c2`; the following is the third, on `8e4a7e1`, after independent
review added release-time grant checking and cumulative worker-start counters.

- Phobos origin `01a2bd89-8326-73e8-83d5-e7f952cbf1c2` recorded delegation
  `01a2bd89-8333-73e8-83d5-e824f99eec97`, attempt
  `01a2bd89-8333-73e8-83d5-e826ac0d68d5`. The preapproved destination was
  Artemis `01a2bd89-8510-777c-8ace-81032aaa771c`. A single `roam.delegate`
  returned that tuple and Durable submission `8`. Both sides compared the
  acceptance. Reading was refused without a separate grant.
- Artemis explicitly reported `input-required` via the model tool. The
  original worker was still alive. The test controller granted read access to
  the exact accepted tuple. Both Roam servers were restarted **before** the
  first authorized read. No attempt IDs or receipt were passed to the recovery
  routine: it reconstructed the tuple from Chord and checked the current
  destination projection again at reservation and handoff.
- One actual follow-up with fixed text and one answer on Phobos. A further
  origin restart reconciled without a second placement. Start counters across
  reloads: one on each host, including each positive control; no new Artemis
  worker on read. Read withdrawal refused access. Local fixture teardown
  stopped the destination and both test processes exited 0.

Controller evidence on Phobos: `/tmp/m6x.lzrIUS/h52/r3`. The retained loopback
regression is `experiments/roam/delegation.test.mjs`; run the complete proof
with `experiments/roam/test-delegation.sh` per `experiments/roam/README.md`.

## Boundaries

The operator harness created fresh private workspaces and supplied approval,
read authority and a restart-triggered reconciliation routine. **Roam server
restart, not cold machine or adapter restart.** Agent and test-controller
processes retained the read grant. The controller deliberately discarded its
origin receipt and tuple before recovery. No background production scheduler,
real model, nine-hour outage, arbitrary prompt, live deployment, mixed-host
plugin removal, phone control, approval answer, steer, abort or remote stop
was tested. This proves one isolated transition, not completion of M7.

## Reverse direction and held controls — `c7767b7`

Four independent Artemis → Phobos runs used the same disposable topology
with fresh identities per run. Each accepted submission was `8` in its own
workspace. Both processes exited 0 in all four. Logs: `/tmp/m6x.lzrIUS/h56/`
(`recover.log`, `steer.log`, `abort.log`, `stop.log`).

| Trial | Attempt | Destination session |
| --- | --- | --- |
| Recovery | `01a2bd9b-c0dc-7726-81d4-6c38b22455f3` | `01a2bd9b-c333-7696-b212-23128e565947` |
| Steer | `01a2bd9b-ef2c-74ea-be97-23cfcdda2c58` | `01a2bd9b-f17e-76d2-89df-a7db20ccd890` |
| Abort | `01a2bd9c-05ce-727f-95d2-caf0aff73dda` | `01a2bd9c-0823-7110-8196-f598f3c1a449` |
| Stop | `01a2bd9c-1cc0-7787-a53f-6c43af2800e6` | `01a2bd9c-1f18-70c7-aa2e-ee6c822a5c8c` |

Recovery used the bounded watch on Artemis Roam restart. Read denied before
grant and after withdrawal. Phobos slept across reads. Two origin restarts
produced one follow-up total. The controller and grants survived as before.

Each action trial first confirmed a blocked tool, sent an unapproved mismatched
submission and verified the tool still held before granting one exact action.
The origin checked the whole receipt and action state. Steer and abort retained
the original Phobos worker PID; stop confirmed exit. No action became an
outcome. Restart admitted no replacement. The negative probe combined two
reasons for refusal; independent clauses are tested separately on loopback.
These are scripted held turns, not free-running sessions, approval dialogs,
or production access. No live installation was changed.

## Held confirmations — `133484c`

Artemis answered two separately authorized `confirm_test` calls on Phobos
through native mTLS. Each used a fresh disposable pair and the original
submission `8`. Operator setup conveyed only the pending handle privately
outside the skill. The two branches used attempts
`01a2bda3-0405-7702-b5b6-ec52927e45b6` and
`01a2bda3-1baa-7027-b4fb-e2e8d22dbb46`. In both, the origin received exactly
the acceptance tuple plus `confirmed`. Destination verified the corresponding
committed marker, attribution and single start; the request retired without
producing a task report. Restart admitted no replacement. Both processes
exited 0 in each trial. Logs: `/tmp/m6x.lzrIUS/h58/` on Phobos.

This proves scoped answer delivery, not remote request discovery, human
interaction or production Pi permissions. The 42-case stock suite also raced
two signed answers for each choice and dropped an adapter response after
settlement. Only one answer was confirmed locally; lost evidence returned
unknown and did not trigger a retry.

## Passive confirmation evidence, Artemis → Phobos (`2afda47`)

Two independent disposable trials on the same LAN used fresh private agents,
CA, mTLS pins, discovery and stock scripted workers. SSH staged and coordinated
the fixtures, never forwarded the protocol. The controller conveyed a private
handle for the separate ADR 0058 test answer only after checking ADR 0065.

| Fixed branch | Attempt | Destination session | Submission |
| --- | --- | --- | --- |
| decline | `01a2bdc5-f9e9-7522-a4a0-ba1900c1a08f` | `01a2bdc5-fd69-76d7-9df6-4cf93933cb1f` | `8` |
| approve | `01a2bdc6-1863-746a-8b49-16854e582a6c` | `01a2bdc6-1d1d-77b0-bbf3-6055d6f34e53` | `8` |

Each original worker produced a real held witness. Observation without a
separate grant returned unavailable. Grant → exact tuple and pending state
only; revoke → unavailable; regrant → visible. No origin worker. The separate
answer matched the exact receipt and destination audit. Observation after
settlement and after destination Roam restart returned unavailable, with
one total destination start and zero remaining workers. Both processes exited
0 in each trial. No standing answer permission or production decision support.

A preliminary run preceded the independent binding review. Its positive result
was insufficient: a second listener could have inherited the original held
evidence. The final implementation checks both the original authorization
and the exact listener generation. A loopback trial with two concurrent real
mTLS bindings for the same peer refused the second, including after shutdown
of the first. Removing the generation check failed the parallel-listener
assertion. Replacing the pending grant, losing the worker generation and
crossing the deadline also have discriminating local tests.

## Post-canary M6 improvements on two Macs (`8d73c4c`)

Two new isolated trials used the packaged plugin in stock Roam test servers,
two stock private Intercom brokers per Mac, ADR 0042 holders, an isolated
built agent on each side and fresh per-trial identities. Remote discovery was
multicast; separate pinned relay and observer listeners used the same host
certificate on distinct ports. Ordinary agent HTTP stayed on loopback. SSH
staged and coordinated the trial only. No live plugin, browser access, system
configuration, forwarding or production broker was needed.

The stronger second run used Phobos `01a2bdce-20fc-76c7-adec-a15a5b39cb6e`
and Artemis `01a2bdce-1fb1-731b-a751-89b351630992`. In both directions:

1. List returned one matching peer and owner-host link. Closed chat policy
   refused. Navigation did not imply observation. Explicit shares produced
   the exact sleeping session with positive remaining lifetime. After 16 s
   both hosts were still readable but the reports were gone. Re-share worked.
   No worker started on either host during these checks.
2. Withdrawal on both sides for 11 s left both brokers per Mac responsive.
   Re-enabling exports did not restore old observations. The holder was in
   process throughout; this does not prove cold-boot broker supervision.
3. An authorized offer returned `accepted by Roam — no model response
   confirmed`. Independent checks found the exact input once and the expected
   numbered scripted answer with remote peer attribution. No unsolicited
   return started a worker. The single owner-selected reply was accepted and
   checked the same way. Both return lists were empty. Both workers retired
   before the direction reversed. Two total starts per Mac, no extra session,
   no job actions and no refused text in the checked histories.
4. After final withdrawal and another 6 s all four brokers responded. Both
   trials exited 0 on both hosts. This covers positive acceptance and explicit
   return, not a dropped LAN acknowledgment or a live deployment.

## Cold controllers on two physical Macs (`b9cae94`)

Phobos → Artemis, three **independent Node processes on each host** in
sequence per trial. Each generation closed both servers cleanly and both
processes exited 0 before advancing. New agent, multicast discovery, private
swarm key, CA, certificate pins and listener ports each generation, same
peer IDs and original stock disposable Roam data, projects and plugins.
No live services changed. SSH staged and coordinated fixtures, including
passing the newly reconstructed acceptance to the destination operator;
placement and authorized outcome reads crossed native LAN mTLS.

| Receipt after real handoff | Attempt | Original Artemis decision | Phobos notification |
| --- | --- | --- | --- |
| withheld | `01a2bdd0-ddcf-76f6-8b26-12de52f6bdb6` | `01a2bdd0-e629-7174-ab09-ef4224ade6d6` | `01a2bdd0-f2c0-7369-bfd8-01431aa12a72` |
| returned | `01a2bdd1-0de1-708d-a8c7-00ac2c48eff6` | `01a2bdd1-15ab-7674-87f4-0b080627eaf8` | `01a2bdd1-220e-7377-aa71-87ec8296d005` |

1. Seed: one actual scripted destination worker and verified submission `8`.
   Phobos bound the placement, with no worker start. The controller retained
   the original decision for comparison only, not as recovery input.
2. Reopen: Phobos reconstructed the tuple from Chord. No placement policy
   enabled. Unapproved read refused, fresh destination grant, exact original
   decision, one fixed notice verified against its committed input, author,
   request, answer and submission. No Artemis start. Losing the local handoff
   acknowledgment left `unknown`; returning it recorded `accepted`.
3. Reopen again: denied before a new grant, original decision and notification
   IDs and dispositions unchanged, zero handoff calls, zero worker starts.

These were short, clean process outages. They do not prove physical power
loss, interrupted-turn recovery, an autonomous grant or a nine-hour outage.

## Cold owner panel agreement (Phobos → Artemis)

Repeated the three-generation process test with the actual packaged
federation plugin as the origin's store owner, not the store-only fixture.
The private `MeshOverseer` snapshot was read via an owner client. Both
placements had submission `8` in distinct Artemis sessions. No outcome was
inferred at binding. Each reopening first refused live observation before a
fresh grant. Local history survived refusal; the panel then agreed with the
verified original decision and dispatcher state after recovery. No additional
worker was started by these checks. All six process pairs exited 0/0.

| Attempt | Phobos notification | Delivery across both recoveries |
| --- | --- | --- |
| `01a2bddc-8cac-7259-89fc-184237cd5a44` | `01a2bddc-a3d8-7561-b1df-be345bc40e38` | unknown, one handoff then zero |
| `01a2bddc-ee22-7379-af1b-0bd8c10c5597` | `01a2bddd-0664-7542-bc51-c12529c96510` | accepted, one handoff then zero |

Same scope and limitations as the cold controller test above. The evidence
is the pane's actual RPC data, not a browser rendering on each physical Mac.
The corresponding loopback cases are part of the 54-case isolated suite.
Forcing `accepted` on the packaged server failed the named unknown-delivery
comparison. This extension is **not** part of the earlier frozen overnight run.

## ADR 0072 — one report notification on the LAN

Phobos → Artemis, `5dd37e1`, 2026-12-29 UTC, disposable stock Roam servers,
scripted providers and fresh identities. Multicast discovery, native mTLS
on the LAN, SSH for staging and test barriers only. No live agent changes.

Phobos bound submission `8` on Artemis. An ordinary outcome read was denied
before a separate read grant. The controller then sent one `roam.awaitOutcome`.
The destination held publication until its authenticated local observer was
attached. Attachment released that barrier; **no controller command timed the
origin reconciliation**. Both hosts recorded decision
`01a2bfbb-e80b-719a-b9c6-1faeb1c4cf9c`. Artemis counted one wait, one attach
and one detach. Phobos verified no notice or handoff from the hint alone,
three fresh outcome reads through reservation and release, and exactly one
accepted fixed input with its own matching settlement. The origin did not
answer the input request.

After both Roam restarts the destination remained asleep and reconciliation
produced no duplicate. Withdrawal denied another read; terminal stop passed.
One cumulative worker start on each host, controller exits 0/0. Local log
`h72/r1`. This tests an armed one-shot request, not unattended rearming,
continuous connectivity, real human approval or production admission.

## ADR 0081 — two automatic notices on one original worker

Disposable Phobos and Artemis stock Roam servers, scripted providers, fresh
identities, CA and pinned mTLS, multicast discovery, no forwarding. SSH
staged and coordinated the test, including the independent operator grant;
it did not carry the outcome read or delegation. The first handoff required
a settled needs-input turn, actual idle main, accepted outbox receipt and
no prior origin worker. Only then could the controller permit the separate
ADR 0076 status input, without supplying any decision answer. The second
checked offer used the same worker and a new exact completion permission.

| Origin → destination | Destination decision | Second report committed by | Origin submissions | Recorded delivery |
| --- | --- | --- | --- | --- |
| Phobos → Artemis | `01a2bff3-118c-717b-ad0f-2ce2cd2663e9` | 1165 ms | `8`, `13` | accepted, accepted |
| Artemis → Phobos | `01a2bff3-dfe2-7566-9107-de53b204f43b` | 1110 ms | `8`, `13` | accepted, unknown |

Times are elapsed on the destination from the local progress barrier. Both
runs verified two ordered settled input/answer pairs and different notice
IDs. In the reverse trial the controller dropped the second local receipt
**after** actual placement. The read-only outbox audit found no accepted ID
for that notice. Replay and both Roam restarts produced no third handoff or
worker; the destination stayed asleep, read access was withdrawn and the
fixture stopped. Both controllers exited 0 in each trial.

**The deadline matters.** An initial trial failed after the first delivery
(progress false, both controllers exited 1; cause not instrumented). A fresh
timed trial with a separate handshake per read observed 2274 ms to approval.
Reusing the original authenticated peer within its discovery lifetime, as
in the loopback test, still required fresh matching discovery and signed mTLS
for each read. Even then a separate Phobos-origin trial took 2724 ms to
approval. Both measured late trials retained revision 1, no replacement
handoff on reconciliation, stop and exits 0/0. Neither is counted as a
second delivery. No widening the two-second window, resending an uncertain
operation or retrying any attempt. These are explicitly triggered watches,
not autonomous scheduling, a latency guarantee or actual human approval.

## ADR 0085 — One start on each Mac

Fresh private hosts, real multicast discovery, pinned delegation mTLS and
scripted stock workers. After both sides staged the exact assignment and
independent observation grant, the controller sent only `start` to the
origin until its result. No intermediate placement, grant, poll or wake
command. The destination independently counted one dispatch, one wait and
three fresh reads in **each** trial:

- Phobos → Artemis, attempt `01a2c093-7060-7050-8b98-e4673470c0e5`:
  `input-required`, destination submission `8`, accepted informational notice.
- Artemis → Phobos, attempt `01a2c093-a108-729c-a6c1-ed6cbe5593c2`:
  `completed`, destination submission `8`, accepted completion notice.

Each origin audited one exact input, one answer, zero queued, and the
packaged owner snapshot. Both servers restarted; invoking the spent intent
could not send again. No additional worker start, destination asleep,
explicit terminal cleanup, both process pairs exited 0. Logs `h85/decision.log`
and `h85/complete.log`. No decision was answered, no real model inference,
no general scheduler. These runs precede the optional shorter test deadline.

## ADR 0086 — Native owner Inbox on Phobos, assignment on Artemis

In `h86/native.log` Chromium signed into the **disposable** Phobos test
server as its owner, opened Coding → Inbox, located request
`01a2c09f-7f41-722b-b6d1-465f711fa7bf`, checked the attempt identity,
selected “Start this isolated attempt once” and submitted. This was browser
automation, **not Vid answering**. No controller call to start the attempt.

Artemis witnessed exactly one dispatch for attempt
`01a2c09f-78ad-722b-b6d1-461c3c4a5e45`, submission `8`, one wait and three
reads over pinned mTLS. The private owner snapshot showed `input-required`
and `accepted`; one fixed notice settled, not an answer to that request.
Both restarted, spent claim refused, no additional start, both exited 0.

## ADR 0087 — Separate native start and terminal stop

In `h87/lifecycle.log`, disposable Phobos Chromium answered start request
`01a2c0a4-c952-7748-8374-194800db2816` and the origin received completion
and an accepted notice. Artemis independently witnessed one placement,
one wait, three reads and **zero stops**. Worker 74286 was still alive on
session `01a2c0a4-c4b5-70b9-be62-0ffaf5f171e4`, submission `8`.

Only then did the destination grant terminal control of that exact tuple.
The origin offered a new native Inbox decision. Chromium approved request
`01a2c0a4-d609-7748-8374-1c22fa0ecfb1`; the origin verified `exit-confirmed`.
Artemis counted one stop, no remaining worker and a terminal fence before
and after restart. Phobos retained the same completion history. Both exited
0. This was an automated owner lifecycle on disposable hosts, not attended
human approval, a live deployment or an answer to a held tool call.

## ADR 0088 — Native worker permission on the destination

Artemis delegated once per trial to a new disposable Phobos main. Its
scripted model called `report_attempt` and the real Roam tool task parked.
The request appeared only in the Phobos owner Inbox. Before answering,
Artemis's authorized outcome read returned unavailable. Chromium answered
on Phobos, not through Mesh. A separately initiated post-answer read found:

- Yes (`h88/bound.log`), request `01a2c0ad-4e27-7713-aa2e-ab5b5531bfcb`:
  the audited invocation matched the original main and stored owner answer;
  Artemis recorded completion and one notification-only notice.
- No (`h88/refused.log`), request `01a2c0ad-8cfd-77f5-bfc4-73f01c0e34bb`:
  no authorized outcome, no notification. The refused tool did not turn
  the scripted final text into success or failure.

Each had one original input, one assistant tool call and one final answer,
zero queued, one destination worker and no origin start. Both servers
restarted; unchanged origin evidence, no second worker or dispatch. Both
pairs exited 0. Earlier `allow.log` and `deny.log` predated the independent
invocation check. No remote answer grant or unattended rearming demonstrated.

## ADR 0089 — Real local model inside a disposable Artemis worker

On Artemis, Node 26.15.1 and stock Roam 1.12.0, a temporary keyless provider
used a separate Ollama process, not the normal listener. Verified preinstalled
`gemma4:12b` manifest `4eb23ef187e2c5462566d6a1d3bbbc2f1346d0b4327cbb66d58fffbcc9b2b05c`;
private copy-on-write model files, isolated homes and environment, no cloud or
pruning, loopback-only listener 49439. The disposable processes and children
were sandboxed to local IP and Unix sockets. This is not a claim that the
sandbox permits only the model endpoint; the adapter hardcodes the one route.
No device policy or live provider changes. Both runs closed their listener.

- `h89/text2.log`: one real chat POST, uppercase transformation of a fresh
  nonce, main input 8 → final answer 12. No tools.
- `h89/declare2.log`: two real chat POSTs. Input 8 → one native
  `report_attempt({kind:"input-required"})` → successful tool result with
  matching local ID → exact `RECORDED`, answer 16. Exclusive phase and
  execution witnesses. No free-text conversion or synthetic final answer.

The first process profile refused Roam's local IPC. A fresh offline preflight
allowed Unix sockets. The first model probes each rejected an unfamiliar
response shape after one POST: an extra cached-token counter, then native
call-ID metadata. Separate synthetic format probes identified those fields;
the decoder now accepts only bounded valid metadata and never forwards the
ID. No ambiguous send was repeated. This is a test-owner-authored local
challenge, **not** a Mesh submission, live credential test or proof of task
success. See [the boundary](../docs/research/roam-isolated-inference.md).

## ADR 0090 — Real delegated inference, Phobos → Artemis

A real stock Roam worker on Artemis received the fixed plugin-authored
assignment under the exact disposable `roam.delegate` permit. It used the
same isolated local weights and two model POSTs as ADR 0089. No substitute
script. The Artemis trial agent additionally admitted multicast discovery
and its private mTLS port, not a plaintext LAN endpoint. The separate
Ollama process remained local. No production service or grant changes.

1. Loopback on Artemis: offline fixture first, then `h90/real.log`, attempt
   `bcc664b1-cfee-4baf-a9cf-e157f0489c3d`, submission 8, authenticated
   `input-required`, decision `01a2c0bf-3350-7751-82e9-bb401023e30f`.
2. Physical `h90lan/lan1.log`: Phobos attempt
   `01a2c0c0-6acd-71da-99ea-77d748a413c9`, Artemis session
   `01a2c0c0-6c3e-71c6-99ae-09aa29d5a957`, submission 8. The only
   declaration was a native call. Exact model settlement, zero queued,
   one original input, one tool call and one final assistant reply.
3. After the controller witnessed settlement and separately authorized a
   read, Phobos reconciled with three fresh reads. One fixed follow-up to
   the scripted origin, accepted; the packaged owner panel and destination
   agreed on decision `01a2c0c0-997d-71c6-99ae-0a6369d2acea`. Both servers
   restarted, evidence retained, no second start. Both processes exited 0.

This used an explicit read trigger after settlement, not an unattended
wait. No model decision was answered, and no arbitrary tools were offered.

## ADR 0091 — Native start to unattended real-model notice

`h91/unattended.log`: Phobos Chromium answered synthetic owner start question
`01a2c0c3-eaf0-7307-b903-36e78a7d2772`. The controller then waited for the
origin result, **without** asking Artemis about readiness, reading a log,
forwarding an outcome or issuing another start. Authenticated placement for
attempt `01a2c0c3-e220-7307-b903-36a4fc00eda2` admitted one plugin input on
Artemis, submission 8. Two private local model POSTs and one successful
`report_attempt` call with exact final settlement. No queued inputs.

First read 18,070.96 ms after destination acceptance. One dispatch, zero
`roam.awaitOutcome`, three fresh reads in one reconciliation. The original
Phobos scripted conversation accepted one fixed follow-up. Packaged owner
snapshot and subsequent independent destination audit agreed on decision
`01a2c0c4-1244-7270-ad9a-a95d38a40442`. Both restarted; destination asleep,
then fenced; exits 0/0. Neither a real human approval nor a decision answer.
SSH staged the disposable fixtures and collected assertions, not Mesh traffic.

## ADR 0090 — Disconnected origin, real decision, worker still alive

`h92/disconnect.log`: fresh Phobos → Artemis trial. After authenticated
placement and binding, stopped **only the isolated origin Mesh agent,
browser of multicast discovery and advertisement**; restarted origin Roam
and dropped the volatile receipt and tuple. No outcome read before reconnect.
The original owner snapshot still had its binding but no notice or worker.
No device network setting was changed.

Artemis had one dispatch. Its local provider made exactly two model POSTs.
Attempt `01a2c0c6-19fe-7328-8b7c-02965890f15c` in session
`01a2c0c6-1b9c-7048-9e38-6e9dbd2368b7` reported `input-required`,
submission 8, zero queued. Increasing **only this profile's idle grace**
to 120 s made it possible to independently check the same worker incarnation
and one runner PID at settlement and 34 s later. No active turn inferred.
Both original discovery views could no longer resolve the peer.

After 52,460 ms Phobos used a new discovery registry and restarted trial
agent, not a cached peer. The single stored binding selected the read;
no SSH result or transcript was used for reconciliation. Three authenticated
reads, one accepted follow-up. Packaged owner view and separate destination
witness agreed on decision `01a2c0c6-4868-7048-9e38-6f5545fa68f1`.
Both servers restarted, no second start; destination asleep then fenced;
exits 0/0. This disconnect exercised both discovery expiry and the real
model's decision with a living worker. It was not a nine-hour LAN trial,
a physical network outage, or a suspended tool awaiting an answer.
