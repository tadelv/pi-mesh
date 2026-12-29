// SPDX-License-Identifier: GPL-3.0-or-later
import { request } from "node:http";
import { Buffer } from "node:buffer";
import { body, decode, type Phase } from "./codec.ts";

// Only the rebuilt synthetic payload, never the caller's context/options.
export async function exchange(
  phase: Phase,
  nonce: string,
  signal: AbortSignal,
) {
  const payload = body(phase, nonce);
  const raw = await new Promise<string>((resolve, reject) => {
    const fail = () => reject(Error("Local inference unavailable"));
    const req = request(
      {
        hostname: "127.0.0.1",
        port: 49439,
        path: "/api/chat",
        method: "POST",
        agent: false,
        signal,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("error", fail);
        if (
          res.statusCode !== 200 ||
          !/^application\/json(?:;|$)/i.test(res.headers["content-type"] ?? "")
        ) {
          res.destroy();
          return fail();
        }
        res.on("data", (part: Buffer) => {
          total += part.length;
          if (total > 16384) {
            res.destroy();
            fail();
            return;
          }
          chunks.push(part);
        });
        res.on("end", () => {
          if (!res.complete || signal.aborted) return fail();
          try {
            resolve(
              new TextDecoder("utf-8", { fatal: true }).decode(
                Buffer.concat(chunks),
              ),
            );
          } catch {
            fail();
          }
        });
      },
    );
    req.on("error", fail);
    req.end(payload);
  });
  signal.throwIfAborted();
  return decode(phase, nonce, raw);
}
