# ADR 0093 — One attended delegation between disposable M8 installations

Vid approved a bounded run on the two private trial sites. Never load the
M7 execution fixture into either signed-in server. Use the existing isolated
ADR 0090 controller and guarded Gemma worker on Artemis. Keep the two viewer
servers restricted to local sockets. No cloud, ordinary user session, tools,
credentials or browser-authenticated network proxy in the execution path.

1. Separate trial operator processes own fresh Mesh identities, discovery,
   mTLS pins and one exact preinstalled assignment. Only ADR 0050 placement
   and ADR 0052 outcome reads. Each signed-in server connects once to its
   own operator over a private Unix socket under a fresh mode-0700 directory.
   Same OS account is trusted, as for Roam owner links. Check distinct
   one-use endpoint secrets, run and peer, enforce a fixed sequence, sizes
   and deadline. No reconnect, replay, generic RPC or LAN listener in a plugin.
2. Create a fresh private Phobos planning session with a local deterministic
   notice-only provider. Its original main owns the attempt and outbox.
   Before dispatch, stage its exact tuple on Artemis. A native Phobos Inbox
   start answer is required in addition to operator authorization. Reserve
   before sending, never repeat an uncertain send or restore permission.
3. After the dedicated worker has settled and declared an input request,
   ask the Artemis machine owner whether to release that exact decision to
   Phobos via the native Inbox. A positive answer authorizes only the three
   exact reads in one reconciliation. It neither supplies the missing value
   nor resumes a worker. No grant on refusal, timeout, cancellation, lost
   operator connection or changed binding. Check the original worker at
   settlement; passive disclosure of durable evidence does not require that
   worker to stay awake. No model content is forwarded.
4. The attended sample is fixed in advance at 240 s after binding. Keep
   existing wire timeouts. One initial read and the two separate fresh
   continuation checks, no remote wait or polling. A missing result remains
   unobserved, not failed. Deliver only the fixed informational notice to the
   exact private idle main with the original provider and folder. Require a
   single-use worker admission, reject stopped or changed targets, verify
   the Durable input and settled answer. A lost receipt remains unknown.
   Never rearm on restart. The operator window and both questions expire.

This is not a general scheduler, a live-tool permission, the pending-restart
proof, a steering trial, an installation on a shared server or promotion.
