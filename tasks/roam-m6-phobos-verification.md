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

## Integrated M6 transport and physical trial — 28 December 2026

**Isolated pass; release gate still open.** Transport `ddf6737`, integration
`c69fa01`, trial checkout `48b6f82`; the final merge `e0f29c5` adds only
stronger test assertions. Both hosts used Node 26.15.1 and Roam 1.12.0. The
controller checked matching builds of the server, client, TLS and skill modules
before running. Disposable Roam, broker and agent on each Mac, independent
identities, test swarm, fresh temporary CA and distinct IP-SAN client/server
leaves. The normal listener was loopback; the optional remote-only listener
bound the respective LAN address. Stock mDNS publish/browse populated each
registry. SSH carried only harness setup, commands and results, **no forwards**.
No persistent services or routes were changed. Both trial directories were
removed. No live credentials or sessions went into the trial.

- Both hosts listed the other, rejected an incorrect pinned fingerprint, and
  listed the same destination after restoring the correct pin. Listing and
  closed-grant chat did not wake either worker. After explicit grants, both
  directions woke an idle-retired destination. Each owner read back exactly one
  copy of the input, attributed to the expected peer; no refused text. No
  substituted session or mesh job. Withdrawal removed the row and refused the
  old endpoint. Stopping Artemis's disposable listener produced unavailable on
  Phobos. The Chromium pane rendered the expected pinned HTTPS destination.
  The public-facing browser origin was **not** redirected to a test server.
- Merged Phobos gates: recursive build, typecheck, plugin typecheck, lint and
  formatting passed. Workspace run with an isolated home and no `pi` executable:
  882 passed, 4 skipped. Dashboard Chromium: 33 passed. Packaged integration
  and lifecycle: 2 passed, Chromium and real manual terminal enabled. These
  separate local tests include retirement overlap, a missing binding, stale
  discovery, a deliberately wrong advertised address, and no HTTP fallback.
  Artemis reported 11 named transport mutations caught. The CLI test's fixed
  50 ms interruption raced the initial SSE task under load; now it waits for
  peer-specific replay. macOS system LibreSSL generated unsuitable default
  test certificates; explicit SHA-256 and named curves passed all 73 focused
  tests with that binary, without weakening TLS validation.
- Read-only inventory of both loaded launch jobs and agent plists found no
  configured `PI_MESH_INTERCOM_SECONDARY_SOCKET`. Artemis had a primary broker
  socket. This is not permission to claim any socket. Recheck live ownership,
  active jobs and startup probes before any persistent changes.

Outstanding: authorized Viewer vs unauthorized browser at the actual owner
origin, coordinated certificate replacement (invalidating and restoring a pin
is not rotation), physical retirement overlap and terminal controls, and live
rollback readiness including Pocket. The two existing HTTPS routes lead to
persistent Roam data, not these disposable workspaces. Do not repoint them or
install the provider as a shortcut. M6.6 requires separate sign-off.

## Physical follow-up — 28 December 2026, Phobos and Artemis

**Passed in isolation; no persistent canary.** Both Macs ran Node 26.15.1,
Roam 1.12.0 and the packaged provider from the `88bd693` code tree (Phobos
also had the roadmap-only `7e5851e`). The disposable two-host controller
extended the live test fixtures, not the installed plugin. Both agents used
real multicast discovery and remote-only mTLS, isolated primary and secondary
brokers and disposable credentials. No SSH forwarding or production changes.

1. **Browser admission.** Each Mac handed the other its actual navigation link.
   A separate Chromium profile on the destination opened that link as a signed-in
   outsider and as a Viewer. The outsider saw “Not available” at the same URL,
   with no worker start. The Viewer reached the exact workspace on the correct
   host despite equal titles. The browser alone resolved the exact HTTPS host
   name to an ephemeral loopback TLS terminator with a disposable pinned key;
   Roam admitted that host via its stock HTTP host contribution. No system DNS,
   trust store, Traefik or persistent data changed. This does **not** prove a
   production Viewer login through Traefik. Separate normal HTTPS checks of both
   live roots returned 200 with certificate verification enabled.
2. **Replacement, not just pin restoration.** With both trial agents stopped,
   issued new keys and certificates under the same test CA and replaced both
   peer pins. Kept the same mesh IDs, swarm key and TLS endpoints. Restarted
   with fresh disposable workspaces and explicit exports. Both directions
   listed the destination, rejected the old client leaf and old server pin
   separately, and recovered with the new credentials. No HTTP fallback.
3. **Retirement.** Both directions delivered after retirement and during it.
   Held exit of the old PID, observed the admitted relay encountering that PID
   stopping, proved no early demand, released it and observed exactly one
   replacement plus one durable input. A second overlap with withdrawal on
   each side left no replacement; re-export required explicit participation.
