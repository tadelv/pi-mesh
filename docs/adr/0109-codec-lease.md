# ADR 0109 — One leased destination for the fixed codec check

For ADR 0108, separate deployment from arming. Ship inactive code first;
no installed grant, auto-start, imported personal state or production agent
change. A trusted operator provisions a private durable ledger, fresh nonce,
fresh isolated job directories and ephemeral control + leaf credentials for
a single run. Never restore or rotate the ledger to recover an uncertain run.
Reserve the nonce durably before starting any listener. A restart, even after
a failed bind, must not rearm the same run. Require fresh current authority
at the origin separately: transport availability does not constitute it.

Use the existing agent request handler and signed control protocol on a
dedicated TLS 1.3 socket. Both endpoints require exact IP SAN and certificate
fingerprint; reject plaintext even on the agent's internal bootstrap socket.
No proxy, discovery, handshake, cross-job API or new wire skill. Do not mount
on the existing agent. Limit the lease to 17 minutes, checking wall and
monotonic time. Close grant and sockets before bounded job shutdown. Report
unconfirmed exit as failure. Losing the origin cannot extend the lease.
A destination process crash is not a shutdown receipt; require independent
supervision before enabling unattended operation. Do not auto-retry.
