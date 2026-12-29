# ADR 0089 — Constrained inference in a disposable Roam worker

Evaluate a real model without exposing a project, any real prompt or the
coding tool registry. [Source assessment](../research/roam-isolated-inference.md).
No live provider setup, registry or policy changes. This first proof is
local, not LAN orchestration or general model compatibility.

1. Separate disposable stock testServer and worker, synthetic private session,
   pinned provider, model `gemma4:12b`, no credentials. Exclude prompt sources,
   external tools and auxiliary providers. Never use Roam's conversation as
   a request body. Reconstruct only a fixed synthetic task. Reject unexpected
   phase, tool result or user input. No silent retries or alternate providers.
2. Local operator only: use a dedicated ephemeral Ollama process bound to
   loopback on a separate port, no cloud, no pulls, verified preinstalled
   manifest, private model copy and home. Restrict trial processes to local
   network traffic; no device policy changes. Stop on failed isolation checks.
   Never reconfigure the normal daemon or infer its safety from its URL.
3. One non-streaming request per phase. First prove a fresh synthetic text
   transformation with zero tools. Separately, offer only `report_attempt`
   for one missing-input task. Require a native `input-required` function
   call. Permit the second request only after its successful correlated
   result. Require `RECORDED` as the real final text. Never convert free
   text into calls, fabricate answers, or consume a prefix of a response.
4. Model code is untrusted data. Only release the exact allowed text or
   fully validated call. No model-supplied code, URLs, credentials or
   arbitrary arguments. Invalid responses terminate without execution. Check
   the original Durable entries and actual provider request counts separately.
   Test refusal paths offline before using real weights. A missing proof is
   unverified, not permission to change the expected result.

The first integration uses a test owner, not a plugin-authored delegation.
Bind the only synthetic challenge nonce and actual main at provider entry;
reserve each request and reporter once with exclusive files in the private
trial directory. A stock worker restart cannot repeat a reserved phase.
Validate the native call ID as optional bounded metadata, then discard it.
Only the locally issued ID may correlate the original call and tool result.
Neither the native ID nor the original transcript crosses into the rebuilt
settlement prompt. No claim that the deliberately zeroed usage is measured.
The checked-in shell runner is offline only; an isolated operator stages
the local inference variant separately after the preflight.
