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
import { MeshPanel } from "./own.ts";
import { meshPlugin } from "./plugin.ts";
import { MeshNavigation, type NavigationHost } from "./contract.ts";

type Row = {
  reply?: boolean;
  peer: string;
  id: string;
  name: string;
  href?: string;
};
const Pane = plugin(meshPlugin.name).sidePart<undefined>("panel");
const messages = meshPlugin.messages({ en: { title: "Mesh federation" } });

function MeshView({ session }: { session: SessionId }) {
  const hold = useHeld(MeshPanel, { session }, []);
  const navigation = useHeld(MeshNavigation, { session }, []);
  const [hosts, setHosts] = useState<NavigationHost[]>([]);
  const [active, setActive] = useState<boolean>();
  const [rows, setRows] = useState<Row[]>([]);
  const [target, setTarget] = useState<Row>();
  const [offer, setOffer] = useState(false);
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
  // This is a snapshot, not an endless cache. Drop links when leaving the
  // page or at the next refresh; don't display the previous request on error.
  useEffect(() => {
    if (!hosts.length) return;
    const clear = () => setHosts([]);
    const timeout = setTimeout(clear, 15000);
    document.addEventListener("visibilitychange", clear);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", clear);
    };
  }, [hosts]);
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
            setHosts([]);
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
                setRows([]);
                setHosts([]);
                if (navigation.kind !== "ready")
                  throw new Error("Navigation unavailable");
                setHosts(
                  await navigation.held.plain.list({}, BACKGROUND_CONTEXT),
                );
              })
            }
          >
            List mesh sessions
          </button>
          {hosts.map(({ peer, available, sessions }) => (
            <section key={peer}>
              <h4>{peer}</h4>
              {!available ? (
                <p>Host unavailable</p>
              ) : sessions.length === 0 ? (
                <p>No exported Roam sessions</p>
              ) : (
                <ul>
                  {sessions.map(({ session: id, title, href }) => (
                    <li key={`${peer}/${id}`}>
                      {title}{" "}
                      {href && (
                        <a href={href} target="_blank" rel="noreferrer">
                          Open on owner host
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setTarget(undefined);
                setRows([]);
                setHosts([]);
                setRows(await api.list({}, BACKGROUND_CONTEXT));
              })
            }
          >
            List chat recipients
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                setTarget(undefined);
                setRows([]);
                setHosts([]);
                const available = await api.replies({}, BACKGROUND_CONTEXT);
                setRows(available.map((r) => ({ ...r, reply: true })));
                if (!available.length)
                  setStatus("No verified reply addresses available.");
              })
            }
          >
            List reply addresses
          </button>
          <ul>
            {rows.map((row) => (
              <li key={`${row.peer}/${row.id}`}>
                <button
                  disabled={busy}
                  onClick={() => {
                    setOffer(false);
                    setText("");
                    setTarget(row);
                  }}
                >
                  {row.reply ? "Reply to " : ""}
                  {row.name} · {row.peer}
                </button>
              </li>
            ))}
          </ul>
          {target && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(async () => {
                  if (target.reply) {
                    setRows([]);
                    setTarget(undefined);
                  }
                  const sent = target.reply
                    ? await api.reply(
                        { selection: target.id, text },
                        BACKGROUND_CONTEXT,
                      )
                    : await api.send(
                        { peer: target.peer, id: target.id, text, offer },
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
              {!target.reply && target.id.startsWith("pi-mesh-roam:") && (
                <label>
                  <input
                    type="checkbox"
                    checked={offer}
                    onChange={(event) => setOffer(event.currentTarget.checked)}
                  />
                  Allow one explicit reply for 10 minutes
                </label>
              )}
              <button disabled={busy || !text.trim()} type="submit">
                {target.reply ? "Send reply" : "Send mesh chat"}
              </button>
            </form>
          )}
        </>
      )}
      <output>{status}</output>
    </section>
  );
}

function Mesh({ session }: { session: SessionId }) {
  return <MeshView key={session} session={session} />;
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
