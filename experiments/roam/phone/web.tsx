// SPDX-License-Identifier: GPL-3.0-or-later
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, InfoIcon, useHeld } from "@earendil-works/pi-roam/v1/web";
import { trial, Result } from "./contract.ts";
const messages = trial.messages({ en: { title: "Remote test result" } });
const states = {
  held: "Pi asked to run tests. Choose a control in Inbox.",
  queued: "Correction queued. Answer the test request in Inbox.",
  accepted:
    "27 passed, 0 skipped. The disposable trial conversation accepted one follow-up.",
  "notification-only": "27 passed, 0 skipped. Notification only.",
  stopped: "Job exited. No test result.",
  aborted: "Run interrupted. No test result.",
  denied: "No action authorized for this request.",
  unknown: "Result unconfirmed. Do not retry.",
};
function Receipt() {
  const hold = useHeld(Result, {}, ["receipt"]);
  if (hold.kind !== "ready") return <p>Result unavailable</p>;
  const { attempt, session, status } = hold.held.data.receipt;
  return (
    <main style={{ padding: "1rem", overflowWrap: "anywhere" }}>
      <h1>Offline codec checks</h1>
      <p role="status" data-codec={status}>
        {states[status]}
      </p>
      <p>Last recorded status · revision 5425334</p>
      <details>
        <summary>Identify this run</summary>Origin {session}
        <br />
        Attempt {attempt}
      </details>
    </main>
  );
}
export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  appView(self, {
    id: trial.app("result"),
    title: messages.message("title"),
    icon: InfoIcon,
    component: Receipt,
  });
});
