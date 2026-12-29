// SPDX-License-Identifier: GPL-3.0-or-later
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { appView, InfoIcon, useHeld } from "@earendil-works/pi-roam/v1/web";
import { trial, Result } from "./contract.ts";
const messages = trial.messages({ en: { title: "Correction receipt" } });
function Receipt() {
  const hold = useHeld(Result, {}, ["receipt"]);
  if (hold.kind !== "ready") return <p>Receipt unavailable</p>;
  const { attempt, status } = hold.held.data.receipt;
  return (
    <main>
      <h1>Isolated correction</h1>
      <p>{attempt}</p>
      <p role="status" data-correction={status}>
        {status === "steered"
          ? "Corrected marker: GREEN"
          : status === "waiting"
            ? "Waiting for the correction decision"
            : status === "denied"
              ? "No correction authorized"
              : "Correction unconfirmed. Do not retry."}
      </p>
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
