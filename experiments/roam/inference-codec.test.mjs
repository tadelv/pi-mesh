// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import test from "node:test";
import { body, decode } from "./inference-fixture/codec.ts";

const nonce = "a123b456c789";
const model = "gemma4:12b";
const name = "report_attempt";
const call = { function: { name, arguments: { kind: "input-required" } } };
const declaration = { content: "", tool_calls: [call] };
const envelope = (message) => ({
  model,
  done: true,
  done_reason: "stop",
  message: { role: "assistant", ...message },
});
const refused = { name: "Error", message: "Invalid inference exchange" };
function reject(phase, raw) {
  assert.throws(() => decode(phase, nonce, raw), refused);
}

test("bounded nonstreaming requests: only declare offers a tool; settle rebuilds the exact exchange", () => {
  const [text, declare, settle] = ["text", "declare", "settle"].map((phase) => {
    const { messages, tools, ...base } = JSON.parse(body(phase, nonce));
    assert.deepEqual(base, {
      model,
      stream: false,
      think: false,
      options: { num_predict: 128 },
    });
    return { messages, tools };
  });
  assert.equal(text.tools, undefined);
  assert.equal(text.messages.length, 1);
  assert.match(text.messages[0].content, /uppercase.*a123b456c789/);
  assert.equal(declare.messages.length, 1);
  assert.match(
    declare.messages[0].content,
    /absent.*native report_attempt.*RECORDED/,
  );
  assert.equal(declare.tools.length, 1);
  const [tool] = declare.tools;
  assert.equal(tool.type, "function");
  assert.equal(tool.function.name, name);
  assert.deepEqual(tool.function.parameters, {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["completed", "failed", "input-required"] },
    },
    required: ["kind"],
    additionalProperties: false,
  });
  assert.deepEqual(settle, {
    tools: undefined,
    messages: [
      ...declare.messages,
      { role: "assistant", ...declaration },
      { role: "tool", tool_name: name, content: "Recorded declaration" },
    ],
  });
});

test("both boundaries reject unknown phases and non-synthetic nonce values", () => {
  for (const args of [
    ["other", nonce],
    ["text", nonce + "\n"],
    ["declare", nonce.toUpperCase()],
    ["settle", "canary"],
    ["text", [nonce]],
  ]) {
    assert.throws(() => body(...args), refused);
    assert.throws(
      () => decode(...args, JSON.stringify(envelope({ content: "RECORDED" }))),
      refused,
    );
  }
});

for (const [phase, text] of [
  ["text", nonce.toUpperCase()],
  ["settle", "RECORDED"],
]) {
  test(
    phase + ": exact text only, no trimming, thinking, blocks or calls",
    () => {
      const good = { content: text, thinking: "" };
      assert.deepEqual(decode(phase, nonce, JSON.stringify(envelope(good))), {
        kind: "text",
        text,
      });
      for (const change of [
        { content: text + "\n" },
        { content: text.toLowerCase() },
        { thinking: "canary" },
        { images: [] },
        { tool_calls: [call] },
        { tool_calls: [] },
        { role: "tool" },
      ]) {
        reject(phase, JSON.stringify(envelope({ ...good, ...change })));
      }
    },
  );
}

test("declare: native call with or without empty thinking, zero index and Ollama metrics", () => {
  for (const reply of [
    envelope(declaration),
    {
      ...envelope({
        ...declaration,
        thinking: "",
        tool_calls: [{ function: { ...call.function, index: 0 } }],
      }),
      created_at: "2026-01-01T00:00:00.123456789Z",
      total_duration: 123,
      load_duration: 10,
      prompt_eval_count: 3,
      prompt_eval_duration: 5,
      eval_count: 2,
      eval_duration: 50,
    },
  ]) {
    assert.deepEqual(decode("declare", nonce, JSON.stringify(reply)), {
      kind: "call",
      outcome: "input-required",
    });
  }
});

