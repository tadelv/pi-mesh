# Dedicated Pocket loopback agent

Run **one foreground process per node** from a built pi-mesh checkout (Node
22.19+ on POSIX). This starts only the mesh HTTP agent, not Pocket, a control
plane, mDNS or a pairing service. It never joins an existing swarm. It binds
only `127.0.0.1`; there is no bind-address option. A remote node needs its
own separately secured loopback transport. Do not expose this port on a LAN.

```sh
node experiments/pocket/service/agent.mjs /absolute/path/to/agent.json
```

Prepare these paths first. Example `agent.json` (only `maxJobs` is optional;
no extras; substitute your own UUIDv4 identities and unused port):

```json
{
  "name": "Node A",
  "peerId": "11111111-1111-4111-8111-111111111111",
  "port": 7471,
  "maxJobs": 10,
  "workspaceRoot": "/srv/projects",
  "sessionsRoot": "/srv/pocket-a/sessions",
  "piBinary": "/opt/bin/pi",
  "credentialsPath": "/srv/pocket-a/control-credentials.json",
  "controlId": "44444444-4444-4444-8444-444444444444",
  "stateDir": "/srv/pocket-a/state"
}
```

To offer several project trees, **replace** `workspaceRoot` with this field:

```json
"workspaces": [
  { "name": "Team projects", "path": "/srv/projects" },
  { "name": "Experiments", "path": "/mnt/scratch" }
]
```

Supply exactly one form. The array must be nonempty, with distinct nonblank
names and absolute paths to existing directories. Aliases of the same root
and nested roots are refused. `workspace.list {}` returns these labels in
order with canonical paths; use the paths, not the labels, to select a project.
Named mode has no default cwd, even with one root. It never uses home or
`PI_MESH_WORKSPACE`. Restart after editing the config. Removed roots no longer
permit launch or resume, even for saved sessions. A redirected or replaced
root is refused until restart. See [ADR 0030](../../../docs/adr/0030-named-workspaces.md).

- Use dedicated, trusted paths. Config and credential files must be owned by
  the runner, private (0600), regular and not links. Their immediate parents,
  `stateDir` and `sessionsRoot` must be owner-private directories (0700).
  Keep state, sessions and keys separate from the existing mesh and outside
  the browsable workspace. As in the [Pocket provider](../README.md), the
  credential must be **outside the account's real home**, even with a custom
  `HOME`. Do not reuse the production credential store.
- Supply an existing mesh credential file with exactly one matching entry:
  `{"credentials":[{"controlId":"<exact controlId>","credential":"<canonical base64 of 32 random bytes>","pairedAt":"<ISO timestamp>"}]}`.
  Provision a distinct credential per node privately, never in argv or the
  config. The daemon generates only an unshared, in-memory swarm key on each
  start. The built server reloads changed credentials; deleting the file
  revokes subsequent signed calls. Keep it single-entry: extra pairings
  added during runtime could access ordinary ungated skills, though only the
  exact configured control ID gets the execution grant. Stop the service to
  close existing streams and jobs before reprovisioning.
- For Pocket's `POCKET_MESH_NODES`, use `id` = `peerId`, `host` = `127.0.0.1`,
  the client-side port, `name`, `controlId` and the absolute path to the
  corresponding private credential file on the **Pocket server**.
- `piBinary` must be an absolute executable, optionally a trusted wrapper.
  `HOME` is set to `stateDir` and `PI_CODING_AGENT_DIR` to `stateDir/agent`;
  provision Pi there or configure the wrapper deliberately. Use a minimal
  service environment: Pi inherits other non-mesh variables. The credential
  grants **code execution as the service user**. Workspace checks select
  projects, not a sandbox. The ordinary local card and handshake remain public.

Wait for `Pocket agent ready on 127.0.0.1:<port>`. `maxJobs` is an integer
from 1 through 64, default **10** (previously fixed at 2). It caps concurrent
jobs on this node, including idle and stopping jobs. The separate per-peer
start limit of six in 60 seconds still applies. Restart to change the cap.
Send SIGTERM or SIGINT for listener and job shutdown. Avoid SIGKILL: detached
child processes can survive it. No job map survives restart.

**Archive** is reversible hiding in Pocket, not a way to free capacity. Use
**Stop** (`process.stop`) to release a slot when the job exits. Pi keeps saved
history. A job stopped before its first turn was saved cannot be resumed.
Resume opens the saved conversation under a new interactive job id; close any
other writer first to avoid corrupting history. See [ADR 0029](../../../docs/adr/0029-pocket-session-lifecycle.md).

## Node-owned subagents

Pi on the execution node loads `pi-subagents` and owns its children. The
client does not supply agent definitions. If a trusted same-user wrapper uses
a separate `PI_CODING_AGENT_DIR`, it can expose the node's existing profiles
without copying them or sharing session directories. With a version of
`pi-subagents` that supports extra scan roots, set this before `exec`:

```sh
export PI_SUBAGENT_EXTRA_AGENT_DIRS="$HOME/.pi/agent/agents${PI_SUBAGENT_EXTRA_AGENT_DIRS:+:$PI_SUBAGENT_EXTRA_AGENT_DIRS}"
```

Use the node user's actual profile path, not a browsable project. The wrapper
must already load the extension. A model override does not define a profile.
New processes inherit this setting; an existing job does not change in place.

To check a trusted wrapper after building, run an opt-in real Pi test:

```sh
POCKET_TEST_PI_BINARY=/absolute/path/to/wrapper POCKET_TEST_PROFILES=scout,worker \
  node --test --test-name-pattern='managed Pi reports' experiments/pocket/service/agent.test.mjs
```

It starts a disposable loopback agent and requires a live `/subagents-models`
result via the paired job, not just a command listing. The test checks profile
discovery, not child execution, completion notifications or remote delegation.

## Optional mesh presence (ADR 0031)

For a trusted same-user installation only. Leave this off to keep Pocket
sessions out of regular mesh discovery. Do not change the Pocket listener,
share its credential file, symlink socket directories or widen execution grants.

1. In the **Pocket Pi wrapper**, keep the dedicated `PI_CODING_AGENT_DIR`.
   Load `packages/pi-overseer` and pi-intercom. Set
   `PI_MESH_PRESENCE_BROKER=secondary` **in the wrapper**, after the spawner
   strips `PI_MESH_*`. The extension needs the user's existing regular mesh
   identity and key under its home, and the regular local agent port. This is
   appropriate only for Pi processes already trusted as that mesh user.
2. On the **regular mesh agent**, set `PI_MESH_INTERCOM_SECONDARY_SOCKET`
   to the absolute path of the wrapper's `$PI_CODING_AGENT_DIR/intercom/broker.sock`.
   Keep its own primary directory unchanged. Start the brokers first; the
   agent probes once at startup. Check for active jobs before any restart.
3. In a new Pocket session, verify the exact Pi ID appears in signed
   `intercom.list` and disappears on opt-out. The regular mesh does not own
   the Pocket job. `intercom.send` still requires its own execution grant.
   If an admitted broker goes away, listing and sending fail closed until it
   returns or the regular agent restarts. Remove both settings to roll back.

## Tests

Run `node --test experiments/pocket/service/agent.test.mjs` after building.
Tests use the built signed control client and a temporary Pi RPC fixture; they
need no real Pi credentials, deployment or discovery. Set
`POCKET_TEST_FULL_CAPACITY=1` to exercise all ten default slots and refusal
of the eleventh job; this waits one minute for the start-rate window.
