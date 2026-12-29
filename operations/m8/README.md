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
