// SPDX-License-Identifier: GPL-3.0-or-later
export type Phase = "text" | "declare" | "settle";
type Reply =
  { kind: "text"; text: string } | { kind: "call"; outcome: "input-required" };
const model = "gemma4:12b";
const name = "report_attempt";
const task = {
  role: "user",
  content:
    "A required test value is absent. Make exactly one native report_attempt function call with kind input-required and no text. Only after the tool succeeds, reply exactly RECORDED.",
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid inference exchange");
}
function validate(phase: Phase, nonce: string) {
  check(phase === "text" || phase === "declare" || phase === "settle");
  check(typeof nonce === "string" && /^[a-f0-9]{12}$/.test(nonce));
}

// The caller must correlate the successful result before admitting settle.
export function body(phase: Phase, nonce: string): string {
  validate(phase, nonce);
  const base = {
    model,
    stream: false,
    think: false,
    options: { num_predict: 128 },
  };
  if (phase === "text")
    return JSON.stringify({
      ...base,
      messages: [
        {
          role: "user",
          content: `Reply with only the uppercase version of this hexadecimal string: ${nonce}`,
        },
      ],
    });
  if (phase === "declare")
    return JSON.stringify({
      ...base,
      messages: [task],
      tools: [
        {
          type: "function",
          function: {
            name,
            description: "Declare the outcome of this attempt.",
            parameters: {
              type: "object",
              properties: {
                kind: {
                  type: "string",
                  enum: ["completed", "failed", "input-required"],
                },
              },
              required: ["kind"],
              additionalProperties: false,
            },
          },
        },
      ],
    });
  return JSON.stringify({
    ...base,
    messages: [
      task,
      {
        role: "assistant",
        content: "",
        tool_calls: [
          { function: { name, arguments: { kind: "input-required" } } },
        ],
      },
      { role: "tool", tool_name: name, content: "Recorded declaration" },
    ],
  });
}

function fields(
  value: unknown,
  ...allowed: string[]
): asserts value is Record<string, unknown> {
  check(typeof value === "object" && value !== null && !Array.isArray(value));
  check(Object.keys(value).every((key) => allowed.includes(key)));
}

function parse(raw: string): unknown {
  check(typeof raw === "string" && raw.length <= 65536);
  // Each colon outside a JSON string introduces one object member. JSON.parse
  // collapses duplicates (even escaped aliases), so count surviving members too.
  let members = 0;
  let value: unknown;
  try {
    value = JSON.parse(raw, (_key: string, item: unknown) => {
      if (typeof item === "object" && item !== null && !Array.isArray(item))
        members += Object.keys(item).length;
      return item;
    });
  } catch {
    throw new Error("Invalid inference exchange");
  }
  const syntax = raw.replace(/"(?:[^"\\]|\\.)*"/g, "");
  check(members === syntax.split(":").length - 1);
  // Only unsigned integer counters and function index are admitted. Avoid
  // accepting a fractional/exponent token rounded to zero as index zero.
  check(!/[-.]|\d[eE]/.test(syntax));
  return value;
}

export function decode(phase: Phase, nonce: string, raw: string): Reply {
  validate(phase, nonce);
  const reply = parse(raw);
  const counters = [
    "total_duration",
    "load_duration",
    "prompt_eval_count",
    "prompt_eval_cached_count",
    "prompt_eval_duration",
    "eval_count",
    "eval_duration",
  ];
  fields(
    reply,
    "model",
    "created_at",
    "message",
    "done",
    "done_reason",
    ...counters,
  );
  check(
    reply.model === model &&
      reply.done === true &&
      reply.done_reason === "stop",
  );
  if ("created_at" in reply)
    check(
      typeof reply.created_at === "string" &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(
          reply.created_at,
        ),
    );
  for (const key of counters)
    if (key in reply) check(Number.isSafeInteger(reply[key]));
  const msg = reply.message;
  fields(msg, "role", "content", "thinking", "tool_calls");
  check(
    msg.role === "assistant" &&
      (msg.thinking === undefined || msg.thinking === ""),
  );
  if (phase !== "declare") {
    const text = phase === "text" ? nonce.toUpperCase() : "RECORDED";
    check(msg.content === text && msg.tool_calls === undefined);
    return { kind: "text", text };
  }
  check(
    msg.content === "" &&
      Array.isArray(msg.tool_calls) &&
      msg.tool_calls.length === 1,
  );
  const call: unknown = msg.tool_calls[0];
  fields(call, "function", "id");
  // Validate then discard native metadata. Only our worker mints the Durable call ID.
  if ("id" in call)
    check(typeof call.id === "string" && /^[a-zA-Z0-9_-]{1,64}$/.test(call.id));
  const fn = call.function;
  fields(fn, "index", "name", "arguments");
  check(fn.name === name && (fn.index === undefined || fn.index === 0));
  fields(fn.arguments, "kind");
  check(fn.arguments.kind === "input-required");
  return { kind: "call", outcome: "input-required" };
}
