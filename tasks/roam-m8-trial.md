# M8 — Daily-driver trial record

**Disposable viewers online, 2026-12-29. No production trial or cutover authorized.**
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
