# ADR 0071 — One bounded local observation of a committed report

In the isolated single-attempt destination only, expose a server-local Chord
live query of the report and terminal slot. This is a hint, not a result.
Authorize the exact binding and target under an independent read grant and
verify the durable slot before watching. A valid accepted tuple with no
report differs from missing or inconsistent authority. Do not reinterpret a
failed `roam.outcome` request as permission to wait.

Use the acquisition snapshot and subsequent updates, not a timer loop or
worker demand. Bound the operator fixture to one observation and at most
two seconds. Stop on cancellation, deadline, retirement, failure, withdrawal,
stop or replacement of the original grant. On a positive hint, release only
a fresh exact read under the original generation, including synchronous
release authorization. A publication in the gap before attachment must be
visible in the initial snapshot. Nothing rearms or resumes on restart.

No mesh protocol change, listener, remote wait, continuation trigger, grant
inheritance, live installation or general scheduler. ADR 0052 stays an
immediate snapshot. A remote wait would require its own decision.
