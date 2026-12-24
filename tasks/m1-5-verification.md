# M1.5 — 2026-12-24: LAN verified in isolation, WireGuard pending

Artemis (Pi 1.11.0) → DevPi (Pi 1.5.0), candidate tree `915333bbb8f2cec1695ab41da7be27e63ad8c726` on base `458a7c61`. Temporary builds on both machines, isolated swarm and identities, separate port, execution limited to the Artemis test ID. No production service replacement. No Pocket or dashboard.

1. Without the extension in the spawned Pi, spawn produced a real assistant reply, but the job stayed hidden from swarm listing and steering returned `-32100`. Abort and repeated stop remained available.
2. With the candidate extension explicitly loaded in the DevPi child, fresh signed CLI processes using a configured LAN address observed the same running job and session, requested working directory and `deepseek/deepseek-v4-pro`. The initiating client was gone. Idle steering produced `M15-IDLE-ECHO`. An active turn ended with `stopReason: aborted`; a new prompt on the same job produced `M15-AFTER-ABORT`. Both stops returned exited and the PID disappeared. The test wrapper supplied the isolated daemon port because the spawner strips `PI_MESH_*` variables.
3. With the grant closed, spawn returned `-32102`; with the test daemon stopped, handshake failed as unreachable. Test services, credentials and wrapper were removed.

## Phobos and Android — 2026-12-24

Artemis → Phobos (Pi 1.10.0), same candidate and isolated setup. Separate signed CLI processes using an explicit LAN address saw the same job, session and PID after the initiator exited. `session.read` returned assistant `M15-PONG`, then `M15-IDLE-ECHO` after steering, without opening the destination file. Both stops returned exited; the PID disappeared and inventory was empty. Execution disabled returned `-32102` (CLI exit 12); offline returned a transport error (exit 10). Temporary listeners stopped; production services unchanged.

Galaxy Note10 Lite (SM-N770F, Android 13): the phone fetched a temporary HTTP marker from Artemis over Wi-Fi. This verifies LAN routing only, not Pocket, TLS or VPN access.

## Follow-up LAN proof — 2026-12-24, same candidate

- Artemis terminal Pi (print mode, candidate `mesh` tool) spawned and followed a Phobos job. A fresh client observed the same running job and the assistant's `M15-TERM-ECHO` via `session.read`. The temporary wrapper selected an available model after the default provider returned a credit error. One earlier attempt reported unreachable while the listener was running; reconciliation found no visible jobs. The cause remains unknown.
- With a real local job already visible, Phobos execution disabled produced `-32102`. Offline, its cached destination produced an unknown outcome and a failed reconciliation read. The nonempty Artemis inventory was byte-identical before and after each attempt. Neither started a visible local job.
- DevPi: after initiator exit a fresh client subscribed before steering. The new marker was absent from 54 pre-steer frames. Nine live assistant text deltas formed the requested marker. Both stops returned exited. The first analysis script failed on a variable name; corrected analysis used the same recording.

Keep M1.5 open for the WireGuard reconnect test. An explicit address on the LAN is not evidence of VPN routing.
