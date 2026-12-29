// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState } from "react";
import {
  BACKGROUND_CONTEXT,
  defineFacet,
  Translations,
  withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { appView, InfoIcon, useHeld } from "@earendil-works/pi-roam/v1/web";
import { History, reader, type Page } from "./contract.ts";
const messages = reader.messages({ en: { title: "Saved conversation" } });
function Saved() {
  const [sessionId] = useState(() => {
    const ids = new URLSearchParams(window.location.search).getAll(
      "savedSession",
    );
    return ids.length === 1 ? ids[0] : undefined;
  });
  const held = useHeld(History, {}, []);
  const api = held.kind === "ready" ? held.held.plain : undefined;
  const [snapshot, set] = useState<{ source: typeof api; page?: Page }>();
  useEffect(() => {
    if (!api || !sessionId) return;
    const abort = new AbortController();
    const timer = setTimeout(() => {
      abort.abort();
      set({ source: api });
    }, 6000);
    void api
      .read(
        { session: sessionId },
        withAbortSignal(abort.signal, BACKGROUND_CONTEXT),
      )
      .then(
        (page) => {
          if (!abort.signal.aborted) set({ source: api, page });
        },
        () => {
          if (!abort.signal.aborted) set({ source: api });
        },
      )
      .finally(() => clearTimeout(timer));
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [api, sessionId]);
  if (!sessionId) return <p>Saved conversation unavailable</p>;
  if (!api || snapshot?.source !== api || !snapshot.page)
    return (
      <p role="status">
        {held.kind === "loading" || (api && snapshot?.source !== api)
          ? "Opening saved text…"
          : "Saved conversation unavailable"}
      </p>
    );
  const { session, main, saved, earlier, rows } = snapshot.page;
  return (
    <main
      style={{
        maxHeight: "100%",
        overflowY: "auto",
        maxWidth: "44rem",
        margin: "auto",
        padding: "1rem",
        overflowWrap: "anywhere",
        lineHeight: 1.55,
      }}
    >
      <h1>Saved conversation</h1>
      <p>Read only · {new Date(saved).toLocaleString()}</p>
      <small>
        Session {session} · Main {main}
      </small>
      <p>
        Text only. Tools, attachments and other entries may be missing. Not
        live.
      </p>
      {earlier && <p>Earlier entries not included</p>}
      {rows.map(({ role, text }, i) =>
        role === "Omitted" ? (
          <p key={i}>
            <em>{text}</em>
          </p>
        ) : (
          <article
            key={i}
            style={{
              padding: "1rem",
              marginBottom: "1rem",
              borderInlineStart: `3px solid ${role === "You" ? "#598caf" : "#3e9b81"}`,
            }}
          >
            <strong>{role}</strong>
            <div data-saved={role} style={{ whiteSpace: "pre-wrap" }}>
              {text}
            </div>
          </article>
        ),
      )}
    </main>
  );
}
export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  appView(self, {
    id: reader.app("saved"),
    title: messages.message("title"),
    icon: InfoIcon,
    component: Saved,
  });
});