4. **Terminal.** A standalone terminal Pi ran on each host. Both were listed
   for chat, not navigation. Phobos sent to Artemis's terminal and verified
   the displayed text. Its fixture-only reply command used current discovery
   and mTLS to reach the Phobos session; owner history contained the reply
   once. After opt-out, incoming and outgoing terminal chat were refused and a
   fresh local entry appeared. Both terminals left the roster. Final checks
   found no extra sessions or job actions. Both trial directories were removed.

**Failure found before the passing run:** the idle primary disappeared while
Roam was still exported. Intercom 0.19.0 schedules a shutdown check five seconds
following last disconnect, including a temporary listing sender. The failing
send reported unknown; no retry was attempted. The successful run kept actual
terminal clients attached. The new packaged regression also observes normal
exit of the withdrawn secondary and recovery at both original paths. A scratch
mutation that treated broker failure as an empty list failed specifically at
“loss of the primary must not return a partial roster”.

Both machines still had running mesh, Pocket, Roam and TLS launch jobs. No
secondary socket variable was shown in the loaded mesh jobs. This is not a
functional Pocket rollback proof or permission to restart. See proposed
[ADR 0041](../docs/adr/0041-roam-broker-lifetime.md) before M6.6.

## M6.6 attended canary — started 28 December 2026

Approved under ADR 0041. Phobos and Artemis loaded the same `3ed49a7` plugin
and CLI bundle. The prior research worker had completed its final turn; closed
that idle worker and verified neither agent had live jobs before switching.
The original launch files remain byte-for-byte unchanged. Temporary launchd
jobs use the same labels, port 7330, worker settings and grants, plus a private
secondary and a LAN-address-only mTLS listener on 17475. Each host generated
its own key. Trial leaves expire **29 December 2026 at 14:29 UTC**.

Both directions passed a signed mTLS list with no Roam exports. This empty
read exercised stock broker shutdown; both trial-owned secondary brokers were
restored and health-probed. Both primary brokers had real terminal clients.
Both Roam servers reported `mesh.federation` loaded and enabled via Apply;
Roam, browser TLS and Pocket process IDs stayed unchanged. Both HTTPS roots
returned 200 with certificate verification. No existing session was opted in.

**Operator evidence:** each agent listed exactly one remote Roam export over
mTLS. Vid confirmed that the Artemis link opened the intended Phobos session.
The destination screenshots show separately submitted messages arriving in
both directions, each attributed to the expected mesh peer, with local model
answers. Neither sender had an authoritative receipt (`unknown`). The second
message was an explicit reverse send, not an automatically routed model reply.

**Phone and withdrawal:** Vid confirmed the exact Artemis conversation opened
on iPhone in authenticated Safari; the installed PWA needed a sign-in workaround.
Vid withdrew Phobos first. Artemis displayed “Host unavailable” after the last
Phobos export disconnected and the trial secondary exited. The primary and
HTTPS were healthy. Restoring only the Phobos trial secondary at its original
path yielded a successful signed mTLS roster with zero Roam exports, while the
reverse read still showed `m6 artemis`. The empty broker exited again after
that read. An unavailable host alone would not have proved withdrawal.

**M6.6 completed and rolled back, 28 December 2026.** After Vid withdrew
Artemis, its idle broker also exited. Restored that trial broker only and
verified zero Artemis Roam exports via a signed mTLS read from Phobos.
Neither agent had live jobs. On both hosts, removed only the canary plugin
and config from the active directories, applied and verified no provider,
then bootstrapped the original unchanged launch files. The first Artemis
bootstrap returned 5; the bounded retry succeeded. Verified the pinned Phobos
cooperation bundle and Artemis stock CLI paths, signed job and Intercom
listings on 7330, no 17475 listener, both trial brokers absent and the
Phobos trial terminal exited. Both live HTTPS roots returned 200 with valid
certificates. Both Pocket nodes answered signed read-only `process.list`
through the Pocket client configuration on Artemis. No Pocket UI turn was
performed. No sessions or credentials were deleted.

This completes the attended trial, **not** approval for unattended deployment.
The idle-broker lifecycle, independent PWA sign-in and lack of automatic chat
receipts or return routing remain limitations.

**Rollback notes:** operator withdraws first. Move only the canary plugin out
of each private plugin root, apply and verify provider removal. Move its
`roam-mesh.json` back out of the server data directory. On each host check
jobs and restore the original launch job with the staged `switch.sh off` in
`~/.pi-mesh/m6-canary/` (refuses live jobs or changed original plist). Check
7330, absence of 17475, terminal, Pocket and HTTPS. End only the temporary
broker and Phobos trial terminal, never the existing primary or user sessions.
Do not treat a reboot as rollback: original plists persist but plugin files do too.
