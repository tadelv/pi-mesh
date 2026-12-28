# Roam M7.1 — relationship store verification

**Passed on Artemis**, branch `feat/roam-m6`, base
`9fe3d689f8f150ae39608872ebbd90d238d90cd3`. Stock Pi Roam and Chord **1.12.0**,
Node **26.15.1**, pnpm **9.15.9**. This is a storage slice, not a rollout.

## Server integration boundary

- Call `serveAttemptStore(host)` in the **server** facet only and package
  `attempts.ts` beside `plugin.ts`. The private Chord local owns version 1 of
  `mesh.federation.attempts` in the originating Roam server's SQLite store.
- `attemptsForOrigin(ctx, authorizeOrigin)` requires a trusted, passive check
  each call. Resolve the exact stable session and conversation from trusted
  server context and return `null` when access is not current. Do not pass
  through a browser- or model-selected origin. `get(ref)` is exact; `list(after?)`
  pages up to 50 records of that origin. Neither acquires `SessionControl`.
- `create({requestId, peerId, assignment, continuation?})` pins the exact
  assignment and peer; the caller must already have verified the peer. Use a
  locally issued request ID stable for the same intent. `created: false` is a
  duplicate storage call, not dispatch permission; `created: true` is not a
  grant either. To record a new attempt on the same delegation, call
  `create({requestId, retryOf: ref}, authorizeRetry)`: the trusted callback
  must explicitly approve that origin and prior attempt. No implicit retry.
- `bind(verifiedReceipt)` and `reviseOutcome(verifiedProjection)` accept only
  evidence the trusted server caller has already verified and authorized. Both
  match the locally issued attempt reference and pinned peer; revisions also
  match the bound session, submission and optional job. `markDispatchUncertain`
  records uncertainty without replay. Only a verified receipt can resolve it
  to `bound`. The store does not deduce an outcome from settlement or chat.
- No new principal, credentials, volatile grants, transcript, job control,
  dispatch, continuation queue, notification or browser/remote API. Keep even
  the explicit assignment free of secrets; it is stored as supplied. Phobos
  owns packaging and server integration, including origin resolution and any
  permanent-origin-removal cleanup.

## Reproduce the checks

From the repository root, use the existing stock install (no installs or live
Roam environment). The test writes a minimal plugin manifest/server facet to a
new temporary path and lets the stock plugin loader build it. Stock `testServer`
uses loopback, its own disposable data/home, and no live catalog or credentials.

```sh
stock="$HOME/development/scratch/roam-trial/node_modules"
scratch=$(mktemp -d /tmp/roam-m71.XXXXXX)
ln -s "$stock" "$scratch/node_modules"
printf '{"type":"module"}\n' > "$scratch/package.json"
mkdir "$scratch/mesh-plugin"
cp experiments/roam/mesh-plugin/{attempts,plugin}.ts "$scratch/mesh-plugin/"
cp experiments/roam/attempts.test.mjs "$scratch/"
node_modules/.bin/tsc --noEmit --target es2022 --module nodenext --strict \
  --exactOptionalPropertyTypes --noUncheckedIndexedAccess --noUnusedLocals \
  --allowImportingTsExtensions --skipLibCheck --types node "$scratch/mesh-plugin/attempts.ts"
node_modules/.bin/prettier --check experiments/roam/attempts.test.mjs \
  experiments/roam/mesh-plugin/attempts.ts tasks/roam-m71-verification.md
(cd "$scratch" && for n in $(seq 1 12); do
  node --test attempts.test.mjs > "pass-$n.log" 2>&1 || exit 1
  rg 'pass 3' "pass-$n.log" || exit 1
 done)
```

The strict store typecheck passed; all **12** control runs passed the three
named tests. `durable partition` closed the stock server and reopened the same
isolated data directory with a new host, verified one version-1 table in the
SQLite catalog, recovered the exact binding, explicit continuation choice,
uncertainty and outcome, and denied a revoked origin. `transactional identity`
proved one create under concurrent duplicates and one bind under a cross-origin
collision, with a separate explicit authorization to record a new attempt.
`outcome revisions` proved exact tuple matching, rejection of implicit outcomes,
one update for concurrent equal revisions and no regression from an older one.

Workspace `pnpm -r build`, `pnpm typecheck`, and `pnpm -r --if-present lint`
passed in a separate `git archive` scratch copy of `9fe3d68` with the two code
files overlaid. Root `node_modules` was linked to the existing checkout and the
package-level `node_modules` directories were copied with symlinks preserved.
Those workspace commands do not cover the standalone Roam module; the stock
plugin tests and strict module typecheck above do.

## Independent negative controls

Each mutation ran on a separate copy of the scratch source with the original
public tests untouched. Each selected test exited **1 at its named assertion**,
not during plugin loading, server startup or cleanup:

| Mutation | Test selection | Failing assertion |
| --- | --- | --- |
| List by origin session alone | `durable partition` | `list filters on origin session AND conversation` |
| Make the one-row binding collision probe reject only two rows | `transactional identity` | `binding collision permits exactly one winner across origins even with a different job claim` |
| Accept older outcome revisions | `outcome revisions` | `stale revision must not replace a newer outcome` |

Exact mutation commands (the stock fixture copies the mutated source into its
own disposable plugin):

```sh
m=$(mktemp -d /tmp/roam-m71-mutations.XXXXXX)
for name in partition binding revision; do
  mkdir -p "$m/$name/mesh-plugin"
  ln -s "$scratch/node_modules" "$m/$name/node_modules"
  cp "$scratch/package.json" "$scratch/attempts.test.mjs" "$m/$name/"
  cp "$scratch/mesh-plugin/"*.ts "$m/$name/mesh-plugin/"
done
perl -0pi -e 's/originRows\(origin\),/query(Attempts).where((row) => eq(row.originSessionId, origin.originSessionId)),/ or die "partition anchor"' "$m/partition/mesh-plugin/attempts.ts"
perl -0pi -e 's/if \(collision\.items\.length\)/if (collision.items.length > 1)/ or die "binding anchor"' "$m/binding/mesh-plugin/attempts.ts"
perl -0pi -e 's/if \(current && revision < current\.revision\) return "stale";/\/\/ MUTATION: accept older revisions/ or die "revision anchor"' "$m/revision/mesh-plugin/attempts.ts"
(cd "$m/partition" && node --test --test-name-pattern='durable partition' attempts.test.mjs)
(cd "$m/binding" && node --test --test-name-pattern='transactional identity' attempts.test.mjs)
(cd "$m/revision" && node --test --test-name-pattern='outcome revisions' attempts.test.mjs)
```

Artemis receipts: `/tmp/roam-m71.zGm8cW/pass-{1..12}.log` and
`/tmp/roam-m71-mutations.YijUoa/{partition,binding,revision}.log`.

## Limits of this evidence

Graceful server close/reopen, not crash or power-loss recovery. Identity and
authorization inputs are synthetic trusted fixtures; a clean worker map is not
proof of behavior against a live idle session. No live conversations or deployed
plugin exercised. Stock Roam provides the Chord storage API; neither stock
`SessionControl` nor M6 chat acceptance supplies an authorized delegation outcome
projection (see `roam-m7-evidence.md` and ADR 0045). This slice therefore neither
publishes outcomes remotely nor infers one from existing signals. Full workspace
unit/browser suites and CI were not run.
