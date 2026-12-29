# M8 fixed-check release

**Inactive package, not the general Mesh agent or a Roam plugin.** ADRs
0108–0109. No application of trial plugins, model credentials, service
replacement, production execution grants or `launchd` auto-start. Do not
install the experimental operator, test owner login or fake model on a Roam
host. Only the standalone Pi child uses the deterministic offline provider.

## Build and check

From the repo with the pinned stock Pi 1.12.0 installation and Node 26.15.1
on macOS, use `pnpm -r build`, then `node operations/m8/build.mjs <new-dir>`.
`CODEC_RELEASE=<new-dir> node --test operations/m8/release.test.mjs` uses a
private temporary HOME, loopback and fresh CA. The second launch is expected
to refuse the spent grant. `experiments/roam/test-rpc.sh` additionally checks
expiry with a real outstanding Pi dialog. Never point a test at a user's data.

## Deployment boundary

Install a new release under `~/.local/share/pi-mesh-m8/releases/` named by
the SHA-256 of `SHA256SUMS`, verify this digest independently plus every
manifest entry. Private root, `state/` and `state/spent/` are local to the
account, mode 0700. Preserve this ledger across package changes. Shipping
files does not arm a grant. Do not use the installed service until an
independently authorized production origin and supervision exist.

- `launch` clears the child environment and reads one operator-provided
  record from a protected pipe through EOF. Never supply secrets via flags,
  env, logs, the browser or a shared directory. Never use a personal pairing.
- `destination.mjs` accepts a dedicated control and node UUID, nonce,
  expiry in epoch milliseconds, one fresh control credential, destination
  and client address/leaf pins and local PEM material. It emits only a ready
  record with the nonce and newly allocated project, then a close disposition.
  The controller must pin the exact project, nonce, identities and deadline.
- `origin.mjs` is a private transport library, **not an authorization UI**.
  Only a trusted server controller can hold it; it does not persist attempts,
  enforce owner decisions or place continuations. Never expose it as a tool
  or generic HTTP proxy. Nothing here authorizes arbitrary shell commands.
- On cancellation revoke the origin first. Shut down only the identified
  dedicated process; check `closed`, absence of its listener and matching
  Pi exit. `unconfirmed`, missing evidence or a lost response means stop
  and inspect, not replay. Lease expiry is independent of origin connectivity,
  not protection against server crash. No automatic rearm or restart.

Rollback of an inactive release means leaving it unselected. Retain receipts,
spent markers and existing services. No host configuration change is needed.

## ADR 0110 — Phobos origin

The release alone remains inactive. The separately deployed `mesh.codec`
plugin provides `artemis_codec_check` only for an owner-approved check in a
private main under the pinned pi-mesh project. Do not use shared sessions.
After staging in the Pi's own plugins folder the owner can Apply when idle;
no Pi version change or Artemis restart. Check `mesh.codec` is loaded before
asking for a run. Do not Apply from the conversation rolling out the plugin.

1. In a fresh private Phobos pi-mesh session, ask for `artemis_codec_check`.
2. In Inbox approve Start once. The server provisions a one-use Artemis
   service only after this decision, using the fixed supervisor over SSH for
   operator staging. All signed control and evidence travel directly over
   mTLS. No SSH agent or port forwarding. No general shell or model choice.
3. In Inbox on desktop or phone choose Steer once, Abort run, Stop job or
   Do not authorize. Steering requires a separate Run tests once decision.
   Each decision lasts 105 seconds. A late answer may be refused.
4. Return to the same conversation. A verified result comes back through the
   pending tool call, not a second queued prompt. No replay. A lost result
   is unknown; inspect before taking any other action. Do not remove markers.

`operations/m8/pack.mjs` bundles the origin with an explicit server directory,
project and owner. `operations/m8/supervisor.mjs` must already be installed on
Artemis under its hash, with the fixed manifest-pinned release. Base tests:
`ROAM_MODULES=<stock node_modules> bash operations/m8/test-origin.sh` checks
shared denial and private decline with stock Roam. `M8_HARDWARE=1` instead
provisions a real one-use cross-host job, so only run with explicit scope.
