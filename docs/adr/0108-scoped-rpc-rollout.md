# ADR 0108 — Additive rollout, no production job adoption

Vid waived the repeated attended M8 exercise and authorized deployment,
including service restarts only after establishing they interrupt no work.
This changes the sequencing in ADR 0035, not the evidence in M8. No M9
retirement, new authority over existing jobs, recovery-policy change or
worker admission through navigation. Devpi remains Mesh-only.

Start with a destination-side restriction, not a general paired client on
the personal agent. A separate single-job process with a fresh sessions
root, fixed offline workload (ADR 0105), isolated environment and explicit
paired control must expose only the required subset of existing signed
skills. Bind both identities, exact assignment, original job and session,
and a single matching decision. Consume each mutation before awaiting;
a lost response is not a retry grant. Track the correction separately from
permission. Preserve terminal stop for the known job after a turn abort.
Closing the grant cuts off reads too. The wrapper is additional to the
server gate and authenticated transport; it cannot grant execution.

No CLI flag or production listener yet. Before activation require a dedicated
confidential route, single-use provisioning across restarts, bounded process
cleanup independent of the client, and a production-safe private origin
adapter. The old trial grants are spent. Do not apply a plugin to the
conversation performing the rollout. A filtered empty process list does
not outweigh direct child-process evidence. A PID alone proves neither an
active turn nor safe restart. Leave existing services and credentials intact.
