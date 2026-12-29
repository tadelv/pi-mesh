// SPDX-License-Identifier: GPL-3.0-or-later
import { contribute, defineFacet } from "@earendil-works/pi-roam/v1";
import { ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { trial } from "./contract.ts";
import { endpoint } from "./endpoint.ts";
import { ask } from "./decision.ts";
import { requireTrial, uuid } from "./channel.ts";
export default defineFacet((host) => {
  contribute(host, trial.id("release"), (self) => {
    const runtime = self.registry(ServerRuntime);
    self.open(
      async () => {
        const control = new AbortController();
        const timer = setTimeout(() => {
          void endpoint(
            runtime.value,
            "destination",
            control.signal,
            async (link, cfg) => {
              const [delegation, attempt, session] = await link.receive(3);
              uuid(delegation);
              uuid(attempt);
              uuid(session);
              link.send("ready", attempt);
              const [same, submission, decision] = await link.receive(
                3,
                1450000,
              );
              uuid(decision);
              requireTrial(
                same === attempt &&
                  submission &&
                  /^[1-9][0-9]*$/.test(submission),
              );
              const request = await ask(
                runtime.value,
                link,
                `Artemis · Gemma 4 reported a missing test value. Share only the “needs input” status and decision ID with Phobos? No transcript, value or further execution. Attempt ${attempt}, worker session ${session}, submission ${submission}, decision ${decision}, peer ${cfg.peer}.`,
                "Share status with Phobos",
                150000,
              );
              link.send("release", attempt, submission, decision, request);
              await link.expect(360000, "finished", attempt);
            },
          ).catch(() => console.error("M8 release unavailable"));
        }, 1200);
        return () => {
          clearTimeout(timer);
          control.abort();
        };
      },
      async (close) => close(),
    );
  });
});
