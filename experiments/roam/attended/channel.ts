// SPDX-License-Identifier: GPL-3.0-or-later
import { type Socket } from "node:net";
import { performance } from "node:perf_hooks";
import { Buffer } from "node:buffer";
export function requireTrial(ok: unknown): asserts ok {
  if (!ok) throw Error("Trial condition not met");
}
export function uuid(value: unknown): asserts value is string {
  requireTrial(
    typeof value === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
        value,
      ),
  );
}
export function channel(socket: Socket, signal: AbortSignal) {
  const controller = new AbortController();
  const bound = AbortSignal.any([controller.signal, signal]);
  const close = () => {
    controller.abort();
    socket.destroy();
  };
  socket.on("error", close);
  socket.on("close", close);
  socket.on("end", close);
  signal.addEventListener("abort", close, { once: true });
  const live = () => !bound.aborted && !socket.destroyed;
  const chunks = socket[Symbol.asyncIterator]();
  let pending = "";
  const send = (...parts: string[]) => {
    requireTrial(
      live() && parts.every((p) => /^[a-zA-Z0-9_-]{1,128}$/.test(p)),
    );
    socket.write(parts.join(" ") + "\n");
  };
  async function receive(count: number, timeout = 30000) {
    const end = performance.now() + timeout;
    const timer = setTimeout(close, timeout);
    try {
      while (!pending.includes("\n")) {
        const chunk = await chunks.next();
        requireTrial(!chunk.done && Buffer.isBuffer(chunk.value));
        pending += chunk.value.toString("utf8");
        requireTrial(pending.length <= 1024);
      }
      const i = pending.indexOf("\n");
      const parts = pending.slice(0, i).split(" ");
      pending = pending.slice(i + 1);
      requireTrial(
        live() &&
          performance.now() < end &&
          parts.length === count &&
          parts.every((p) => /^[a-zA-Z0-9_-]{1,128}$/.test(p)),
      );
      return parts;
    } finally {
      clearTimeout(timer);
    }
  }
  async function expect(timeout: number, ...parts: string[]) {
    const result = await receive(parts.length, timeout);
    requireTrial(parts.every((v, i) => v === result[i]));
  }
  return { send, receive, expect, close, live, signal: bound };
}
export type Link = ReturnType<typeof channel>;
