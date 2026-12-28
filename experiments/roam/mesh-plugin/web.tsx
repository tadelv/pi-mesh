// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState } from "react";
import {
  BACKGROUND_CONTEXT,
  defineFacet,
  type SessionId,
  Translations,
} from "@earendil-works/pi-roam/v1";
import {
  ChatBubbleIcon,
  plugin,
  useHeld,
} from "@earendil-works/pi-roam/v1/web";
import {
  SessionParts,
  sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { meshPlugin, MeshPanel } from "./contract.ts";

type Row = { peer: string; id: string; name: string; href?: string };
const Pane = plugin(meshPlugin.name).sidePart<undefined>("panel");
const messages = meshPlugin.messages({ en: { title: "Mesh federation" } });

function Mesh({ session }: { session: SessionId }) {
  const hold = useHeld(MeshPanel, { session }, []);
  const [active, setActive] = useState<boolean>();
  const [rows, setRows] = useState<Row[]>([]);
  const [target, setTarget] = useState<Row>();
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const api = hold.kind === "ready" ? hold.held.plain : undefined;
  useEffect(() => {
    if (!api) return;
    let mounted = true;
    void api.status({}, BACKGROUND_CONTEXT).then(
      (enabled) => {
        if (mounted) setActive(enabled);
      },
      () => {
        if (mounted) setStatus("Mesh status unavailable.");
      },
    );
    return () => {
      mounted = false;
    };
  }, [api]);
  if (!api)
    return (
      <p>
        {hold.kind === "loading"
          ? "Loading mesh…"
          : "Mesh is available to the Roam owner only."}
      </p>
    );
  const run = async (call: () => Promise<void>) => {
    setBusy(true);
    setStatus("");
    try {
      await call();
    } catch {
      setStatus("Mesh request refused or unavailable. No automatic retry.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-label="Mesh federation">
      <h3>Mesh (isolated)</h3>
      <p>
        Exporting this session lets authenticated mesh members see its title and
        address. The destination still checks access.
      </p>
      <button
        disabled={busy || active === undefined}
        onClick={() =>
          void run(async () => {
            setRows([]);
            setTarget(undefined);
            setActive(
              await api.participate({ enabled: !active }, BACKGROUND_CONTEXT),
            );
          })
        }
      >
        {active ? "Withdraw session" : "Export session"}
      </button>
      {active && (
        <>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setTarget(undefined);
                setRows(await api.list({}, BACKGROUND_CONTEXT));
              })
            }
          >
            List mesh sessions
          </button>
          <ul>
            {rows.map((row) => (
              <li key={`${row.peer}/${row.id}`}>
                <button disabled={busy} onClick={() => setTarget(row)}>
                  {row.name} · {row.peer}
                </button>
                {row.href && (
                  <a href={row.href} target="_blank" rel="noreferrer">
                    Open on owner host
                  </a>
                )}
              </li>
            ))}
          </ul>
          {target && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  const sent = await api.send(
                    { peer: target.peer, id: target.id, text },
                    BACKGROUND_CONTEXT,
                  );
                  setText("");
                  setStatus(`Mesh chat: ${sent}`);
                });
              }}
            >
              <label>
                Chat to {target.name}{" "}
                <input
                  value={text}
                  onChange={(event) => setText(event.currentTarget.value)}
                  maxLength={4096}
                />
              </label>
              <button disabled={busy || !text.trim()} type="submit">
                Send mesh chat
              </button>
            </form>
          )}
        </>
      )}
      <output>{status}</output>
    </section>
  );
}

export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(SessionParts, [
    sidePart({
      token: Pane,
      title: messages.message("title"),
      icon: ChatBubbleIcon,
      component: Mesh,
    }),
  ]);
});
