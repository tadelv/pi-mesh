# M7 correlation evidence — before choosing a wire contract

Source trace only. This is **not** a claim of reboot, crash or remote acceptance.
Independent reviews of stock Roam 1.12.0 and Pi RPC produced the following
constraints. Paths in the first two columns are relative to the installed
`@earendil-works/pi-roam` and sibling `pi-durable/dist`, respectively.

| Observation | Roam and Durable evidence | Mesh RPC evidence (`packages/agent/src/`) |
| --- | --- | --- |
| Admission | `plugins/sessions/session-control.ts:60-74` namespaces the request by author and returns null after submit. `harness/submissions.js:171-180` deduplicates per conversation; even a previous unanswered request may return done. | `rpc.ts:554-567` correlates command IDs, `skills.ts:708-739` returns job, session and PID, not a turn ID. |
| Busy / idle | `harness/submissions.js:162-170` describes queuing; `plugins/sessions/contract.ts:144-166` has no submission identity in cached run state. A worker can retire between observations. | `jobs.ts:717-753` queue snapshot separates streaming from lifetime, private to owner. Steering can start a turn on idle. |
| Human decision | Server request rows (`dist/src/things/request-store.js`) identify requests, not a delegation attempt. | `decisions.ts:9-19` private job-bound handles, not durable decision history. |
| Settlement | `types.d.ts:502-532` queued, placed and done/unanswered; `harness/generation.js:1132-1146` several inputs can share an answer. `harness/run-ends.js` hooks are volatile. | `jobs.ts:468-483` volatile settlement revision can include abort. Durable JSONL can show an assistant stop reason but no proof of a delegation outcome. |
| Stop / crash | `harness/submissions.js:103-116` cannot withdraw placed input. `plugins/harness/contract.ts:303-308` plugin-authored queued input survives Stop. Interrupted generations can resume. | `jobs.ts:685-693,838-882` abort submission and process exit are not attempt outcomes. |

**Consequences.** Do not poll SessionControl for passive reads: acquiring it can
wake a worker. Do not equate settlement with completion. Keep pending automatic
continuations outside a stopped worker's plugin inbox, recheck authorization
at dispatch, and fence a stop before submitting. Acquire explicit attempt-bound
outcomes from the destination; unknown after a gap is an honest answer.

**Dogfood observation.** The Artemis receipt job `20314e1e-8d54-44ee-be16-848135690d54`
returned session `01a2bd45-b946-74fd-8416-b9ca9a58c025`. `session.steer` was
refused for lack of an active lease or verified paired origin. New transcript
events and working-tree changes confirmed activity independently. These did
not prove completion. No second steer or replacement job was issued.
