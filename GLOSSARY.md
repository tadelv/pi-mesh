# pi-mesh

Independent machines cooperate without transferring ownership of their sessions.

## Language

**Session host**: The machine and local service responsible for a managed session throughout its lifetime, even when no worker is running.

**Participation**: A session's choice to be discoverable and reachable on the mesh. It does not confer control or change the **session host**.

**Wake**: The session host starts a worker for an existing idle session without creating a new session or delegation.

**Delegation**: An explicit request for another machine to start work under its own authority, distinct from messaging an existing participant.

**Federated navigation**: Finding sessions across machines and opening a managed session at its **session host**, rather than copying the conversation to the viewing machine.

**Input acceptance**: The destination session host admitted one submitted input. It does not imply the model started, answered or completed work.

**Attempt**: One explicitly authorized execution of a delegation at its destination. Recovering a missing observation does not create another attempt.

**Continuation**: One follow-up to the originating conversation for a verified actionable outcome of an attempt. A chat reply is not a continuation.

**Needs review**: A verified task input received an answer without an actionable outcome. Silence or an unavailable observation alone cannot establish this status.
