# Roam M7.4–5 — continuation outbox verification

**Passed on Artemis**, `feat/roam-m6`, base `70532ca236ba6b2135519781a0946b214937c42e`. Stock Pi Roam and Chord **1.12.0**, Node **26.15.1**, pnpm **9.15.9**. This verifies the [ADR 0048](../docs/adr/0048-roam-continuation-outbox.md) storage slice, not a rollout or an unattended dispatcher. It builds on the [M7.1 verification](roam-m71-verification.md) and its Artemis thread `f20d338d`.

## Trusted server integration

Register the existing `serveAttemptStore(host)` in the server facet only. Use `attemptsForOrigin(ctx, authorizeOrigin)` with current authorization for the **exact session and conversation** on every call; return `null` to deny. The store grants nothing. Do not accept origin, eligibility, projections, reservations or proofs from a model or browser.

1. `reviseOutcome(verifiedProjection)` retains the M7.1 contract. Only an explicit, authorized projection matching the pinned peer, session, submission and optional job can advance the record. It writes the projection and any distinct notification in one Chord transaction. Exact duplicates and higher revisions of the same decision/terminal do not create new notifications. Reject reopened decisions and changed terminal outcomes; retain accepted history. A retry can only extend the active attempt and suppresses unsent predecessor work in the same transaction. An already superseded attempt may still accumulate passive outcome history.
2. `listNotifications(after?)` is passive, scoped on both origin keys and paginated (50 per page). Each row has attempt/delegation IDs, the stable local delivery `requestId`, the explicit outcome, its first revision and state (`pending`, `notification-only`, `reserved`, `suppressed`, `unknown` or `accepted`). No reservation token, submission proof, assignment or transcript in the view.
3. `reserveContinuation(requestId, verifiedProjection, eligibility)` requires a freshly verified destination projection that exactly matches the current stored revision and transition, current origin access, the active attempt and automatic mode. Trusted code must supply current `ready`, `busy`, `stopped` or `revoked` delivery eligibility. Only pending work reserves. Busy leaves pending work in Chord, not in an inbox. Stopped/revoked suppress an otherwise eligible item rather than reopen it. The exclusive reservation includes the exact origin, attempt, request and private reservation ID.
4. `recheckContinuation(reservation, verifiedProjection, eligibility)` repeats those checks before any handoff. Only the exact reservation in its original host lifetime can obtain the **one** notice; the result carries the stable request ID, exact local address and fixed informational text. Busy after reservation does not reclaim or enqueue it. No notice grants delegation or decision-response authority.
5. `recordContinuationUnknown(reservation)` never makes a record sendable. `recordContinuationAccepted(receipt)` accepts only a **previously checked** reservation and trusted proof of input acceptance for that exact origin, attempt and local request ID. The receipt includes the verified local `submissionId`. Acceptance can reconcile after restart without the reservation token, including after uncertainty or suppression, and is not turn completion. A different submission ID conflicts. If the proof is unavailable, do not resend.

The `attempts` table definition is unchanged. The same owner writes the new `mesh.federation.continuation-outbox` v1 table. On upgrade, an unchanged v1 outcome is not queued retroactively; a later distinct projection can retain the known prior outcome as suppressed history to fence reopening. The v1 schema has no earlier revision history beyond the last accepted outcome. A delegation already forked by the prior store is not safe to continue or retry automatically.

## Reproduce the focused suite

Use the existing stock install and fresh scratch files. The stock `testServer` builds and loads a minimal server facet and uses a disposable data directory/home and a loopback listener. These tests never acquire `SessionControl` or submit an input.

