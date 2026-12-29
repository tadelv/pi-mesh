// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortController */
import { randomUUID } from "node:crypto";
import { createConnection } from "node:net";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { channel } from "./phone/channel.ts";
import { bridge, verify } from "./phone/bridge.mjs";
import { makeHost } from "./fence-fixture/host.mjs";
test("ADR 0106: used request, changed stage, job and decision cannot select a control", () => {
  const frame = [
    "1",
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
    "100",
  ];
  const labels = ["steer", "abort", "stop", "leave"];
  const used = new Set();
  const reply = [...frame, randomUUID(), "1"];
  for (let i = 0; i < frame.length; i++)
    assert.throws(
      () => verify(frame, reply.with(i, randomUUID()), used, labels),
      /Trial condition/,
    );
  assert.equal(verify(frame, reply, used, labels), "abort");
  assert.throws(() => verify(frame, reply, used, labels), /Trial condition/);
});
for (const mode of ["owner", "valid", "forged", "withdrawn", "lost", "main"])
  test(
    `ADR 0106 one-use owner channel: ${mode}`,
    { timeout: 18000 },
    async (t) => {
      const data = await mkdtemp("/tmp/phone-");
      t.after(() => rm(data, { recursive: true, force: true }));
      const host = await makeHost(t, () => false, ["No worker"]);
      const phone = bridge();
      const owner = randomUUID();
      const cancel = new AbortController();
      let client, handshake;
      phone.pin({
        project: host.project,
        session: host.session,
        main: host.conversation,
        attempt: randomUUID(),
        delegation: randomUUID(),
        peer: randomUUID(),
      });
      const opened = phone.open(t, data, owner, async () => {
        const base = join(data, "m8-phone");
        const cfg = JSON.parse(await readFile(join(base, "pins.json"), "utf8"));
        client = channel(
          createConnection(join(base, "trial.sock")),
          cancel.signal,
        );
        handshake = client
          .expect(3000, cfg.server, cfg.run)
          .then(() =>
            client.send(
              cfg.client,
              cfg.run,
              mode === "owner" ? randomUUID() : owner,
              cfg.peer,
              cfg.project,
              cfg.session,
              cfg.main,
              cfg.attempt,
              cfg.delegation,
            ),
          );
      });
      if (mode === "owner") {
        await assert.rejects(opened, /Trial condition/);
        return;
      }
      await opened;
      await handshake;
      let starts = 0;
      const copy = { ...host };
      const action = phone.offer("new");
      assert.throws(() => phone.offer("new"), /Trial condition/);
      const { done } = await action(
        copy,
        cancel.signal,
        0,
        "",
        ["Start once"],
        "Do not authorize",
        () => ++starts,
      );
      const frame = await client.receive(8, 3000);
      if (mode === "main")
        copy.inspect = async (ctx) => ({
          ...(await host.inspect(ctx)),
          main: "other",
        });
      if (mode === "lost") client.close();
      else {
        client.send(
          ...(mode === "forged" ? frame.with(6, randomUUID()) : frame),
          randomUUID(),
          "0",
        );
        if (mode === "withdrawn") cancel.abort();
      }
      if (mode === "valid") assert.equal(await done, 1);
      else await assert.rejects(done, /Trial condition|Destination approval/);
      assert.equal(starts, Number(mode === "valid"));
      client.close();
    },
  );
