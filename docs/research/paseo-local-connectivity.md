# Paseo Mac/iPad local connectivity

Initial research checked 2026-11-15 with read-only diagnostics. Subsequent configuration changes and the machine-identity correction are recorded below.

## Machine identity correction and applied configuration

The local Mac is **phobos**, not Artemis. The initial follow-up incorrectly added both `phobos.local` and `artemis.home` to phobos; this was corrected after the user identified the scope error.

Final verified allowlists:

- **phobos:** `daemon.hostnames: ["phobos.local"]`; `artemis.home` removed. Local health with `Host: phobos.local` returns 200; `Host: artemis.home` returns 403.
- **artemis:** reached over SSH at `vid@artemis.home`, identity verified as `artemis`, CLI version 0.15.4. Its daemon was already listening on all IPv4 interfaces but its hostname allowlist was unset. Added only `daemon.hostnames: ["artemis.home"]` through its own CLI.

Both changes applied through runtime reload, with no restart required. An actual LAN request from phobos to `http://artemis.home:6767/api/health` now returns 200; unauthenticated `/api/agents` returns 401. iPad connectivity remains unverified. Historical diagnostics below describe phobos unless explicitly stated otherwise.

## Confirmed local blocker

Installed `/Applications/Paseo.app` version: **0.15.4**. Mac Wi-Fi IPv4 at inspection: **192.168.12.237**. No `paseo` command was found on the current shell PATH.

Observed listener:

```text
lsof -nP -iTCP:6767 -sTCP:LISTEN
Paseo Helper ... TCP 127.0.0.1:6767 (LISTEN)
```

Read-only health probes, bypassing HTTP proxies:

```text
curl --noproxy '*' --max-time 3 ... http://127.0.0.1:6767/api/health
Loopback health HTTP 200

curl --noproxy '*' --max-time 3 ... http://192.168.12.237:6767/api/health
LAN health HTTP 000
curl: (7) Failed to connect ... after 2 ms
```

The daemon is healthy on loopback but not accepting connections to its LAN IPv4. The iPad cannot reach the Mac's loopback address. This is a sufficient present blocker; it does not establish whether firewall, iPad privacy settings, or further application bugs will also matter after changing the binding.

## Current documented setup

Official sources: [Connectivity](https://paseo.sh/docs/connectivity), [Configuration](https://paseo.sh/docs/configuration), [Security](https://paseo.sh/docs/security), [self-hosted UI](https://paseo.sh/docs/web-ui).

1. Set a daemon password before widening network exposure. `paseo daemon set-password` prompts locally and stores a bcrypt hash. The CLI is not currently on this shell PATH; install it or invoke the matching CLI through npm/npx if proceeding. Do not paste passwords into chat or config in plaintext.
2. Merge `daemon.listen: "0.0.0.0:6767"` into `~/.paseo/config.json`, preserving all other configuration. This binds all IPv4 interfaces, including loopback; restrict network exposure appropriately. Binding a particular LAN address is another documented approach, but its effects on the desktop client's local connection were not tested.
3. Restart the desktop-managed daemon through Settings → host → Overview → Restart daemon. Listen and authentication are startup settings; a config reload alone does not apply them. Restart may interrupt work. A new password also affects existing remote/relay clients.
4. On the iPad, use the same non-isolated LAN, allow Paseo Local Network access if requested/available in iPadOS Settings, and add a Direct connection. Put `192.168.12.237` in Host, `6767` in Port, SSL off for a plain HTTP daemon, and enter the new password. Leave Advanced closed. The address may change with DHCP.
5. Verify direct connectivity before disabling/removing relay. The app may retain relay by design even after a direct route becomes available (issue below). If avoiding relay is mandatory, explicitly disable it after confirming the direct path, rather than relying on automatic preference.

A password authenticates access but does not encrypt a plain LAN connection. For untrusted networks use confidential transport, such as an appropriate VPN or TLS setup; no hosted Paseo relay is required for direct operation. No router port forwarding is needed for same-LAN access. Do not expose this port to the internet.

## Open and closed issues inspected

States are as observed on the research date. Issue bodies and comments were read, not just titles. Closure does not by itself establish a released fix.

### Setup and connection choice

- **[#5495 — open](https://github.com/getpaseo/paseo/issues/5495): Advanced direct URI ignored while expanded.** Reported/reproduced in the web client; the issue remains open. Maintainer/bot workaround: collapse Advanced before Connect. Simpler for this setup: use separate Host/Port fields and leave Advanced closed. Do not claim an iPad-specific reproduction from this report.
- **[#8722 — closed, not planned](https://github.com/getpaseo/paseo/issues/8722): phone direct connection gets 403 Invalid Host header.** Reporter resolved hostname allowlisting. This is distinct from CORS origins. Current documentation names `daemon.hostnames` as the primary setting. Use the numeric IP initially; default host validation permits IP addresses. Do not copy the issue comment's older `cors` configuration location over the current docs.
- **[#7613 — closed, not planned](https://github.com/getpaseo/paseo/issues/7613): app stays on relay when direct becomes reachable.** Closing comment explicitly calls this current design: selection by latency, switching only for at least 40 ms improvement. A 25 ms relay can remain active despite a 0.4 ms direct path. This is not a promise of local-first selection and is relevant to the user's desire to avoid the relay entirely.
- **[#8220 — closed, completed](https://github.com/getpaseo/paseo/issues/8220): Host field rejected host:port/URLs.** Linked fix #8223; later comment on #5495 says it merged. Entering a bare IP in Host and a separate Port avoids ambiguity regardless of client release. Did not check the iPad's installed version.
- **[#1104 — closed, completed](https://github.com/getpaseo/paseo/issues/1104): request for easier client LAN daemon configuration.** Bot explicitly says closure records intake completion and redirects feature requests to Discussions. It is not evidence the requested configuration UI shipped.

### Platform bugs and historical regressions

- **[#2880 — open](https://github.com/getpaseo/paseo/issues/2880): macOS Local Network privacy and missing usage-description declaration.** Reports agent/terminal LAN denials and missing permission prompts. Comments include differing diagnoses; not independently verified here. This does not explain away the already-observed loopback-only binding and should only become a follow-up branch if reachability still fails after configuration.
- **[#6173 — open](https://github.com/getpaseo/paseo/issues/6173): stale Desktop-launched supervisor loses LAN access for children.** Reporter says Stop daemon, quit Desktop, and reopen replaced the stale process tree; a normal worker Restart was insufficient. Not reproduced or established on this machine, and primarily about outbound child-process access. Do not stop user work merely because this report exists.
- **[#3067 — closed, completed](https://github.com/getpaseo/paseo/issues/3067): macOS 0.3.0 direct LAN regression.** Maintainer says the offending transport PR was reverted and a corrected release shipped. Historical regression, not evidence version 0.15.4 is presently broken.
- **[#6028 — closed, completed](https://github.com/getpaseo/paseo/issues/6028): unreachable direct route failed to fall back to relay.** Early comments predate merge; #5218 later confirms #7616 merged for fallback. Opposite direction from #7613 and not the current loopback problem.
- **[#5218 — open](https://github.com/getpaseo/paseo/issues/5218): iPhone direct/Tailscale disconnects.** Later reports describe cellular loss/verification/reconnect issues, including 0.15.2, while the same phone is stable on Wi-Fi. Relevant to later roaming reliability, not proof local Wi-Fi cannot work.

## Remaining verification

No iPad settings were inspected, no firewall configuration was changed, and no LAN setup was enabled. After changing settings with operator approval, rerun listener and health probes, then verify from the iPad. A self-LAN health success alone cannot prove a second device can reach the Mac.
