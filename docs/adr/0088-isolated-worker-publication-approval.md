# ADR 0088 — Stock worker approval of an isolated completion declaration

In a separate disposable assignment, require an actual destination-side
worker permission before `report_attempt` may declare completion. This is
not a new remote confirmation mechanism, an answer to a settled report or a
change to the four-second `confirm_test` marker. No shell or external effect.

- Only a fresh operator-selected permission task. Stock `ToolTask.beforeTool`
  parks the original main model call on a typed worker-raised request, using
  the Roam approval recipe's invocation binding, task memo and `RequestSettled`.
  No settlement notice or second turn. Only one fixed `completed` call,
  one attempt and one request. The executor itself requires the one-use
  affirmative for that call; removing the hook must not allow publication.
- Stock authenticated workspace answer, private target. Check the original
  owner's identity and stored resolution independently at the destination
  before publication, besides ADR 0051's successful call and settlement
  audit. A refusal, expiry, lost request, withdrawal or missing correlation
  cannot produce an outcome. No replay. The owner approves publication, not
  the truth of a model claim.
- Only this profile may retain the original audit route for up to 65 s to
  accommodate a 45 s decision. No extra placement or observation authority,
  no automatic wait renewal, no cross-host request content or answer handle.
  This is a local decision on the destination, not remote human control.

Review clarification: the destination joins the authenticated owner's stock
Request view (type, workspace, attempt, conversation and tool call) to the
server-side stored resolution and worker evidence. Recheck target after the
last test barrier and consume the volatile publication permission at the
report transaction, checking live transport, withdrawal, worker and tuple.
The stock privacy read is separate from the transaction; no claim of atomic
membership fencing or permission support in a shared workspace.
