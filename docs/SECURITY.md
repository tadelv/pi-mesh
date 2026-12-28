# Security model

## Threat model

We assume an adversary on the same LAN who can:

- Observe mDNS traffic.
- Connect to any listening TCP port.
- Send arbitrary A2A messages.

We do **not** assume the adversary can break HMAC-SHA256 or read the
swarm key file from disk.

## Network profiles

pi-mesh is POSIX-only for now. Windows is not supported: the swarm key
permission model relies on POSIX file modes, which Windows reports
synthetically.

The `lan` profile (the default) is the only one implemented: the agent
advertises via mDNS when a swarm key is present, and accepts inbound peer
connections.

`--profile public` is a **documented intent, not a feature** (ADR 0004). It is
refused today: `start` and the client commands fail with "trusted
control-plane discovery is not available yet". It is listed under
[Someday](../README.md#someday) rather than presented as a mode you can use.

## Swarm key

**Format:** base64-encoded 32 bytes (256 bits).

**Generation:** `pi-mesh-agent keygen > ~/.pi-mesh/swarm.key; chmod 600 ~/.pi-mesh/swarm.key`

The `chmod` matters: a bare `>` creates the file with the shell's umask
(commonly `0644`), and an agent refuses to load a key that any group or other
user can read. Use an explicit `chmod` rather than a `(umask 077 && ...)`
subshell, which is not portable to every login shell - in fish, `( ... )` is
command substitution rather than a subshell.

**Storage:** `~/.pi-mesh/swarm.key`, no group or other access (`0600`
recommended; the loader rejects anything with group or other permission bits).

**Distribution:** manual, out-of-band. Copy the file to each device.
Future: `pi-mesh-agent join <code>` for QR-based sharing.

**Usage:**

1. **Advertisement gate.** No swarm key → no mDNS advertisement.
2. **Peer authentication.** Challenge-response HMAC over a nonce
   transcript (see PROTOCOL.md).
3. **Request authentication.** The handshake proves the key but issues
   nothing. Every subsequent request carries its own nonce, timestamp and
   HMAC, so there is no token to capture and replay (ADR 0007).

The swarm key is **not** used for message encryption in v1. Ordinary LAN traffic
is plaintext HTTP and relies on a trusted LAN. The optional [Roam binding](#optional-roam-mtls-binding-m6)
encrypts only its restricted traffic, not the default LAN profile.

## What swarm membership grants

Joining the swarm is a real grant, not just a discovery shortcut: **any member
may read this agent's session list, session content, and live session
streams.** That follows from the shared-key model, and it is stated here
rather than left to be discovered.

**It does not grant execution.** Process control and steering are a separate,
larger grant that each machine makes locally (ADR 0008): `process.spawn` and
`session.steer` are denied by default and refused with `-32102` unless the
machine has explicitly allowed that peer to execute. Start with
`--allow-execution` (or use `PI_MESH_ALLOW_SPAWN` as the lower-precedence
service-manager fallback); the flag wins when both are present. A stolen swarm
key should therefore yield read access, not code execution.

That distinction is not conservatism about peers. Pi is not a sandbox - its
`security.md` says so directly: built-in tools read, write, edit and run shell
commands *"with the permissions of the pi process"*, and project trust *"is
not a sandbox and it does not restrict what the model can ask tools to do"*.
A spawned Pi is therefore arbitrary code execution as the agent's user. The
key is a file on every member, so treating membership as authority to execute
would mean compromising the least-maintained device yields code execution on
the most valuable one.

Stopping is deliberately ungated: `session.abort`, and `process.stop` for a
job the agent started, are allowed to any member. `process.stop` never accepts
a bare PID, so a peer cannot signal arbitrary processes.

**One limit to be clear about.** The optional peer list supplied to
`--allow-execution=<peer-id,peer-id>` (or its environment fallback) is a
convenience, not a security boundary: a claimed `peer_id` is not authenticated
(ADR 0007), and every member holds the same swarm key, so a malicious member
can claim an allowed peer's ID. It scopes *your own* agents, and it is the
machine-wide opt-in — not the list — that keeps a stolen key from becoming code
execution.

## Boundaries and accident guards

The swarm key and per-request HMAC are the mesh's authentication boundary:
anyone holding the key is a trusted member and can call the other members'
read skills. The execution gate is an explicit local grant, not a sandbox.
The child environment inherits the parent's credentials and tooling except for
`PI_MESH_*` mesh secrets; that exclusion prevents the swarm key from being
handed to a child, but is not isolation. `--no-approve` prevents project-local
extension CODE from loading; it does not restrict what the spawned session can
do.

`PI_MESH_WORKSPACE` is optional and defaults to the user's home directory. Its
realpath containment check is an accident guard and project selector: it
rejects accidental `..` and outside-resolving symlink paths, but a spawned Pi
can leave the directory at will. Neither the environment exclusion nor the
workspace check is a security boundary. Real process isolation requires a
systemd scope or a container, which is the M3 answer.

## Pairing with the control plane

The control plane does not share the swarm key. It pairs with each
agent separately and then holds a per-agent credential (ADR 0011):

1. Control plane mints a short-lived token (TTL 10 min, single use, base64 of 32
   random bytes) and prints it.
2. User runs `pi-mesh-agent pair <token>` on the target device.
3. The agent and control plane prove knowledge of the token with an HMAC
   challenge over the handshake transcript (see `docs/PROTOCOL.md`). **The token
   is never transmitted**, so a passive LAN observer learns nothing replayable; a
   plaintext bearer POST would have handed the credential to anyone sniffing
   HTTP.
4. Both sides derive the same credential, and subsequent requests are signed with
   it exactly as swarm requests are signed with the swarm key. The agent verifies
   a control plane's id against its credential and does not fall back to the swarm
   key.

Revoking an agent from the control plane invalidates its credential without
affecting mesh membership. Note the limit in this revision: there is no
revocation UI. Removing the pairing invalidates it only once the agent's
`~/.pi-mesh/control-credentials.json` entry is removed as well; the credential is
stored in the control plane's SQLite database and on the agent, **unencrypted**,
protected by file mode `0600`. Encryption at rest is deferred and stated here
rather than implied.

The pairing token is typed on the command line and can therefore land in shell
history on the target device. Redacting it from history is the operator's job in
this revision.

### Dashboard access

The control plane's HTTP listener is LAN-facing (it is advertised over mDNS), so
its `/api/*` routes require a **dashboard token** generated on first run and
stored in the control plane's database. Without it, anyone on the LAN could mint
a pairing token and read every paired agent's sessions. The token is accepted as
`Authorization: Bearer`, `X-Pi-Mesh-Ui`, a query parameter or a cookie, and it is
compared in constant time. There is one token and one operator; there is no
account model.

The token is deliberately **not** put in the dashboard URL, and `serve` does not
print it. Read it with `pi-mesh-control-plane token` (or `serve --print-token`)
and paste it into the page, which keeps it in `localStorage` and sends it as a
header. `?token=` is still accepted for a hand-made request, but nothing the
dashboard does writes the token into a URL - so it is not handed to browser
history, a referrer or a proxy log by default (ADR 0014).

### Dashboard control is execution

The dashboard can start, steer, stop, abort and resume sessions on a paired agent
(ADR 0013). Resuming a saved session calls the agent's gated `session.resume`
skill for the selected, verified session; it never supplies a filesystem path or
attaches to an external TUI. Before each attempt the dashboard requires an
unchecked inline confirmation warning that another Pi TUI may concurrently
write the file, corrupting it or losing conversation history. Direct peer calls
must explicitly set `acknowledge_concurrent_writers: true` as well; this is an
accident guard, not proof an external writer has exited. Prompting the session
shown in the transcript is the **same gated `session.steer` call**, not a new session-addressed grant: the dashboard resolves
the selected session to a confirmed running job, and the agent's local execution
opt-in remains decisive (ADR 0016). A matching new user turn in the transcript
is observation, not proof that this dashboard request caused it; neither the
session log nor the agent reply names the writer. An accepted steer without an
observed turn remains unconfirmed, never silently labelled delivered. That does
not weaken the boundary, but it moves it:

- Starting, resuming and steering still require the **agent's** local opt-in. A machine
  started without `--allow-execution`, or with the control plane's id not in its
  list, refuses the dashboard with `-32102` and starts nothing. **Pairing alone
  never grants execution**: it authenticates the control plane (ADR 0011), and
  authentication is not authorisation.
- The **dashboard token is therefore a conditional execution grant**. Protect it,
  and protect the control plane's database, which holds the token and the
  per-agent credentials: a stolen token against a machine that opted in is code
  execution. Stopping and aborting remain ungated (ADR 0008 §5), so any dashboard
  token can reduce activity on a paired agent.
- Two independent grants must agree - the token to *ask*, the opt-in to *allow* -
  and neither is sufficient alone.
- **Execution requires a confidential request** (ADR 0014). A request that
  arrived in the clear over the network - not TLS-terminated and not from
  loopback - is refused with `403 confidential_transport_required`, and **no
  agent is contacted**. So a dashboard request captured off a plaintext LAN
  grants nothing: replaying it fails the same check. This is what replaces the
  proof-of-possession the mesh uses (ADR 0007), which a browser cannot perform on
  an insecure origin because WebCrypto is unavailable there.
- Reading is not restricted this way. Plaintext session disclosure is the known,
  accepted cost of v1; plaintext execution is not.
- `--allow-insecure-execution` (or `PI_MESH_ALLOW_INSECURE_EXECUTION=1`)
  restores execution over plaintext for a LAN you have decided to trust. It is
  off by default and warns on startup.

### The model, command and status surface

Choosing a model, reading a session's status and listing its commands ride the
same grant and add no new opt-in:

- **Choosing a model is a provider and a bill.** `session.set_model` and
  `process.spawn {model}` are gated exactly as `session.steer` (`-32102` when the
  machine has not opted in). A caller names an exact `(provider, model_id)` that
  the **agent** compares for equality against a fresh catalog from that machine's
  own Pi - never a free string or a fuzzy pattern - so a peer cannot redirect work
  to a provider the machine did not configure. The choice spends the operator's
  money with a provider the machine already trusts and grants nothing beyond
  execution (ADR 0017).
- **The status readout reveals Pi's own numbers** - current model, token usage,
  cost and context usage - for a job the caller names. It is an ungated read, and
  the status path never sends `set_model`.
- **The command list reveals resource names only.** `session.commands` returns
  the `name`, `description` and `source` from `get_commands` for one running job,
  with Pi's absolute `sourceInfo` paths stripped. It is an ungated read and a list
  of names, not a grant: a listed name is not a promise it will act. The dashboard
  sends the box's text as ordinary input, Pi decides whether a command expands, and
  the UI never reports a command as executed.

## What the swarm key protects against

- Rogue peers joining the mesh.
- Passive observers forging A2A messages, and replaying an observed request
  against a *different* agent. (This is why requests are individually
  authenticated rather than carrying a bearer token: a captured token would be
  replayable, which would break exactly this guarantee. It is also why the
  signed transcript names the recipient as well as the sender - replay state is
  per process, so a request that did not name its addressee would be a fresh
  nonce at every other member.)
- Agents advertising by accident: a machine with no swarm key publishes nothing.
  (The `public` profile, which would also refuse inbound, is not implemented —
  see [Someday](../README.md#someday).)

## What it does not protect against

- Eavesdropping on session content (plaintext HTTP).
- **On-path denial of pairing.** The pairing exchange is plaintext HTTP like the
  rest of v1, so an attacker who can inject packets can drop or replay the
  pairing POSTs and deny a pairing. That is the same denial as dropping any
  packet; direction-separated proofs (ADR 0011) stop a *passive* observer from
  replaying the token, and the success response carries no credential either
  way. Closing this needs Noise or TLS, which is deferred.
- Malicious peers who already possess the swarm key. Such a peer is fully
  trusted: it can claim any peer ID (a claimed ID is a routing label, not an
  authenticated identity - see ADR 0007), and it can replay a captured request
  against the agent that request was addressed to.
- Physical access to a device with the key on disk.

## Dialing a peer by address

Discovery is the ordinary way to resolve a peer, but some networks block
multicast entirely (corporate Wi-Fi, guest networks, most cloud VMs, and any
setup where the two devices are on different subnets). `--peer-host` dials an
address directly and skips discovery:

```
pi-mesh-agent sessions --peer-host box.local:7330
pi-mesh-agent call session.list --peer-host 10.0.0.7
```

This is **not** a weaker path. Every signed request binds the recipient peer
ID into its transcript, so the client must know that ID before it can sign
anything — and it learns it from the handshake, not from a flag. The server's
challenge is an HMAC over a transcript that names the server, so a peer that
produces a valid challenge has proven swarm membership for the ID it claims.
That is strictly stronger evidence than an mDNS TXT record, which carries no
proof at all.

An address is therefore never taken on trust: a host that holds a different
swarm key (or no key) fails the challenge check and the command exits `11`
without sending any request. Beware only that, as with discovery, `--peer-host`
proves *membership*, not that the peer is the machine you meant — on a network
where anyone can answer for an address, so can anyone holding the swarm key
(see "What it does not protect against").

## Sessions as mesh actors

The Pi package ships a `mesh` tool that lets a session discover peers, hand a
task to one of them, and follow, steer or stop the work it started. Its
authority needs stating because the actor is new, even though the grant is not.

- **The authority is the machine's, not the session's.** The mesh has no
  per-session principal: requests are signed with this machine's swarm identity,
  so a session's calls are indistinguishable from the agent's own. A session
  gains nothing a holder of the swarm key did not already have (ADR 0007), and
  losing control of a session is losing control of what this machine is trusted
  to do.
- **Authorization does not travel.** Being allowed to drive a session - the
  dashboard token (ADR 0013) or simply owning the terminal it runs in - is not
  authorization for that session to execute on other machines. Each destination
  decides for itself with its own `--allow-execution`, and a destination with
  the gate closed refuses `-32102` and starts nothing.
- **The tool cannot be aimed.** A peer id is resolved through the local agent's
  own `mesh.peers` listing, and the client verifies the peer's identity against
  the claimed id during the handshake, so a session cannot make the tool sign a
  request for an address it chose. A peer that answers under someone else's id
  fails authentication.
- **It opens nothing.** No listener, no route, no new credential path: the tool
  uses the same signed client and the same credential loaders as the agent. With
  no swarm key on the machine every action refuses before a request is
  constructed, and local oversight is unaffected.

## Isolated Roam relay (M6)

[ADRs 0036 and 0037](adr/0037-roam-m6-relay-admission.md) do not add a
principal, credential, listener or execution grant. A Roam installation owner
must export each session explicitly and pass current owner and session-access
checks to use its mesh panel. The destination applies its ordinary
`intercom.send` gate on admission and again on claim for the **original**
caller, not for the local claimant. Its existing Roam login and viewer grant
still govern every navigation link.

The secondary Intercom socket is not an authentication boundary. A broker
frame contains an opaque notice but no submitted text, caller data or
registration proof. Roam claims over the actual loopback socket with the
agent's local swarm identity and independent per-export registration evidence.
The agent rechecks lease and epoch, checks the original grant and consumes once
before releasing data. The Roam facet accepts only that data and rechecks local
consent, existence and explicit stop before calling stock Roam, including
when an admitted message waits for idle retirement. The reserved Roam ID
namespace cannot become a plaintext primary address or a legacy name alias.
Unsolicited, expired, stale and repeated notices do not authorize a wake. No request via
presence or the panel can invoke process control. An uncertain reply can follow
successful placement or a lost message; do not retry automatically.

[ADR 0043](adr/0043-roam-chat-receipts.md) adds an opt-in receipt, not another
wake path. Only a successful claim can release a separate, unpredictable
one-use ack token for that exact admission. After awaited Roam input placement,
the current facet returns it with the original notice, endpoint and private
instance via the same signed actual-loopback boundary. The agent checks the
same active export generation, current endpoint epoch and original sender's
current grant before recording proof. The capability and proof are bounded,
short-lived and volatile; neither is exposed to the broker, remote callers,
models or browsers. A broker receipt is never an acceptance; ack never places
input. `accepted` is not model completion, and missing proof is not a reason
to retry.

**Identity limit:** a mesh peer ID is a claim bound into a proof of shared
swarm membership, not individual peer authentication (ADR 0007). Known paired
controls remain a separate kind. The relay neither makes peer allowlists a
security boundary nor isolates a compromised local account that can access
mesh credentials. Local registration, claim and ack use only the ordinary
authenticated loopback path.

## Optional Roam mTLS binding (M6)

[ADR 0039](adr/0039-roam-confidential-transport.md) adds an opt-in listener to
that same destination agent, not a second peer or a proxy. Node terminates TLS
and verifies a separate, operator-managed CA and certificate chain. Each exact
mesh ID has a distinct approved leaf fingerprint. The inbound leaf must match
the claimed swarm ID on both handshake steps and on every RPC. The outbound
client verifies the configured endpoint's name and leaf fingerprint before
proving the mapped A2A identity. Discovery is a freshness requirement, not a
grant, identity proof or source of TLS addresses. Browser-origin settings and
browser credentials are unrelated.

The binding is always remote, including on loopback; forwarding headers do not
participate in that decision. TLS alone authorizes neither a skill nor
execution. The only skill surface is list and exact send, with unchanged
presence, admission and execution checks. No registration, claim, ack, alias
send, streaming, task or lifecycle control. In particular, possession of a mesh leaf
and swarm key does not turn a remote connection into the local relay facet.

This does not harden the ordinary HTTP listener against a compromised swarm
member, or isolate a compromised host or operator config. Keep the listener
on an intended private interface and restrict its clients at the network layer.
There is no certificate discovery, unpinned fallback, automatic certificate
rotation or online certificate revocation for this binding. Plan to replace or
remove a leaf pin and restart the affected listeners and clients. The ordinary
HTTP binding remains available for legacy peers but is never a fallback for
an unavailable Roam TLS target.

## Revocation

To revoke a compromised swarm key:

1. Generate a new key: `pi-mesh-agent keygen > ~/.pi-mesh/swarm.key` then
   `chmod 600 ~/.pi-mesh/swarm.key` (the loader refuses group or other access,
   so the `chmod` is required — a `>` alone creates the file `0644`).
2. Distribute to trusted devices.
3. Restart agents. Peers with the old key will fail the handshake and
   be removed from the registry.

There is no online revocation list in v1.

### Return addresses (ADR 0044)

Treat tickets as private routing data. They are scoped to a live export, an
exact destination and its pinned mTLS peer. No ticket in the broker, browser,
transcript, logs or navigation. Access to an installation's agent, plugin and
peer credentials remains one trust domain: the remote installation attests its
responding endpoint, not the identity of a particular human. A ticket neither
permits execution nor prevents independent chat that is already authorized.
The reverse `intercom.send` still requires its own live authorization. A
withdrawal or restart invalidates pending routes. Issuing an address does not
authorize sharing history, forwarding model answers or starting a delegation.

### Overseer observer profile (ADR 0047)

The optional separate observer certificate map is the operator-approved read
audience for explicitly shared reports. A single share is visible to **all**
those authorized observers; select that audience independently of chat. The
observer listener denies all other skills, including ordinary list/send,
publication and every execution path. It does not expose a card or accept
streams. The local publication check still requires actual loopback, the
local peer proof, current export instance and broker epoch. Never send inbox
contents, error details, titles, costs or transcripts in a report. A person
may have no eligible shared observations despite an active chat roster.