```sh
stock="$HOME/development/scratch/roam-trial/node_modules"
scratch=$(mktemp -d /tmp/roam-m75.XXXXXX)
ln -s "$stock" "$scratch/node_modules"
printf '{"type":"module"}\n' > "$scratch/package.json"
mkdir "$scratch/mesh-plugin"
cp experiments/roam/mesh-plugin/{attempts,plugin}.ts "$scratch/mesh-plugin/"
cp experiments/roam/attempts.test.mjs "$scratch/"
node_modules/.bin/tsc --noEmit --target es2022 --module nodenext --strict \
  --exactOptionalPropertyTypes --noUncheckedIndexedAccess --noUnusedLocals \
  --allowImportingTsExtensions --skipLibCheck --types node "$scratch/mesh-plugin/attempts.ts"
node_modules/.bin/prettier --check experiments/roam/attempts.test.mjs \
  experiments/roam/mesh-plugin/attempts.ts tasks/roam-m75-verification.md
(cd "$scratch" && for n in $(seq 1 12); do
  node --test attempts.test.mjs > "pass-$n.log" 2>&1 || exit 1
  rg -q '^ℹ pass 8$' "pass-$n.log" || exit 1
 done)
```

All 12 runs passed **8 tests each** (the three M7.1 tests and five outbox tests). The atomicity test uses a trigger in the disposable SQLite store to abort the outbox insert, then opens a new stock host and verifies the attempt revision and previous notification both rolled back. It removes the trigger and repeats the explicit projection to prove both writes can commit. Reservation and busy tests open new hosts on the same store and assert no resend path. A separate stock upgrade probe booted the `70532ca` store first, then replaced only the disposable plugin code and restarted: the v1 Chord definition was byte-identical; unchanged old work was not queued, a known old decision could not reopen, and a legacy fork was fenced.

Workspace `pnpm -r build`, `pnpm typecheck`, and `pnpm -r --if-present lint` passed in a `git archive` scratch copy of `70532ca` with the two code files overlaid, using existing dependencies. These gates do not cover the standalone store; the stock suite and strict store typecheck do.

## Named negative controls

Each mutation ran a selected test against a separate copy of the stock plugin source, with the original tests unchanged. All **17** exited 1 at the assertion for the changed rule (including missing expected rejection), not while loading or starting the plugin:

| Selected test | Mutations and failing clauses |
| --- | --- |
| `outbox atomicity` | `split-tx`: failed notification insert must roll back the attempt revision |
| `outbox transitions` | `per-revision`: higher decision revision is not a new notification; `reopened-decision`: reopened decision must conflict; `terminal-conflict`: changed terminal outcome must be rejected; `stale-projection`: reservation requires latest verified revision |
| `outbox reservation` | `reserve-reserved`: concurrent dispatchers get exactly one reservation; `recheck-token`: changed token refused; `restart-fence`: pre-restart reservation cannot issue a notice on a new host; `recheck-once`: one recheck returns fixed text and exact address; `accept-wrong-attempt`: acceptance must name exact attempt |
| `outbox suppression` | `busy`: defers without reserving or submitting; `stop`: suppression is durable rather than pending; `revoked`: revocation suppresses the notification; `opt-out`: visible as notification-only; `retry-branch`: superseded attempt cannot branch; `late-predecessor`: a later actionable projection cannot revive a superseded attempt |
| `outbox scope` | `origin-scope`: notifications filter on origin session **and** conversation |

Artemis receipts and exact probe scripts: `/tmp/roam-m75.gQ99VT/pass-{1..12}.log`, `mutations.mjs`, `mutations-confirmed.log`, `mutations-confirmed/*/test.log`, and `upgrade.test.mjs` / `upgrade.log` in the same directory. Workspace receipts: `/tmp/roam-m75-workspace.j6MYXc/{build,typecheck,lint}.log`.

## Limits

- Graceful close/reopen and an injected SQLite write failure, not process kill, power loss, remote publication or a live restart. Authorization, projection and proof inputs are trusted synthetic fixtures. A clean worker map is not evidence against a live idle session.
- There is **no** dispatcher, wire change, worker inbox write, `SessionControl`, production permission check or external delivery fence. Full access denial blocks reads and writes; persistent stop/revoke of an item is recorded only when an authorized server caller reports that delivery policy for it. Nothing here observes session stops or grant changes. An accepted recheck cannot retract an external input. ADR 0046's enforceable stop/recovery boundary is still required before enabling unattended dispatch.
- No automatic recovery from `reserved` or `unknown`, even if the host shut down before emitting a notice. That is deliberate fail-closed behavior, not exactly-once delivery. Full workspace unit/browser suites, CI and multi-host/live verification were not run.
