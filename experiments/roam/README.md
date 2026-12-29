# M6 stock Roam compatibility check

These are isolated M6 checks for [ADR 0036](../../docs/adr/0036-roam-m6-admission.md)
and [ADR 0037](../../docs/adr/0037-roam-m6-relay-admission.md). Do not point any
probe or the [trial plugin](mesh-plugin/README.md) at a live Roam instance.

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

## Packaged relay, native pane and lifecycle

Use the same installed Roam package and Chromium as above, plus the installed
Intercom 0.19.0 and Pi 1.12.0. Run in Bash from the repo root. Replace the three
installation paths if they differ on this machine. The Pi/Intercom imports are
read-only; all peers, broker sockets, credentials, workspaces, model responses
and terminal state are synthetic and disposable.

```bash
repo="$PWD"
stock="$HOME/development/scratch/roam-trial/node_modules"
intercom="$HOME/.pi/agent/npm/node_modules"
pi_cli="$HOME/.pi/agent/install/releases/1.12.0/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"
chrome=/absolute/path/to/installed/chromium
state=$(mktemp -d /tmp/pi-mesh-m6.XXXXXX)
pnpm -r build
(
  umask 077
  mkdir -p "$state/home" "$state/tmp"
  ln -s "$stock" "$state/node_modules"
  node experiments/roam/package-plugin.mjs "$state/plugin"
  cp experiments/roam/{live-m6.test.mjs,manual-terminal.mjs} "$state/"
  cd "$state" || exit 1
  env -i HOME="$state/home" TMPDIR="$state/tmp" PATH="$PATH" \
    CHROMIUM_BIN="$chrome" PI_ROAM_BROWSER_TESTS=1 \
    M6_AGENT_MODULE="$repo/packages/agent/dist/index.js" \
    M6_PACKAGED=1 M6_PLUGIN_ROOT="$state/plugin" \
    M6_BROKER_ENTRY="$intercom/pi-intercom/broker/broker.ts" \
    M6_TSX_LOADER="$intercom/tsx/dist/loader.mjs" \
    M6_PI_CLI="$pi_cli" M6_INTERCOM_EXTENSION="$intercom/pi-intercom/index.ts" \
    M6_PRESENCE_MODULE="$repo/packages/pi-overseer/presence.ts" \
    node --import @earendil-works/pi-roam/v1/testing/register --test live-m6.test.mjs
)
```

The live test starts two independent Roam hosts and pi-mesh agents on one
machine. The Coding **+ → Mesh federation** pane runs in Chromium when
`CHROMIUM_BIN` is set. When `M6_PI_CLI` is set, a separate private `tmux`
server starts a manually launched terminal Pi with the stock Intercom extension.
The terminal uses the existing presence client; its fixture-only slash command
exercises an exact A2A reply. It uses no model credentials. Without these flags,
only the core relay is exercised; a pass does not imply browser or terminal
coverage.

The live test holds the real worker's exit at idle retirement, submits through
mesh, and verifies one replacement worker and one admitted input in the same
history. Withdrawal during this wait and explicit stop do not start a worker.
With both hosts up, the opted-out Roam source refuses chat in both directions
but accepts a new local owner turn. Manual Pi also refuses both mesh directions
and appends a fresh local entry without a model. A disposable mesh job and the
stock session inventories are positive controls for the no-create/no-control
checks. The test reads the destination's history as its owner, not through the
source plugin, and checks credential-free links and offline refusal.

The agent tests separately cover registration proof, revocation between send
and claim, concurrent claims, rebind, TTL and capacity. The live harness also requires OpenSSL 3 and uses temporary
certificates for independent remote-only mTLS listeners on loopback. A physical
two-host trial with actual discovery remains a separate release gate.

## Disposable package lifecycle

The package script requires a new output directory. It includes a Node-only
bundle of the bridge and built mesh client, the server and web facets, public
contract and license. No workspace dependency or agent symlink goes into the
plugin. The harness links stock Roam for its **test driver** and starts its own
agents separately. `M6_PACKAGED=1` adds a cold install under a fresh Roam data
directory's `plugins/mesh.federation`, edits the server facet, applies it, then
restarts and removes it. Each transition checks opt-in against a positive
export, and the final check reads the same session after removing the plugin.

