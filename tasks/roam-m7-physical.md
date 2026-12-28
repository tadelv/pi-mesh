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
