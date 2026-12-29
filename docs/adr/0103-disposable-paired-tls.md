# ADR 0103 — Two-machine test of paired Pi RPC over direct mutual TLS

For ADR 0102 only, run the disposable agent's existing signed A2A request
handler directly on a mutually authenticated TLS socket. No forwarding,
header trust, general proxy, production agent, new skill, or change to
confidentiality detection. This is the ordinary paired-control protocol,
not the Roam swarm transport or a new interpretation of `roam.delegate`.
Pin both leaf fingerprints and IP SANs under an ephemeral CA. Provision a
separate ephemeral control credential over protected operator staging. It is
never a browser or swarm credential. Use one fixed private project, one
permitted spawn in the disposable process, one exact held tool, bounded
runtime and no listeners after teardown. No discovery, command flags or
reusable agent configuration. This is not a production listener proposal.

The origin reads only this synthetic job via authenticated `session.read`;
the isolated tool reads back its exclusive write before reporting. Require
the exact parent chain, question, decision receipt, original input ID,
conditional corrected answer and idle empty queues. Independently inspect
artifact and event counts at the destination in the test, not as a second
control path. No access to other Pi session roots. This cannot prove a
general worker's self-report or safely control an arbitrary busy session.
