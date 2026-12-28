# M6 independent check — 28 December 2026

Target: `d9d9abd` on Phobos and Artemis. **Do not install this revision on
persistent instances.** The findings below apply to this revision, not later
fixes. The primary checkout and the existing listeners are not the trial.

## Local gates on Phobos

- Node 26.15.1, stock Roam 1.12.0, Pi 1.12.0, Intercom 0.19.0, Chromium
  headless shell 1243. Frozen offline install, recursive build, typecheck and
  lint succeeded. `intercom`, `presence` and `roam-admission` Vitest suites:
  40 tests passed. Not the entire suite or Linux CI.
- The [live trial](../experiments/roam/README.md) passed with both the browser
  and manually launched terminal enabled. That trial alone is loopback-only.

## Physical two-Mac trial

A disposable driver reused the live trial's `machine`, `fixture`, `setConfig`,
`browserLink` and destination-history checks. One fresh Roam test server,
agent, broker, temporary home, synthetic credentials and scripted provider per
Mac. A private SSH session forwarded the test listeners in both directions,
with loopback-only binds. The harness inserted the two tunnel endpoints into
its temporary registries. It did not use mDNS, production grants, real model
credentials or live session storage. The first navigation check failed with
403 on a remapped test port. Preserving the original browser port at both ends
passed without disabling host checks. All test forwards were torn down.

- Phobos `01a2bbd2-fa05-7040-beea-11ceb2078ebd` and Artemis
  `01a2bbd2-f943-7541-a520-10b8ae423d91` listed each other by exact peer and
  session link without starting a worker. The Phobos Chromium pane showed the
  exact destination URL. A successful GET is not proof of Viewer access.
- In each direction a closed grant refused before wake. Then the destination
  opened its grant, observed a running worker retire, and the other host sent
  one message. The destination saw its own worker wake, the expected sender
  attribution, and exactly one occurrence of the sent text in local history.
  The refused text was absent. The sender saw unknown delivery as designed;
  never infer exactly-once transport or automatically retry from this result.
- Withdrawing Artemis removed it from the Phobos list; sending to its old
  endpoint was refused. Phobos then withdrew. The terminal leg and destination
  Viewer/outsider checks were not repeated across physical hosts.

## Release blockers and retest

1. Test a send **during** retirement, not only after it. Distinguish an idle
   worker closing from a deliberate stop before consuming the delivery.
2. Reserve the Roam address namespace across brokers and prove no plaintext
   fallback to a primary endpoint with the withdrawn ID.
3. Exercise source withdrawal with a reachable target, fresh local activity
   after opt-out, and positive controls for session/job counts and control
   authority. Re-run local and physical gates on the corrected commit.
4. A general SSH forward to a live agent is **not** an approved deployment
   path. Its TCP connection appears local at the far end. The plugin currently
   filters for loopback peers; normal LAN records are not sufficient. Require
   confidential transport that preserves remote-vs-local admission, including
   negative tests for remote `session.presence` and `intercom.claim`. Keep
   browser origins pinned independently. Do not repurpose the existing
   Traefik browser routes as agent routes. Confirm isolated broker ownership,
   plugin loading, rollback and opt-in defaults before any persistent install.

## Corrected revision — `1ab92b6`

Findings 1–3 above were addressed on Artemis. Phobos rebuilt the corrected
revision and passed 41 targeted tests and the strengthened Chromium/terminal
trial. The idle-retirement overlap is exercised by the local harness. The
separate temporary SSH trial then passed on the two Macs with the corrected
code: both live rosters, closed grants without wake, two directions of chat
**after** retirement, each destination's attributed history, the Phobos pane,
and refusal of the withdrawn Artemis endpoint. The fixture used scripted
responses and manually populated registries. It was not a persistent fleet
transport or a test of the actual desktop installations. Finding 4 remains
open. No permanent tunnel or deployment was authorized by this test.

## Navigation and packaging follow-up (Phobos, 28 December 2026)

With ADR 0040 implementation `314bde8` plus the disposable package build,
stock 1.12.0 `plugin check` reported no findings. Both live tests passed
(Chromium and manual Pi enabled; no skips). A separately copied v1 contract
read two same-title hosts with distinct identities and only one pinned origin.
Missing/wrong-version providers can wait indefinitely, so the consumer bounds
acquisition as well as reading. Viewer, unexported and withdrawn sources were
refused. Replacing the generation check with a check for *any* active export
in a temporary copy failed specifically at “withdrawal during a read discards
even a successful old response”. The unmodified build passed again.

The packaged plugin loaded from the disposable user plugin directory without
an agent symlink or config environment override. Apply and server restart each
cleared a proven active export. Re-export succeeded after both; withdrawal,
removal and restart left the original session readable and no mesh provider.
This was a synthetic, loopback-only run, **not** confidential LAN or canary evidence.
