# Mesh federation (isolated trial)

Open the Coding session’s **+ → Mesh federation** pane as the Roam owner.
Explicitly export the existing session, list participating sessions, and send
chat to an exact mesh endpoint or open a Roam row on its owning host. The link
is not an invitation and conveys no access. **Withdraw session** immediately
closes the local endpoint and withdraws its mesh lease. Local Roam sharing and
chat are unaffected.

This is an isolated Roam 1.12.0 trial, not an installed or published extension.
The [trial instructions](../README.md) exercise it with disposable loopback
agents and brokers. Export consent is volatile: restart, reload or loss of the
agent lease requires explicit re-export. This plugin exposes no worker, agent
or control tools. A broker notification is not a delivery receipt; never
retry an unknown result automatically.
