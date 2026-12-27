// SPDX-License-Identifier: GPL-3.0-or-later
//
// ADR 0020 spike fixture: a Session worker whose model request stays in flight
// until the test releases it (or aborts it).
//
// The started marker is the positive control for "the turn actually started".
// Without it a "still running" assertion passes trivially when nothing ran.
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
} from "@earendil-works/pi-ai";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { consumeInternalProcessRole } from "../../src/experimental/process.ts";
import { runSessionWorkerWithHarness } from "../../src/experimental/session-worker.ts";

/** One scripted response, as accepted by `fauxProvider().setResponses`. */
type FauxStep = Parameters<ReturnType<typeof fauxProvider>["setResponses"]>[0];

if (
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const role = consumeInternalProcessRole();
  if (role !== "session-worker")
    throw new Error(
      "ADR 0020 slow worker requires a session-worker invocation",
    );
  void runSessionWorkerWithHarness(
    process.argv.slice(2),
    async (databasePath, options) => {
      if (
        options.provider !== "anthropic" ||
        options.model !== "claude-sonnet-4-5"
      ) {
        throw new Error(
          `Unexpected slow worker model: ${options.provider}/${options.model}`,
        );
      }
      const startedPrefix = process.env.ADR0020_STARTED;
      const releasePrefix = process.env.ADR0020_RELEASE;
      if (startedPrefix === undefined || releasePrefix === undefined) {
        throw new Error(
          "ADR 0020 slow worker requires ADR0020_STARTED and ADR0020_RELEASE",
        );
      }
      const faux = fauxProvider();
      let turn = 0;
      // Each call re-appends itself, so one worker can serve more than one turn.
      const slowResponse: FauxStep = async (_context, streamOptions) => {
        turn += 1;
        const index = turn;
        faux.appendResponses([slowResponse]);
        writeFileSync(`${startedPrefix}.${index}`, "started");
        await new Promise<void>((resolvePromise, reject) => {
          const poll = setInterval(() => {
            if (existsSync(`${releasePrefix}.${index}`)) {
              clearInterval(poll);
              resolvePromise();
            }
          }, 20);
          streamOptions?.signal?.addEventListener(
            "abort",
            () => {
              clearInterval(poll);
              reject(
                new DOMException("The operation was aborted", "AbortError"),
              );
            },
            { once: true },
          );
        });
        return fauxAssistantMessage(`slow answer ${index}`, { timestamp: 20 });
      };
      faux.setResponses([slowResponse]);
      const models = createModels();
      models.setProvider(faux.provider);
      const harness = await Harness.open(
        await openNodeSqliteStorage(databasePath),
        { models, registry: createRegistry() },
        BACKGROUND_CONTEXT,
      );
      const model = faux.getModel();
      const conversation = await harness.root(BACKGROUND_CONTEXT, {
        agent: {
          cwd: options.metadata.cwd,
          model: { provider: model.provider, modelId: model.id },
        },
      });
      return { harness, conversation };
    },
  ).catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}
