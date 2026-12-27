# M6 stock Roam compatibility check

This is evidence for [proposed ADR 0036](../../docs/adr/0036-roam-m6-admission.md),
not a federation implementation or a deployment guide.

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
   and gets the scripted response. Do not use the routed API for mesh chat.

Mutation controls on scratch copies: sign in as the admitted Viewer where the
test expects denial (the denial clause fails); omit the actual stock `send`
(the worker-start clause fails). Neither mutation changes an installed package.

This does not prove cross-machine routing, offline-host behavior in a mesh UI,
Roam lease participation or opt-out, or chat with a real manual terminal Pi.
Those require M6 runtime implementation after the admission decision.