For this isolated build start a private secondary Intercom broker first, then
the disposable swarmed mesh agent with that secondary socket, then Roam. Never
reuse an occupied secondary slot. Put `roam-mesh.json` in the private Roam
data directory, mode 0600. It names `agentPort` (local loopback), absolute
`identityFile`, `swarmKeyFile`, `secondarySocket`, `roamTlsConfig` (path to the
operator TLS file from [deployment](../../docs/DEPLOYMENT.md)), and `origins` (peer ID to
pinned browser HTTPS origin). Only the disposable harness permits loopback
HTTP navigation. Withdraw before removal; remove only the plugin directory
and restart the disposable host. Do not remove its sessions or credentials.

### Broker lifetime is a separate canary check

The packaged lifecycle test now runs **two** stock Intercom 0.19.0 brokers.
It waits for real process exit, not a five-second sleep. A temporary listing
sender can leave the primary empty; final withdrawal can leave the secondary
empty. Loss of either must fail closed. Restoring a broker at the original
path does not require restarting a running agent that already probed that
path. Recovery must not restore a withdrawn session. See the proposed
[attended canary procedure](../../docs/adr/0041-roam-broker-lifetime.md).

## Isolated M7 tests (ADRs 0045, 0048–0078)

Use Node 26 with OpenSSL, a built checkout and stock Roam 1.12.0 dependencies:

```bash
pnpm -r build
ROAM_MODULES=/absolute/path/to/stock/node_modules bash experiments/roam/test-delegation.sh
```

The script uses disposable homes, two loopback Roam servers, a scripted
provider, an ephemeral test CA and loopback agent. It exercises persistent
relationships, reservation, all three explicit outcomes, notification-only
opt-out, restart recovery and separately granted held-turn controls over mTLS. It also checks preauthorized confirmations and a clean cold destination
process replacement with fresh read permission. The paired cold test packages
the actual owner pane and compares its private snapshot with the dispatcher
before and after recovery. Separate cases exercise held confirmation evidence,
a passive local busy-to-idle signal and busy-to-stop suppression, and an intentionally interrupted
private scripted worker under an isolated start fence. The injected
destination adapter and required worker fence belong only to this test. Never
install them in a shared server. ADR 0072 combines one optional bounded remote wait, a fresh authorized read
and the origin's own idle report. It neither polls for publication nor
retries a missed observation. The separate physical trial uses real mDNS;
the loopback test uses a synthetic current discovery record.

The normal suite also checks positive settlement review without an outcome,
private owner history, two separately settled scripted reports and one
unrelated worker Apply before a crash. See ADRs 0073–0077 for the limits.

### Disposable policy test

`ROAM_MODULES=/absolute/path/to/stock/node_modules bash experiments/roam/test-delegation.sh --policy`
runs only the interrupted-start proof plus the ADR 0078 variants. It creates
one temporary tree under the invoking user's home for a trusted path, and
passes stock `testServer` an isolated admin directory. It does not configure
the operating system. If stock rejects a parent directory, stop: never
relax existing permissions for this test. Only disposable local sources are
staged, and the positive staging control is discarded without publication.
A same-name inert operator facet still permits a fork. Do not rely on the
required plugin name for deployment.

### Model and compaction continuity

`ROAM_MODULES=/absolute/path/to/stock/node_modules bash experiments/roam/test-continuity.sh`
checks the same origin through a model switch, manual compaction and restart,
then verifies a late synthetic completion respects notification-only mode.
The normal `experiments/roam/test-delegation.sh` suite also checks this with
an authenticated placement and a separately granted late read over mTLS.
See [evidence and scope](../../tasks/roam-m71-continuity.md).

### Nine-hour cold interval (opt in)

From the same isolated built checkout, use
`ROAM_MODULES=/absolute/path/to/stock/node_modules bash experiments/roam/test-delegation.sh --overnight`.
This selects only the accepted-receipt pair. The parent waits **nine real
hours** after the seed child exits, with no test servers listening, then
starts fresh processes for recovery and duplicate suppression. Keep the
private test tree and dependencies unchanged. Sleep may lengthen the wait.
Check the elapsed diagnostic, one completed case and exit code; the start
line alone is not evidence of recovery. The ordinary suite has no long wait.

### Shared snapshot timing (ADR 0061)

The optional observer binding still requires `observerTlsConfig`, a separately
configured observer agent and an explicit owner share. Leave
`observerReportVersion` unset with old local agents. Only after the local
agent supports ADR 0061, set `observerReportVersion: 2` in the disposable
plugin config to include the source observation time. No automatic retry of
a failed publication. Legacy remote reports remain visible without elapsed
time warnings. The private Overseer contract is now v9 (ADR 0075); navigation stays v1.
