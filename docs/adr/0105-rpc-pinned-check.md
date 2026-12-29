# ADR 0105 — Delegate one real repository check, not arbitrary shell

Use the ADR 0104 path on a small repeatable project task: the offline
inference codec and approval regression suite at `5425334`. Replace the
marker workload. The destination copies three reviewed files into a fresh
job, verifying fixed hashes before staging and again before execution.
No model, caller, browser or environment variable supplies a command,
path, executable, test pattern, source bytes or expected result. The Pi
extension invokes its own Node executable with fixed arguments, no shell,
empty environment, bounded output and time, and Node permissions limited
to reading the staged suite. This is defence in depth for reviewed code,
not a sandbox for untrusted repositories. No model calls or project content
sharing. The extension must verify a full passing run with no skips and
read back an exclusive per-job report before returning success.

The queued instruction requests counts. Require the exact corrected answer
in addition to the tool result and independent destination checks. The
controller remains deterministic. The report can be displayed as a fixed
verified result alongside the originating attempt, never arbitrary tool
text or a new instruction. Keep the existing generic continuation notice.
No release on missing or ambiguous evidence. A failed test or a broken
harness is not a verified successful assignment; no fallback or replay.
