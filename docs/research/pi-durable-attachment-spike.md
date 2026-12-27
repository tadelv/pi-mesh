# Spike: shared-session attachment on Pi Durable (ADR 0020)

> Evidence for [ADR 0020](../adr/0020-use-pi-durable-for-agent-spawning.md)'s
> primary integration check - "two clients attach to the same session and single
> runtime/writer, and both receive committed transcript updates while a turn is
> still running". Run against the pinned upstream checkout, outside the deployed
> path. No production code, protocol or dependency changed.

## Where and what

- Checkout: `/tmp/pi-mesh-pi-durable-research`, upstream `earendil-works/pi` at
  `cd32f7725fdbddbaecdff5b1e68491563394e0ca` (tag `v1.0.2`), grafted shallow clone,
  source-only experimental app.
- Runtime: Node `26.10.0`, macOS arm64, vitest `4.1.11`, Pi `1.0.3` installed.
- Harness, preserved in this repository: `docs/research/adr0020-spike/`
  (`adr0020-attachment.spike.test.ts`, `adr0020-slow-worker.ts`). Copy them into
  `packages/coding-agent/test/` and `packages/coding-agent/test/fixtures/` of the
  pinned checkout to run them.
- No model credentials: the worker runs upstream's `fauxProvider`.

## Harness fixes required before any result meant anything

Both failures were harness defects, not product defects. Neither is a
product verdict.

1. `packages/ai/src/providers/data/` is gitignored and therefore absent in a
   fresh clone; every test file fails to import without it. Generate it with
   `npm --prefix packages/ai run hydrate-model-data`.
2. `vitest.base.ts` aliases most workspace packages to source but **not**
   `@earendil-works/pi-durable`, which is resolved from `node_modules`. That
   symlink points at `packages/durable`, so `packages/durable` must be built:
   `cd packages/chord && npm run build`, then `cd packages/durable && npm run
   build`. (`packages/ai run build` fails at `generate-models` and is not needed,
   because vitest aliases pi-ai to source.)

## Method

The steady state is asserted, not slept through. A slow-worker fixture blocks
the model request until a **release file** appears and rejects on the request's
abort signal; it writes a **started marker** the moment the request begins. The
marker is the positive control for "the turn is actually in flight", so a
`still running` assertion cannot pass while nothing runs. Every test name states
its clause, so a failure names the clause instead of a transport error.

## Results: 8/8 green

| Clause (ADR 0020 wording) | What the check asserts | Result |
| --- | --- | --- |
| S1 single runtime/writer + shared committed updates while running | two clients, one session, same worker pid, both see the committed user entry with no answer yet; both see the answer after release | Pass |
| S2 either controller's input enters that runtime's queue | `steer` from the second controller is accepted; worker count stays 1; the steered text becomes a second committed user entry in the same conversation | Pass |
| S3 detach does not abort or disconnect; late client gets the snapshot | a client attaching mid-turn sees the committed snapshot only, never an answer; the first client's detach leaves the second attached and the turn running; the answer then lands; a post-settlement client sees both entries | Pass |
| S3b zero views alone must not retire a worker with live work | after the last view detaches the worker is retained and alive; the turn completes with no viewer attached; the worker then retires and the committed answer is readable by the next client | Pass |
| S4 abort stops work; terminal stop must not resume | `abort` settles the prompt `{status:"unanswered", reason:"aborted"}`; after the worker retires, reopening shows the committed input and no resumed answer | Pass |
| S4b crash/reopen preserves the session and committed work | `SIGKILL` the worker; a replacement worker owns the session and the committed entry survives | Pass |
| S3b-ii characterization | re-attach outcome with live work and no viewers (see limitation 2) | Pass (asserts only the stable part) |
| S4c characterization | attach racing worker retirement (see limitation 1) | Pass (asserts the opaque error) |

## Two upstream limitations found

These are the spike's real yield: both are ours to own if the experimental app is
adopted, and neither is exercised by upstream's own suite.

1. **Attach during worker retirement fails opaquely.** After the last client of a
   session disconnects, an attach that arrives while the previous worker is still
   retiring rejects with `ServerError: Internal server error` - deterministic,
   observed 3/3 and 5/5 in separate runs. A settle before attaching succeeds. For
   a mesh this is the fast reconnect case: one dashboard tab closing as another
   opens.
