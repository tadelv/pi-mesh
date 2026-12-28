// SPDX-License-Identifier: GPL-3.0-or-later
/* global AbortSignal, URL */
import { attemptsForOrigin } from "./mesh-plugin/attempts.ts";
import { continueOnce } from "./fence-fixture/continue.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import {
  BACKGROUND_CONTEXT as c,
  ThingsList,
  idOf,
  defineFacet,
  contribute,
  Session,
  sessionOf,
  until,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import {
  OneThing,
  makeWorkspace,
  Things,
  ServerRuntime,
} from "@earendil-works/pi-roam/v1/server";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
  AgentKind,
  SessionWorkspace,
  SessionControl,
} from "@earendil-works/pi-roam/v1/sessions";
import {
  testServer,
  TEST_MODEL_PROVIDER,
  owner,
  testModelProvider,
  ids,
} from "@earendil-works/pi-roam/v1/testing";
import { Fence, fixture, Placement } from "./fence-fixture/contract.ts";

for (const terminal of [true, false])
  test(
    `isolated required start fence: one placement, ${terminal ? "terminal exit" : "ordinary worker loss"}, no recovery on retry or restart`,
    { timeout: 45000 },
    async (t) => {
      const dir = await mkdtemp(join(tmpdir(), "fence-"));
      let server;
      t.after(async () => {
        try {
          await server?.close(c);
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      });
      for (const name of ["server.ts", "contract.ts", "worker.ts"])
        await copyFile(
          new URL(`./fence-fixture/${name}`, import.meta.url),
          join(dir, name),
        );
      await writeFile(
        join(dir, "plugin.json"),
        JSON.stringify({
          name: "mesh.fence-fixture",
          title: "Isolated start fence",
          version: "0.0.1",
          description: "Deny unmatched workers in one disposable test only.",
        }),
      );
      await writeFile(
        join(dir, "package.json"),
        JSON.stringify({
          name: "mesh-fence-probe",
          type: "module",
          version: "0.0.1",
          peerDependencies: { "@earendil-works/pi-roam": "1.12.0" },
        }),
      );
      let runner;
      const facet = defineFacet((host) =>
        contribute(host, "test.fence-probe.runtime", (self) => {
          const runtime = self.registry(ServerRuntime);
          runner = () => runtime.value.runner(c);
        }),
      );
      const storeDir = await mkdtemp(join(tmpdir(), "outbox-"));
      t.after(() => rm(storeDir, { recursive: true, force: true }));
      for (const name of [
        "attempts.ts",
        "plugin.ts",
        "plugin.json",
        "package.json",
      ])
        await copyFile(
          new URL(`./mesh-plugin/${name}`, import.meta.url),
          join(storeDir, name),
        );
      await writeFile(
        join(storeDir, "server.ts"),
        `import {defineFacet} from '@earendil-works/pi-roam/v1';import {serveAttemptStore} from './attempts.ts';export default defineFacet(serveAttemptStore);`,
      );
      server = await testServer(
        {
          facets: [{ name: "test.fence-probe", facet }],
          plugins: [TEST_MODEL_PROVIDER, dir, storeDir],
          idleMs: 30000,
        },
        c,
      );
      const root = (fn) =>
        server.host.root(fn, withAbortSignal(AbortSignal.timeout(6000), c));
      const admin = await owner(server, c);
      const folder = await realpath(server.home);
      const project = await root(async (ctx) => {
        const things = await ctx.get(Things, {});
        return (
          await makeWorkspace(
            things,
            Project,
            {
              workspace: await things.pi({}, ctx),
              name: "One disposable project",
              by: { kind: "person", person: admin.person },
              input: { folder: ids.folder(folder) },
            },
            ctx,
          )
        ).workspace;
      });
      const provider = await testModelProvider(
        server,
        {
          workspace: project,
          by: admin,
          script: ["One verified answer", "Unexpected second answer"],
        },
        c,
      );
      const session = await root(async (ctx) => {
        const machine = await until(
          (await ctx.get(OneThing, { kind: ThisDevice.name })).thing,
          (id) => !!id,
          ctx,
        );
        assert.ok(machine, "pinned test machine exists");
        return sessionOf(
          (
            await makeWorkspace(
              await ctx.get(Things, {}),
              SessionWorkspace,
              {
                workspace: project,
                name: "Disposable attempt",
                by: { kind: "plugin", plugin: fixture.name },
                input: {
                  shared: false,
                  location: { kind: "folder", location: { machine, folder } },
                  model: {
                    provider,
                    model: ids.model("faux-1"),
                    thinking: "off",
                  },
                },
              },
              ctx,
            )
          ).workspace,
        );
      });
      const conversation = await root(async (ctx) => {
        const things = await ctx.get(ThingsList, {
          workspace: session,
          kind: AgentKind.name,
          from: "",
        });
        const { rows } = await until(
          things.list,
          (list) => list.rows.length > 0,
          ctx,
        );
        assert.equal(rows.length, 1);
        const agent = await ctx.get(AgentKind.contract, {
          workspace: session,
          thing: idOf(AgentKind, rows[0]),
        });
        return until(agent.main, (value) => value !== null, ctx);
      });
      // Synthetic trusted destination. The origin, outbox, wake and receipt are real.
      const origin = { originSessionId: session, conversationId: conversation };
      const storeAt = (ctx) => attemptsForOrigin(ctx, async () => origin);
      const projection = await root(async (ctx) => {
        const store = storeAt(ctx);
        const { attempt } = await store.create({
          requestId: randomUUID(),
          peerId: randomUUID(),
          assignment: "Synthetic remote work",
        });
        const binding = {
          peerId: attempt.peerId,
          delegationId: attempt.delegationId,
          attemptId: attempt.attemptId,
          sessionId: randomUUID(),
          submissionId: "3",
        };
        await store.bind(binding);
        const projection = {
          ...binding,
          revision: 1,
          outcome: { kind: "input-required", requestId: randomUUID() },
        };
        await store.reviseOutcome(projection);
        return projection;
      });
      const notice = async () =>
        root(async (ctx) => (await storeAt(ctx).listNotifications()).rows[0]);
      const { requestId } = await notice();
      const ref = {
        session,
        conversation,
        attempt: requestId,
        peer: projection.peerId,
      };
      const dispatch = (eligibility, place) =>
        root((ctx) =>
          continueOnce(
            storeAt(ctx),
            origin,
            requestId,
            async () => ({ projection, eligibility }),
            place,
          ),
        );
      let calls = 0;
      const unexpected = async () => {
        calls++;
        throw Error("unexpected handoff");
      };
      const fence = (method, input = {}) =>
        root(async (ctx) => (await ctx.get(Fence, {}))[method](input, ctx));

      const denied = async (id, label) => {
        const current = await runner();
        await assert.rejects(
          current.start(Session({ session: id }), c),
          /No fresh attempt permit/,
          label,
        );
        assert.deepEqual(current.pids(), [], "denied before forking");
      };
      assert.equal(await fence("phase"), "empty");
      await denied(session, "no implicit startup grant");
      assert.equal(await dispatch("busy", unexpected), "not-reserved");
      assert.equal(
        (await notice()).state,
        "pending",
        "busy leaves the notice outside the worker inbox",
      );
      assert.deepEqual((await runner()).pids(), []);
      const submit = async (offer) => {
        calls++;
        assert.equal(offer.notice, "A delegated attempt needs input.");
        assert.equal(offer.requestId, ref.attempt);
        assert.equal(await fence("reserve", ref), true);
        await denied(
          randomUUID(),
          "a different session cannot consume this permit",
        );
        assert.equal(
          await fence("reserve", ref),
          false,
          "duplicate start refused",
        );
        return root(async (ctx) => {
          const placement = await ctx.get(Placement, { session });
          const input = { conversation, attempt: ref.attempt };
          await assert.rejects(
            placement.place({ ...input, attempt: randomUUID() }, ctx),
            /Attempt not permitted/,
            "a fresh worker is not admission for another attempt",
          );
          const receipt = await placement.place(input, ctx);
          assert.equal(receipt.session, session);
          assert.equal(receipt.conversation, conversation);
          assert.equal(receipt.requestId, `mesh.fence-fixture:${ref.attempt}`);
          assert.match(
            receipt.submissionId,
            /^[1-9][0-9]*$/,
            "actual Durable submission, not the local request ID",
          );
          assert.ok(["queued", "placed", "done"].includes(receipt.status));
          await assert.rejects(
            placement.place({ ...input, attempt: randomUUID() }, ctx),
            /Placement already consumed/,
            "worker cannot admit a second attempt",
          );
          return { ...receipt, requestId: offer.requestId };
        });
      };
      let verified, failure;
      const result = await dispatch("ready", async (offer) => {
        try {
          verified = await submit(offer);
        } catch (error) {
          failure = error;
          throw error;
        }
        if (!terminal) throw Error("receipt lost after real acceptance");
        return verified;
      });
      if (failure) throw failure;
      assert.ok(verified, "trusted offer produced a real verified placement");
      assert.equal(result, terminal ? "accepted" : "unknown");
      assert.equal((await notice()).state, result);
      assert.equal(calls, 1, "busy did not hand off; ready did exactly once");
      await root(async (ctx) => {
        const control = await ctx.get(SessionControl, { session });
        for (let i = 0; i < 80; i++) {
          const answer = await control.answer(
            { conversation, entries: 10 },
            ctx,
          );
          if (answer.answers.length) {
            assert.deepEqual(
              answer.answers.map((a) => a.text),
              ["One verified answer"],
            );
            return;
          }
          await wait(25);
        }
        assert.fail(
          "the issued permit starts a real worker and admits the exact input",
        );
      });
      const running = await runner();
      assert.equal(
        running.pids().length,
        1,
        "real worker before terminal stop",
      );
      await assert.rejects(
        fence("terminal", { ...ref, peer: randomUUID() }),
        /Attempt mismatch/,
        "different origin cannot stop",
      );
      await assert.rejects(
        fence("terminal", {
          ...ref,
          conversation: String(Number(ref.conversation) + 1),
        }),
        /Attempt mismatch/,
        "different conversation cannot stop",
      );
      assert.equal(running.pids().length, 1);
      if (terminal) {
        assert.equal(await fence("terminal", ref), true);
        assert.equal(
          await fence("terminal", ref),
          true,
          "terminal stop is idempotent",
        );
      } else {
        await running.stop(session);
      }
      assert.deepEqual(running.pids(), [], "exit verified before retry");
      running.retry(session);
      await denied(session, "stock retry does not rearm the start fence");
      server = await server.restart(c);
      assert.equal(
        await fence("phase"),
        terminal ? "stopped" : "reserved",
        "slot survived restart",
      );
      assert.equal(
        await fence("reserve", { ...ref, attempt: randomUUID() }),
        false,
        "dedicated slot cannot be reused",
      );
      await denied(session, "restart cannot reopen a stopped worker");
      assert.equal(await dispatch("ready", unexpected), "not-reserved");
      assert.equal(
        (await notice()).state,
        result,
        "restart preserves acceptance or uncertainty",
      );
      assert.equal(calls, 1, "reconciliation never retries an uncertain input");
      assert.deepEqual(server.errors, []);
    },
  );
