# ADR 0099 — Automatic local text capture in a fresh opted-in test

In the isolated ADR 0098 profile, pin a fresh private session, its owner,
main and project before its first turn. This opts in only that session,
not existing history. No unattended backfill. Stock Durable's observe-only
`onRunEnd` fires after commit; the session does not wait for capture. Use
only answered runs with a final answer. The current worker checks the pin
before reading up to 50 entries through that answer. Send only ADR 0098
rows to its own server. No worker hold, task, prompt, remote export or
control. No transcript text in errors.

The feed admits workers only. Check session, incarnation, main, owner,
Read and private membership at selection and again at publication. Bind
capture to one worker lifetime. Never let a late or duplicate answer
replace a newer snapshot. Publish one bounded local file by atomic rename;
the operator keeps its digest in memory for the disposable server restart.
Revoking capture does not itself revoke reading an already saved snapshot.
Missing, failed or interrupted captures are not retried. The timestamp is
when the snapshot was saved; it does not assert freshness. Production
retention, crash recovery and native Coding are outside this experiment.
