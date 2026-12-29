// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState } from "react";
import {
  BACKGROUND_CONTEXT,
  defineFacet,
  Translations,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { appView, InfoIcon, useHeld } from "@earendil-works/pi-roam/v1/web";
import { History } from "./history.ts";
import { trial, notice, answer } from "./contract.ts";
const messages = trial.messages({ en: { title: "M8 saved conversation" } });
const App = trial.app("history");
function Saved() {
  const held = useHeld(History, {}, []);
  const api = held.kind === "ready" ? held.held.plain : undefined;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    session: string;
    attempt: string;
    state: string;
    decision?: string;
  } | null>();
  useEffect(() => {
    setResult(undefined);
    if (!api) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      abort.abort();
      setResult(null);
    }, 6000);
    void api
      .read({}, withAbortSignal(abort.signal, BACKGROUND_CONTEXT))
      .then(
        (value) => {
          if (!abort.signal.aborted) setResult(value);
        },
        () => {
          if (!abort.signal.aborted) setResult(null);
        },
      )
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [api, revision]);
  return (
    <main
      style={{
        maxWidth: "42rem",
        margin: "auto",
        padding: "1.5rem",
        overflowWrap: "anywhere",
        lineHeight: 1.55,
        overflowY: "auto",
        maxHeight: "100%",
      }}
    >
      <h1>M8 · Restart decision</h1>
      <p>Read-only receipt · Phobos</p>
      {!api || !result ? (
        <p role="status">
          {held.kind === "loading" || (api && result === undefined)
            ? "Checking saved status…"
            : "Saved exchange unavailable."}
        </p>
      ) : (
        <section data-mesh-history="" aria-live="polite">
          {result.state === "accepted" && result.decision ? (
            <>
              <h2>Verified exchange</h2>
              <p>
                <strong>Mesh</strong>
                <br />
                {notice}
              </p>
              <p>
                <strong>Phobos</strong>
                <br />
                {answer}
              </p>
              <p>Decision: {result.decision}</p>
            </>
          ) : (
            <p>
              {["unknown", "reserved"].includes(result.state)
                ? "Delivery unconfirmed. Do not retry."
                : "No verified reply recorded."}
            </p>
          )}
          <p>
            Attempt: {result.attempt}
            <br />
            Session: {result.session}
          </p>
        </section>
      )}
      <button
        data-refresh-history=""
        type="button"
        disabled={!api || result === undefined}
        onClick={() => {
          setResult(undefined);
          setRevision((n) => n + 1);
        }}
      >
        Refresh saved status
      </button>
    </main>
  );
}
export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  appView(self, {
    id: App,
    title: messages.message("title"),
    icon: InfoIcon,
    component: Saved,
  });
});