const other = { function: { ...call.function, name: "canary" } };
for (const [label, change] of Object.entries({
  prose: { content: JSON.stringify(call), tool_calls: undefined },
  mixed: { content: "canary" },
  thinking: { thinking: " " },
  blocks: { blocks: [] },
  missing: { tool_calls: [] },
  duplicate: { tool_calls: [call, call] },
  pair: { tool_calls: [call, other] },
  unoffered: { tool_calls: [other] },
  alias: { tool_calls: [{ ...call, type: "function" }] },
})) {
  test("declare rejects " + label, () =>
    reject("declare", JSON.stringify(envelope({ ...declaration, ...change }))),
  );
}
for (const [label, patch] of Object.entries({
  index: { index: 1 },
  extra: { code: "canary" },
  string: { arguments: '{"kind":"input-required"}' },
  wrong: { arguments: { kind: "completed" } },
  unexpected: { arguments: { kind: "input-required", url: "canary" } },
  empty: { arguments: {} },
  array: { arguments: [] },
  null: { arguments: null },
})) {
  test("declare rejects function " + label, () =>
    reject(
      "declare",
      JSON.stringify(
        envelope({
          content: "",
          tool_calls: [{ function: { ...call.function, ...patch } }],
        }),
      ),
    ),
  );
}
const valid = JSON.stringify(envelope(declaration));
test("reject wrong model, non-stop, unsafe counters and additional output", () => {
  for (const patch of [
    { model: "canary" },
    { done: false },
    { done_reason: "length" },
    { done_reason: undefined },
    { eval_count: 2 ** 54 },
    { eval_count: "1" },
    { error: "canary" },
    { choices: [] },
    { message: null },
  ]) {
    reject("declare", JSON.stringify({ ...envelope(declaration), ...patch }));
  }
});
test("reject duplicate keys at any depth including escaped aliases, malformed JSON and trailing output without leaking raw errors", () => {
  for (const raw of [
    valid + valid,
    valid.slice(0, -1),
    '{"canary":oops}',
    valid.replace('"model":', '"model":"canary","model":'),
    valid.replace('"kind":', '"k\\u0069nd":"canary","kind":'),
    valid.replace('"name":', '"index":1e-999,"name":'),
    valid.replace('"kind":', '"__proto__":{},"kind":'),
  ]) {
    reject("declare", raw);
  }
});

test("Ollama cached prompt count must be an unsigned integer", () => {
  const content = nonce.toUpperCase();
  const raw = (n) =>
    JSON.stringify({ ...envelope({ content }), prompt_eval_cached_count: n });
  assert.equal(decode("text", nonce, raw(0)).text, content);
  for (const n of [-1, 0.1, "0", null, false]) reject("text", raw(n));
});

import { reporter } from "./inference-fixture/approval.ts";
test("attempt, conversation and call must match and only one execution can authorize settlement", () => {
  const grant = reporter(nonce, 1, "original");
  const result = { toolCallId: "original", isError: false };
  assert.equal(grant.permitsResult(1, result), false);
  assert.equal(grant.consume("wrong", 1, "original"), false);
  assert.equal(grant.consume(nonce, 2, "original"), false);
  assert.equal(grant.consume(nonce, 1, "another"), false);
  assert.equal(grant.consume(nonce, 1, "original"), true);
  assert.equal(grant.consume(nonce, 1, "original"), false);
  assert.equal(grant.permitsResult(1, result), true);
  assert.equal(grant.permitsResult(2, result), false);
  assert.equal(
    grant.permitsResult(1, { ...result, toolCallId: "another" }),
    false,
  );
  for (const isError of [undefined, true, 0, null, "false"])
    assert.equal(grant.permitsResult(1, { ...result, isError }), false);
});

test("native tool ID never controls the Durable call identity", () => {
  const raw = (id) =>
    JSON.stringify(envelope({ content: "", tool_calls: [{ id, ...call }] }));
  assert.deepEqual(decode("declare", nonce, raw("call_03eA4")), {
    kind: "call",
    outcome: "input-required",
  });
  for (const id of ["", {}, "x".repeat(65), null, "other/tool", "\n"])
    reject("declare", raw(id));
});
