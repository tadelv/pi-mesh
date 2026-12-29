# ADR 0077 — Unrelated worker Apply before a recovery attempt

Narrow exception to ADR 0049's no-Apply test scope. In the disposable
ADR 0067 retained-route crash trial only, add one inert optional worker
facet to the test server's private plugin folder. Do not edit the required
fence, system policy, shared roots or any installed service. Require the
stock Apply report to show an actual change on the original worker, not
just a dirty mark or successful no-op. Verify the same exact held input,
PID, incarnation, main and durable binding before inducing worker loss.

Require the same immediate and backoff spent-permit refusals with no new
fork through teardown. This is a point test after one unrelated rollout,
not continuous protection during Apply, an endorsement of replacing the
fence or authorization to deploy on a shared installation.
