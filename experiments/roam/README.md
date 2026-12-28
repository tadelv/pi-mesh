# M6 stock Roam compatibility check

These are compatibility checks for [ADR 0036](../../docs/adr/0036-roam-m6-admission.md)
and [proposed ADR 0037](../../docs/adr/0037-roam-m6-relay-admission.md), not a
federation or deployment guide.

## Run (about 9 seconds on Artemis)

Use the existing Roam **1.12.0** package, Node **26.15.1** or later for this
probe only, and the path to an installed Chromium binary. Run from repo root in
Bash. No package install, service start, model credentials or live data required.

```bash
stock="$HOME/development/scratch/roam-trial/node_modules"
chrome=/absolute/path/to/installed/chromium
state=$(mktemp -d /tmp/pi-mesh-roam-m6.XXXXXX)
(
  umask 077
  mkdir -p "$state/home" "$state/tmp"
  ln -s "$stock" "$state/node_modules"
  cp experiments/roam/stock-m6.test.mjs "$state/"
  cd "$state" || exit 1
  env -i HOME="$state/home" TMPDIR="$state/tmp" PATH="$PATH" \
    CHROMIUM_BIN="$chrome" PI_ROAM_BROWSER_TESTS=1 PI_ROAM_SHOTS="$state/shots" \
    node --import @earendil-works/pi-roam/v1/testing/register \
    --test stock-m6.test.mjs
)
```

The stock test harness creates and closes real Roam servers on `127.0.0.1`
with their own workspace, SQLite state and workers. Test sign-ins are local to
the test instances. The model is scripted in-process by the installed test
plugin. The probe does not run with a live Roam service or reuse its sessions.

## What the assertions cover

1. Two Roam instances have independent state and same-title sessions. An owner
   opens the source session as a positive control. A signed-in person without a
   role is denied the exact destination arrival URL without a worker starting;
   a Viewer opens the same destination URL with no credential in it.
2. A real destination worker retires. Stock `SessionControl.send` of plain text
   then starts a new worker for the same existing session; it places an input
   and gets the scripted response. This is the expected wake after mesh admission.

Mutation controls on scratch copies: sign in as the admitted Viewer where the
test expects denial (the denial clause fails); omit the actual stock `send`
(the worker-start clause fails). Neither mutation changes an installed package.

## Stock Intercom check

After `pnpm -r build`, use the installed pi-intercom **0.19.0** broker and its
installed TSX loader. Run from repo root in Bash; edit the two installation
paths if needed. The test starts its own stock broker on a temporary Unix
socket and uses only disposable endpoints (no terminal sessions or LAN).

```bash
M6_BROKER_ENTRY="$HOME/.pi/agent/npm/node_modules/pi-intercom/broker/broker.ts" \
M6_TSX_LOADER="$HOME/.pi/agent/npm/node_modules/tsx/dist/loader.mjs" \
  node --test experiments/roam/stock-broker-m6.test.mjs
```

A live exact pin works. Disconnecting its target leaves a mailbox: stock 0.19
ignores the supplied pin when `to` names that disconnected ID and can deliver
instead to a live same-title session in the same directory. With a blank `to`
that cannot be a registered ID, the negotiated exact path refuses the departed
endpoint. Separate connections can also register the same sender label: broker
metadata does not prove who passed a mesh grant.

These checks do not prove cross-machine routing, offline-host behavior in a
mesh UI, Roam lease participation or opt-out, or chat with a real manual
terminal Pi. Those still require the Roam integration.
