# M7.1 — Same-main delegation continuity on stock Roam

**Passed on Artemis** at `feat/roam-m6` base `313f9d5` with stock Roam 1.12.0,
Node 26.15.1, and the actual `mesh.federation` package built from that base.
This closes the isolated model-switch and compaction evidence gap in
[roam-status-m7.md](roam-status-m7.md). It is not a rollout gate result.

## What the proof observed

1. The owner read the exact session/main, attempt and delegation IDs, peer,
   assignment, destination session, job and submission from the private
   `MeshOverseer.snapshot` over the stock test server's WebSocket. The attempt
   was bound, `notification-only`, and outstanding (no outcome or notice).
   The same-titled control session had the same local main key but no attempt.
2. The stock Configure route switched `faux-1` to `faux-thinking`. Committed
   assistant entries in the original conversation identified the two different
   models and the `faux` provider. The original owner-visible binding and
   choice matched after the switch.
3. Stock manual compaction appended a Durable summary at entry 34 with reason
   `manual`. It kept context from entry 32, past old answer 12, without
   rewriting transcript entries. The next stock scripted response indexed its
   script as if it received **1 of 6** previous assistant messages; without the
   cut it would have seen all 6. The owner snapshot still matched.
4. After stock `testServer.restart()` on the same data, a new owner connection
   saw the original binding and choice **before any worker was demanded**.
   The control session stayed empty. A new turn still used `faux-thinking`,
   and the exact summary entry and binding were still present.

The fixture used the documented `attemptsForOrigin(...).create/bind` server
boundary from [the M7.1 store verification](roam-m71-verification.md) (prior
work: Atuin thread `f20d338d`). It supplied a synthetic accepted destination
receipt, not a remote handoff. Short user inputs triggered ordinary scripted
assistant replies to build the history. No history was pasted into a user
prompt or compaction instruction, and the test checks that private attempt
values never appear in the model transcript. The stock compactor processes
its own genuine conversation history normally. No private database writes,
transcript edits, delegated work, or mesh calls were used.

## Reproduce

From the repository root with existing dependencies, build first: packaging
reads `packages/agent/dist`, and stale output can compile into the plugin.
The Artemis run built `git archive 313f9d5` in a scratch directory with the
existing root dependency directory linked and package-level dependency trees
copied with symlinks preserved. Only the new test and runner were overlaid.

```sh
pnpm -r build
ROAM_MODULES="$HOME/development/scratch/roam-trial/node_modules" \
  bash experiments/roam/test-continuity.sh
pnpm typecheck
pnpm -r --if-present lint
node_modules/.bin/eslint --max-warnings=0 experiments/roam/continuity.test.mjs
bash -n experiments/roam/test-continuity.sh
node_modules/.bin/prettier --check experiments/roam/continuity.test.mjs \
  tasks/roam-m71-continuity.md
```

The runner packages first, then starts the test with a fresh `HOME` and
`TMPDIR` and a cleared environment except `PATH`. It reads stock dependencies
without installing anything. The test itself uses only the loopback stock test
server and its shipped scripted provider; no live catalog or credentials.
All **12** control runs passed. Build, typecheck, lint, formatting and shell
syntax checks passed. Artemis logs: `/tmp/m7-switch71-evidence/`.

## Negative controls

Each scratch invocation had a separate packaged copy and disposable home.
Each exited 1 with the named assertion, not a startup, routing or timeout
error. To repeat, copy the test to a fresh scratch directory, link the stock
`node_modules` there, package to its `packaged/` subdirectory, apply one change
below and run `node --test continuity.test.mjs` there with an empty environment
except `PATH` and disposable `HOME`/`TMPDIR` (as in the runner).

| Change to the disposable copy | Named failing assertion |
| --- | --- |
| Skip the `setModel` call | `After model switch: committed assistant model identity` |
| Skip the `compact` call | `manual compaction committed exactly one new summary` |
| Drop `binding` from the store's `tx.update` while retaining `dispatch: "bound"` | `baseline: exact outstanding acceptance binding` |
| Force `"automatic"` during attempt creation | `baseline: notification-only choice` |
| Filter the attempt list on the conversation key alone | `unrelated main cannot inherit the binding` |

## Limits

The model IDs changed on the real worker, but both use the same deterministic
provider. This proves context cutting and continuation of the same workspace,
not model quality, summary fidelity, or the effective thinking level. Restart
was a graceful in-process test-server close/reopen with real worker processes,
not host outage, crash recovery or a live deployment. No remote execution,
outcome publication or delivery was attempted; this test asserts the persisted
notification **choice**, not the delivery of a notification. No full workspace
unit/browser suites or CI ran.
