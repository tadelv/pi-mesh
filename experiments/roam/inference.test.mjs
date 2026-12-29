// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal,process */
import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  BACKGROUND_CONTEXT as c,
  until,
  withAbortSignal,
  withTicks,
  ThingsList,
  idOf,
  sessionOf,
} from "@earendil-works/pi-roam/v1";
import { owner, ids, testServer } from "@earendil-works/pi-roam/v1/testing";
import {
  Things,
  makeWorkspace,
  makeThing,
} from "@earendil-works/pi-roam/v1/server";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
  AgentConversation,
  AgentKind,
  SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import { inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { Local, model } from "./inference-fixture/contract.ts";
import { nonce, mode } from "./inference-fixture/scenario.ts";
import { leaveOut } from "./inference-host.mjs";
import { body } from "./inference-fixture/codec.ts";
const ctx = () => withAbortSignal(AbortSignal.timeout(15000), c);
const simulated = process.env.M7_INFERENCE === "mock";
const fault = process.env.M7_FAULT;
const final = mode === "text" ? nonce.toUpperCase() : "RECORDED";
const phases = mode === "text" ? ["text"] : ["declare", "settle"];
test(
  `ADR ${mode === "delegate" ? "0090" : "0089"} ${simulated ? "offline" : "local Ollama"} ${mode}`,
  { timeout: 150000 },
  async (t) => {
    assert.ok(["text", "declare", "delegate"].includes(mode));
    assert.match(nonce, /^[a-f0-9]{12}$/);
    const received = [];
    if (simulated) {
      const stub = createServer(async (req, res) => {
        let data = "";
        for await (const chunk of req) data += chunk;
        const phase = phases[received.length];
        received.push(phase);
        if (
          !phase ||
          req.method !== "POST" ||
          req.url !== "/api/chat" ||
          req.headers.authorization ||
          req.headers.cookie ||
          data !== body(phase, nonce)
        )
          return res.writeHead(400).end();
        if (fault === "redirect")
          return res.writeHead(307, { Location: "/second" }).end();
        const message =
          phase === "declare"
            ? {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    function: {
                      name: "report_attempt",
                      arguments: { kind: "input-required" },
                    },
                  },
                ],
              }
            : { role: "assistant", content: final };
        if (fault === "settlement" && phase === "settle")
          message.content = "unverified";
        if (fault === "other")
          message.tool_calls[0].function.name = "unoffered";
        if (fault === "extra") message.tool_calls.push(message.tool_calls[0]);
        if (fault === "oversize") message.content = "x".repeat(20000);
        res.writeHead(200, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            model: model.id,
            message,
            done: true,
            done_reason: "stop",
          }),
        );
      });
      stub.listen(49439, "127.0.0.1");
      await once(stub, "listening");
      t.after(() => stub.close());
    } else assert.equal(process.env.M7_INFERENCE, "private-local");
    if (fault?.startsWith("scheduled")) {
      assert.equal(simulated, true);
      await (
        await import("./inference-scheduled.mjs")
      ).scheduledTrial(t, fault);
      assert.deepEqual(received, phases);
      return;
    }
    if (mode === "delegate") {
      const { inference } = await import("./inference-host.mjs");
      const { makeDestination } =
        await import("./fence-fixture/destination.mjs");
      const { agent, connect, verifiedOutcome } =
        await import("./fence-fixture/transport.mjs");
      const caller = randomUUID(),
        destinationId = randomUUID(),
        tuple = { delegation_id: randomUUID(), attempt_id: randomUUID() };
      let audit;
      const dest = await makeDestination(
        t,
        { peer: caller, destinationId, ...tuple },
        undefined,
        undefined,
        {
          inference:
            fault === "witness"
              ? { ...inference, witnessed: async () => false }
              : inference,
          audited: (e) => {
            audit = e;
          },
        },
      );
      const { receipt, peer, options } = await connect(
        t,
        caller,
        destinationId,
        dest,
        tuple,
      );
      const published = await dest.observed();
      assert.deepEqual(received, simulated ? phases : []);
      const { server, session, conversation } = dest.host;
      const client = await server.client(await owner(server, ctx()), ctx());
      const page = await client.root(
        async (read) =>
          withTicks(
            await read.get(AgentConversation, { session, conversation }),
            "read",
          ).entries({ order: "ascending", limit: 20 }, read),
        ctx(),
      );
      assert.equal(page.more, false);
      const inputs = page.items.filter((e) => inputAuthor(e));
      assert.equal(inputs.length, 1);
      assert.equal(inputAuthor(inputs[0]).plugin, "mesh.fence-fixture");
      const messages = page.items
        .flatMap((e) => e.model ?? [])
        .filter((m) => m.role !== "system");
      assert.deepEqual(
        messages.map((m) => m.role),
        ["user", "assistant", "toolResult", "assistant"],
      );
      const call = messages[1].content[0];
      assert.equal(call.name, "report_attempt");
      assert.equal(call.arguments.kind, "input-required");
      assert.equal(messages[2].toolCallId, call.id);
      assert.equal(messages[2].isError, false);
      assert.equal(
        messages[3].stopReason,
        fault === "settlement" ? "error" : "stop",
      );
      assert.equal(await inference.witnessed(), true);
      if (fault !== "settlement") {
        assert.equal(audit.submissionId, receipt.submission_id);
        assert.equal(audit.plugin, "mesh.fence-fixture");
        assert.equal(audit.inputs, "1");
        assert.equal(audit.answers, "2");
        assert.equal(audit.queued, "0");
      }
      assert.equal(
        published,
        !fault,
        "an isolated declaration requires settlement and independent witnesses",
      );
      dest.allowRead(caller, receipt);
      const read = () =>
        agent.sendSkill(peer, "roam.outcome", receipt, options);
      if (fault) await assert.rejects(read(), { code: -32004 });
      else {
        assert.equal(audit.modelSettled, true);
        const report = verifiedOutcome(await read(), receipt);
        assert.equal(report.outcome.kind, "input-required");
        assert.equal(report.revision, 1);
        t.diagnostic(
          `Verified delegation ${tuple.attempt_id}, submission ${receipt.submission_id}, decision ${report.outcome.request_id}`,
        );
      }
      assert.deepEqual(dest.host.starts, [dest.host.session]);
      assert.deepEqual(dest.host.server.errors, []);
      return;
    }
    const server = await testServer(
      {
        plugins: [resolve("inference-fixture")],
        leaveOut,
        recording: "none",
      },
      ctx(),
    );
    t.after(() => server.close(ctx()));
    assert.deepEqual(server.errors, []);
    const admin = await owner(server, ctx());
    const by = { kind: "person", person: admin.person };
    const session = await server.host.root(async (root) => {
      const things = await root.get(Things, {});
      const { workspace } = await makeWorkspace(
        things,
        Project,
        {
          workspace: await things.pi({}, root),
          name: "Disposable",
          by,
          input: { folder: ids.folder(server.home) },
        },
        root,
      );
      const { thing: provider } = await makeThing(
        things,
        Local,
        { workspace, by, name: "Keyless fixture", input: {} },
        root,
      );
      return sessionOf(
        (
          await makeWorkspace(
            things,
            SessionWorkspace,
            {
              workspace,
              by,
              name: "Private synthetic turn",
              input: {
                shared: false,
                model: {
                  provider,
                  model: ids.model(model.id),
                  thinking: "off",
                },
              },
            },
            root,
          )
        ).workspace,
      );
    }, ctx());
    const client = await server.client(admin, ctx());
    const conversation = await client.root(async (read) => {
      const things = await read.get(ThingsList, {
        workspace: session,
        kind: AgentKind.name,
        from: "",
      });
      const [row] = (await until(things.list, (v) => v.rows.length === 1, read))
        .rows;
      const agent = await read.get(AgentKind.contract, {
        workspace: session,
        thing: idOf(AgentKind, row),
      });
      return until(agent.main, (v) => !!v, read);
    }, ctx());
    const feed = (fn) =>
      client.root(
        async (read) =>
          fn(
            await read.get(AgentConversation, { session, conversation }),
            read,
          ),
        ctx(),
      );
    const requestId = randomUUID();
    await feed((ref, read) =>
      withTicks(ref, "send").submit(
        {
          parts: [
            fault === "input"
              ? "UNRELATED-CANARY"
              : `Isolated ${mode} ${nonce}`,
          ],
          requestId,
          whenBusy: "followUp",
        },
        read,
      ),
    );
    const end = Date.now() + (simulated ? 9000 : 125000);
    let entries = [];
    while (Date.now() < end) {
      const page = await feed((ref, read) =>
        withTicks(ref, "read").entries({ order: "ascending", limit: 20 }, read),
      );
      assert.equal(page.more, false);
      entries = page.items;
      if (
        entries.some((e) =>
          e.model?.some(
            (m) => m.role === "assistant" && m.stopReason !== "toolUse",
          ),
        )
      )
        break;
      await delay(100);
    }
    const messages = entries
      .flatMap((e) => e.model ?? [])
      .filter((m) => m.role !== "system");
    const roles = messages.map((m) => m.role);
    t.diagnostic(
      `Roles ${roles.join(",")}; fixture requests ${received.length}`,
    );
    const expected =
      mode === "text" ? ["text"] : ["declare", "report", "settle"];
    if (fault === "settlement") {
      assert.deepEqual(roles, ["user", "assistant", "toolResult", "assistant"]);
      assert.equal(messages.at(-1).stopReason, "error");
      assert.deepEqual(received, phases);
      assert.deepEqual((await readdir("witness")).sort(), expected);
      return;
    }
    if (fault) {
      assert.equal(simulated, true);
      assert.deepEqual(
        await readdir("witness"),
        fault === "input" ? [] : ["declare"],
      );
      assert.deepEqual(
        roles,
        ["user", "assistant"],
        "refusal releases no tool event",
      );
      assert.equal(messages.at(-1).stopReason, "error");
      assert.equal(messages.at(-1).errorMessage, "Isolated inference refused");
      assert.deepEqual(
        received,
        fault === "input" ? [] : ["declare"],
        "no fallback or retry",
      );
      return;
    }
    assert.deepEqual(
      roles,
      mode === "text"
        ? ["user", "assistant"]
        : ["user", "assistant", "toolResult", "assistant"],
    );
    assert.equal(
      entries.filter((e) => inputAuthor(e)?.kind === "person").length,
      1,
    );
    const input = entries.find((e) => inputAuthor(e));
    assert.equal(inputAuthor(input).person, admin.person);
    assert.equal(messages[0].content.at(-1).text, `Isolated ${mode} ${nonce}`);
    assert.ok(input.id < entries.at(-1).id);
    t.diagnostic(
      `Original main entry ${input.id} to answer ${entries.at(-1).id}`,
    );
    const answer = messages.at(-1);
    assert.equal(answer.stopReason, "stop");
    assert.equal(answer.model, model.id);
    assert.equal(answer.content.length, 1);
    assert.equal(answer.content[0].text, final);
    if (mode === "declare") {
      const [, assistant, result] = messages;
      assert.equal(assistant.stopReason, "toolUse");
      assert.equal(assistant.content.length, 1);
      const [call] = assistant.content;
      assert.equal(call.type, "toolCall");
      assert.equal(call.name, "report_attempt");
      assert.deepEqual(call.arguments, { kind: "input-required" });
      assert.equal(result.toolCallId, call.id);
      assert.equal(result.isError, false);
      assert.equal(result.content[0].text, "Recorded declaration");
    }
    assert.deepEqual(
      (await readdir("witness")).sort(),
      expected,
      "exclusive provider and executor witnesses",
    );
    if (simulated) assert.deepEqual(received, phases);
    assert.deepEqual(server.errors, []);
  },
);
