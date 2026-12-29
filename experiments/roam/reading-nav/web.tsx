// SPDX-License-Identifier: GPL-3.0-or-later
import { useState } from "react";
import {
  BACKGROUND_CONTEXT,
  defineFacet,
  Translations,
} from "@earendil-works/pi-roam/v1";
import { appView, InfoIcon, useHeld } from "@earendil-works/pi-roam/v1/web";
import { MeshNavigation } from "../mesh-plugin/contract.ts";
import { Binding, directory, type Route } from "./contract.ts";
import { links } from "./links.ts";
const messages = directory.messages({ en: { title: "Mesh conversations" } });
function Roster({ route }: { route: Route }) {
  const hold = useHeld(MeshNavigation, { session: route.source }, []);
  const [result, set] = useState<ReturnType<typeof links>>();
  const [pending, busy] = useState(false);
  const [checked, mark] = useState(false);
  async function refresh() {
    if (hold.kind !== "ready" || pending) return;
    busy(true);
    set(undefined);
    try {
      set(links(route, await hold.held.plain.list({}, BACKGROUND_CONTEXT)));
    } catch {
      set(undefined);
    } finally {
      busy(false);
      mark(true);
    }
  }
  return (
    <main
      style={{
        maxWidth: "40rem",
        margin: "auto",
        padding: "1rem",
        overflowWrap: "anywhere",
      }}
    >
      <h1>Mesh conversations</h1>
      <button
        data-list-saved=""
        disabled={pending || hold.kind !== "ready"}
        onClick={() => void refresh()}
      >
        {pending ? "Checking…" : "List mesh sessions"}
      </button>
      {hold.kind === "ready" && result ? (
        <section>
          <h2>{result.title}</h2>
          <p>
            {route.peer} · {route.session}
          </p>
          <p>
            <a data-passive="" href={result.saved} rel="noreferrer">
              Read saved text
            </a>
          </p>
          <p>Opens on the owning host. Sign in there to read.</p>
          <p>
            <a data-interactive="" href={result.live} rel="noreferrer">
              Open interactive Coding (may start a worker)
            </a>
          </p>
        </section>
      ) : checked && !pending ? (
        <p data-no-route="">No matching session available</p>
      ) : null}
    </main>
  );
}
function Library() {
  const hold = useHeld(Binding, {}, ["route"]);
  if (hold.kind !== "ready") return <p>Navigation unavailable</p>;
  const route = hold.held.data.route;
  return <Roster key={JSON.stringify(route)} route={route} />;
}
export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  appView(self, {
    id: directory.app("sessions"),
    title: messages.message("title"),
    icon: InfoIcon,
    component: Library,
  });
});
