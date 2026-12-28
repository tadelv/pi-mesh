# ADR 0049 — Prove a one-start fence on a disposable destination

Experimental only. The stock host restarts unfinished work, and the optional
federation plugin cannot enforce a gate when absent. Never use these controls
on a current installation. Use an isolated, single-attempt `testServer` with
a required test plugin and only a disposable local workspace and scripted
provider. No apply, shared writers, interactive users, auto-retry, or real
credentials. No exposure of creation or control via M6, observer, HTTP or
browser. This is a prerequisite test, not authority to start remote work.

The fixture's trusted local controller binds a verified grant to an exact
attempt, fresh private workspace, conversation, pinned project and machine.
Reserve before requesting a worker. Deny **all** starts except the matching
one-use permit, synchronously consumed inside `WorkerRunnerWraps.start` before
calling the inner runner. No grant survives a server restart. A crash or
retirement does not rearm the permit. Use a single submission ID. Do not
assume that admission implies settlement, or that a stock worker is the job.

For terminal stop, first persist an irreversible stop record, revoke any live
permit, then stop through the composed runner and verify exit. Stop must be
idempotent. Explicit retry or new demand cannot reopen that attempt. Never
treat conversation abort as terminal stop. Refuse recovery if storage or
authority cannot be checked. Test denial with an actual positive control.

Stock `docs/plugins.md` and `docs/target-api.md` §28 describe required plugins;
`plugins/sessions/start-pass.ts` and `plugins/runner/local-runner.ts` route
worker demand through the composed runner. The experiment cannot guarantee
continuous enforcement during policy changes or plugin removal on a mixed
installation. A production design must prove that separately. A remote start
profile requires its own ADR and a verified local destination adapter.
