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

## Navigation v1

Import `MeshNavigation` from `@pi-mesh/roam-trial/contract.ts`. Acquire it
with `{session}` for the active local conversation, then call `list({}, ctx)`.
Bound the acquisition as well as the read: an absent provider or unsupported
version can remain pending. Clear previous links and show unavailable on failure;
never fall back to a broker, a chat operation or another peer. Each peer returns
`available` and `sessions` (stable `session`, exported `title`, optional `href`).
Use `(peer, session)` as the key. An available peer may have no exported sessions.
This is a snapshot, not an authorization grant. Refresh before reuse. The pane
clears snapshots on refresh, visibility change and after 15 seconds.

Only the server reads `roam-mesh.json` in the Roam data directory. There is
no configuration environment override. The live test uses temporary directories.

## Receipts and explicit replies

`accepted by Roam` confirms stock input acceptance, not a model response.
`unknown` can mean a response was lost **after** admission. Never resend to
check. Terminal receipts are separate.

For an exported Roam recipient, select **Allow one explicit reply** when
composing. At the destination choose **List reply addresses**, select the
verified source session and timestamp, and compose a new message. The pane
retains up to eight recent offers during participation. A reply expires in ten
minutes or sooner on withdrawal or restart. Sending requires a new reverse
grant check. No automatic answer, copied transcript or chained offer.

## Mesh Overseer (read-only)

Use Coding → + → Mesh Overseer. The local snapshot shows the main conversation
and registered non-archived subagents from the session's last stock report.
The worker and each reported turn have separate states. The actionable Inbox
count is for this signed-in person on this installation, not a pending decision
attributed to a task. Time warnings use the same evaluator as pi-overseer.
Reports lack cost, token usage and consecutive attempt history; missing data is
not a zero or an all-clear. Remote links require participation and still grant
neither run visibility nor control. This pane cannot send or start work.

With the separate observer binding configured, the owner of an exported
session can choose **Share one snapshot**. This publishes only the worker
state, conversation IDs, turn states and times to all approved observer peers
for at most 15 seconds. The pane refreshes reads, never shares automatically.
No observation is a control grant. Withdraw to invalidate the export.
Only set `observerReportVersion: 2` with a local agent supporting ADR 0061.
That enables elapsed time warnings at the source snapshot time for compatible
observers. Legacy snapshots provide status without time warnings.

## Conversation records

The owner-only **Mesh Overseer** snapshot shows the current main conversation's
attempts and recorded notifications in independent pages of 50. Use Next or
First for either list. Reset evidence pages after a reload or expired cursor.
Page tokens never confer access. Expand an assignment to see its recorded
policy, decision ID (if any) and follow-up delivery, even if the notification
is on a different page. A retry has its own delivery. A later revision of the same decision does not add another notification. Follow-up
state describes delivery to the origin, not success at the destination.
`pending` is outside the worker inbox; `reserved` and `unknown` must not be
retried. `accepted` is evidence of input acceptance, not an answer. Reads do
not consume notifications. These records are never sent by **Share one
snapshot**. There is no live execution or continuation adapter in this package.

**Previously observed: needs review** means the destination verified a
normal answer without a report and released that fact to the origin. It is
not a current observation, nor proof of success or failure. It never prompts
the agent. A later explicit outcome takes precedence. The pane reads only
local history; it does not request new evidence or renew access.

The recorded attention counts cover the visible **attempt page**, not the
notification page, pending approvals or current worker state. Input requests
can include superseded attempts. Unconfirmed delivery covers uncertain
dispatch and reserved or unknown follow-ups. A row can contribute to more
than one count. Decision IDs and recorded follow-up dispositions are visible
without expanding the assignment. An accepted follow-up is not an answer.

**Last recorded locally** shows when the originating server recorded the
review or latest outcome revision (UTC). Repeated reads do not refresh it.
It is not the time of remote activity, delivery or contact. Older records
can show **Time not recorded**. Use revision, not clock order, to distinguish
successive reports.

Remote reports expire independently. **Snapshot expired** means the pane
removed that session's worker and run information while the rest of the
same authorized roster is still valid. It does not mean stopped, failed or
idle. A fresh roster has no memory of expired entries. Existing navigation
is not an attempt binding or an observation grant.

**Share for one minute** is optional. The active owner pane samples this
session about every five seconds, up to 12 times. It stops on hide, closure,
loss of the observation or export, an unconfirmed update, or **Stop sharing
updates**. A sent report can remain visible for 15 seconds. Returning to the
pane does not resume sharing. This is session status, not proof about an
assignment, and never enables delegation or control.