2. **Attach while a zero-view worker holds live work is intermittent.** The same
   sequence returned both `attached` and `Internal server error` across runs, so
   the check asserts only what is stable: the worker is retained, and no second
   writer is ever started.

Compounding both: worker stdio is `"ignore"`
(`packages/coding-agent/src/experimental/process.ts:65`), so the server's real
error never reaches the client. An opaque `Internal server error` is the entire
information an adapter would get, which means an attach retry/settle policy and
an error taxonomy would be pi-mesh's to write.

Upstream's own suite never aborts and never attaches immediately after a detach:
its cases attach to a stopped worker or a fresh session, which is why these paths
were unexercised.

## Mutation evidence

- **A - deterministic, named.** Removing the release gate so the faux turn answers
  immediately makes clause S1 fail 3/3 at the assertion `nothing answered before
  release`. The in-flight claims are therefore not vacuous, and the assertions
  bite.
- **B - a sensitivity gap, reported as a gap.** Deleting the `openSession` reuse
  check in `session-worker-manager.ts` (so a live worker is never reused) did
  **not** fail S1: the second attach reuses the server's cached routed handle and
  never re-enters `openSession`. So the pid-equality assertion is protected by the
  handle cache, and displacing it needs a mutation that drops that cache. Clause
  S1 must not be read as coverage of the manager's own reuse check.

After both mutations were reverted the suite was green again (8/8) and the
checkout carried no `MUTATION` marker and the restore of the original reuse line.

## What this does not prove

- **Not a deployment.** No mesh, no A2A, no per-request HMAC, no execution grant,
  no control plane, no dashboard. One macOS machine.
- **No two TUIs.** Two programmatic clients over the real Unix transport, not two
  terminal sessions.
- **No Linux, no fleet.** The Mac and Raspberry Pi checks ADR 0020 requires are
  separate.
- **No real model, tools or extensions.** The faux provider means no credentials,
  no built-in tool execution, no compaction and no extension compatibility.
- **No identity projection.** The app keys sessions by its own catalog id and
  directory path. This says nothing about mapping mesh UUIDs and string cursors
  onto Durable's storage-local numeric ids.
- **No writer-lease procedure.** Recovery here used the app's own SQLite storage.
  ADR 0020's JSONL lease and the manual stale-lock procedure were not exercised.
- **No gate-closed restart.** Whether opening storage can resume work with the
  execution grant closed is untouched by this run.

## Reproduce

```sh
# 1. pinned checkout (shallow, tag v1.0.2)
git clone --depth 1 --branch v1.0.2 https://github.com/earendil-works/pi.git /tmp/pi-mesh-pi-durable-research
cd /tmp/pi-mesh-pi-durable-research

# 2. harness fixes (see above)
npm ci --no-audit --no-fund
npm --prefix packages/ai run hydrate-model-data
(cd packages/chord && npm run build)
(cd packages/durable && npm run build)

# 3. drop the preserved harness in place
cp <this-repo>/docs/research/adr0020-spike/adr0020-attachment.spike.test.ts packages/coding-agent/test/
cp <this-repo>/docs/research/adr0020-spike/adr0020-slow-worker.ts packages/coding-agent/test/fixtures/

# 4. run
cd packages/coding-agent && npx vitest run test/adr0020-attachment.spike.test.ts
```

## Recommendation

ADR 0020's attachment clauses hold in the steady state: one runtime/writer,
shared committed transcript while a turn runs, input from either controller into
the same conversation, detach without abort or losing the other client, a
late-client snapshot that claims no missed deltas, retention of a worker with
live work across zero views, and a terminal stop that does not resume.

Two clauses do not hold cleanly - attach during retirement, and attach while a
zero-view worker holds live work - and both fail opaquely. Keep ADR 0020's
decision unchanged, treat this as the required two-client check satisfied with
those limitations recorded, and note that an attach retry/settle policy, an error
taxonomy and the mapping of Durable's async failure modes onto our error codes
would be pi-mesh work around any adapter.

Still outstanding before any production decision: gate-closed restart,
`PI_MESH_*` filtering through the tool environment, writer-lease exclusion on the
JSONL path, and the same harness on Linux and on the Mac/Raspberry Pi fleet.
