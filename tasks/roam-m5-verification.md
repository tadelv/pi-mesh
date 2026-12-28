# M5 — Stock Roam trial, 2026-12-27

[Acceptance roadmap](roam-roadmap.md) · [ADR 0035](../docs/adr/0035-roam-session-host.md)

**Go for isolated M6 federation work, not production cutover.** These are stock Roam observations, not proof of mesh policy enforcement. Keep production unchanged.

## Artemis — prior trial (Atuin thread `72b6165c`)

The earlier operator session reported an isolated Roam 1.12.0 trial with local Ollama. A turn completed across browser disconnect/reopen. The second model recalled `olive` after a model switch. The thinking selector changed; effective reasoning was not independently checked. Manual compaction had too little history. Reconfirm runtime version and check daily tools on Artemis before closing M5.

## Phobos — direct observations

- Node v26.15.1, Roam 1.12.0 under `~/development/scratch/roam-trial`, separate `data/`. The current conversation has a matching local worker directory. This is a new session in the real pi-mesh checkout, not the disposable workspace for destructive tests.
- The operator sent follow-up input in the same conversation. Project instructions and user skills reached the agent. Atuin history lookup, local shell, files, native Code Mode and Roam plugin documentation worked. SSH was used to read Artemis planning documents and fast-forward the checkout, not to recover this session.
- Terminal `pi list` reports `npm:pi-fabric` (installed 0.154.3). No Fabric plugin or `fabric_exec` tool was exposed in Roam. Native Code Mode handled parallel calls; this does not establish parity for Fabric workers or monitors. lean-ctx was intentionally removed; do not score it as a regression.
- From the shell the existing mesh CLI discovered Phobos, Artemis, Apollo and devpi. Artemis answered `intercom.list`. A dummy `session.resume` without concurrent-writer acknowledgement reached validation (`-32602`, not gate refusal `-32102`). No worker was requested to start with valid parameters. This tests the existing CLI path only, not Roam delegation.

- Phobos's own `intercom.list` returned `-32004` (local broker socket absent or health probe unanswered). Local session visibility could not be assessed. Do not infer that Roam registers or fails to register from this result.

- Manual compaction passed on Phobos: the operator confirmed compaction and the next answer retained the M5 findings, ADR 0035, synchronized commit and M6–M7 plan.

- After a server restart (PID 34724 → 60167), the operator reported sending “Hello from iphone” in the original Phobos conversation. Both HTTPS roots returned 200. This confirms conversation continuity, not crash recovery, writer count, duplicate-answer handling or the specific network route used by the phone.

- The operator confirmed the first iPhone message used home Wi-Fi and the next used cellular with WireGuard in the same conversation. Roam felt comparable to Pocket, possibly smoother. This verifies both intended access paths, not denial over cellular without VPN.

- The operator returned to desktop in the same conversation after Wi-Fi and cellular/WireGuard use. With WireGuard disabled on cellular, Safari reported “can not find server” for `http://roam-phobos.tadel.net`. Consistent with private DNS; no evidence that the request reached Traefik. This does not test direct WAN access to HTTPS or the Artemis hostname.

## Paired automation — Phobos and Artemis

Each Mac ran Node 26.15.1, stock Roam 1.12.0 with a fresh private `--dir`, loopback only, and Chromium via Playwright. SSH launched the checks on Artemis. A scripted loopback OpenAI-compatible endpoint returned deterministic tool calls and text, not model inference. This exercised real Roam storage, requests, worker lifecycles and UI without model credentials. No live session was killed. Terminal Pi on Artemis lists Fabric, intercom and filtered lean-ctx; the stock test session offered Code Mode, handoff, read, write, edit and bash, not those extension tools.

- A real Code Mode `ask` appeared in two tabs, one at phone width. Simultaneous conflicting answers resulted in only Amber reaching the model on each Mac. A second test reloaded mid-turn, then held server updates to the narrow tab. Desktop submitted Cobalt; after resolution the stale tab still showed the open question and sent a second submission for Amber. Both views converged on Cobalt; only one resolution reached the model. This checks refusal by effect, not the wording of an error. One process held the session's SQLite store at each sample before and after the race. Not continuous tracing or a physical two-device race.
- SIGKILL of the sole process holding the disposable question session's store while the browser stayed open produced a runner error, then automatic recovery (Phobos 62610 → 62937; Artemis 834 → 1240). The answer survived and the same session replied to `RESTORE`. No claim of exactly-once replay of in-flight side effects.
- UI Stop during a delayed response left no assistant reply for that turn, even after the response delay. Subsequent turns worked. This is run cancellation, not terminal worker stop.
- Manual `/compact` with generated history produced a visible marker and reduced displayed context from 61.6K to 33.8K on each Mac. A follow-up succeeded. The fixture tests compaction mechanics, not summary quality.
- Idle retirement: separate sessions submitted `IDLE-CONTROL` before the fixture was listening (visible provider failure). Both had live workers holding the correct store (61923 and 259), then neither did after roughly five idle minutes. Reopening by original ID retained the failed turn; with the fixture running, `RESTORE-IDLE` got `ACK-RESTORED`. Phobos did this while the Artemis test server was stopped. Artemis itself remained on the network; not a host outage test.
- Explicit `pi-roam stop` on each isolated server closed the listener and released the stores. A deliberate restart, reopen and `RESTORE-RESTART` preserved the compaction marker and returned `ACK-RESTORED`. Final stops verified live holders 64525 and 5363 before shutdown, none afterward and both listeners closed. This is server shutdown, not proof of per-session terminal stop under mesh policy.

## Decision and handoff

The operator trial plus two-host isolation tests support building the existing-session federation slice. The automated phone-width replay used the same browser profile on loopback; a physical two-device answer race over HTTPS, continuous writer instrumentation, full extension parity, and a real host outage remain unverified. Keep these limits visible for the daily-driver decision. M7 must separately prove gated delegation and terminal stop.

M6 assigned through the existing mesh to Artemis, job `5c036b69-b43d-4321-b222-982ec039cd32`, session `01a2b961-8d1c-71d7-9196-4bf4704007bc`. Phobos owns independent acceptance. No deployment or M7 work authorized by this handoff.
