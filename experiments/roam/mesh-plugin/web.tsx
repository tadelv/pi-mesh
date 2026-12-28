// SPDX-License-Identifier: GPL-3.0-or-later
import { useEffect, useState } from "react";
import {
  BACKGROUND_CONTEXT,
  RequestInbox,
  withAbortSignal,
  defineFacet,
  type SessionId,
  Translations,
} from "@earendil-works/pi-roam/v1";
import {
  ChatBubbleIcon,
  InfoIcon,
  plugin,
  useHeld,
} from "@earendil-works/pi-roam/v1/web";
import {
  SessionParts,
  sidePart,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { MeshPanel, MeshOverseer } from "./own.ts";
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
const messages = meshPlugin.messages({
  en: { title: "Mesh federation", overseer: "Mesh Overseer" },
});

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

const Monitor = plugin(meshPlugin.name).sidePart<undefined>("overseer");
type Report = {
  main: string;
  worker: string;
  observed: string;
  more: boolean;
  moreNotifications: boolean;
  notifications: {
    delegation: string;
    attempt: string;
    revision: number;
    outcome: string;
    decision?: string;
    delivery: string;
  }[];
  attempts: {
    delegation: string;
    attempt: string;
    peer: string;
    assignment: string;
    continuation: string;
    dispatch: string;
    session?: string;
    submission?: string;
    job?: string;
    outcome?: string;
    revision?: number;
  }[];
  runs: {
    id: string;
    name: string;
    state: string;
    activity: string;
    warnings: string[];
  }[];
};
type RemoteStatus = {
  peer: string;
  available: boolean;
  rows: {
    session: string;
    main: string;
    worker: string;
    remaining: number;
    runs: { id: string; state: string; activity: number; started: number }[];
  }[];
};
function remoteState(
  hosts: RemoteStatus[] | undefined,
  peer: string,
  session: string,
) {
  const host = hosts?.find((h) => h.peer === peer);
  if (!host?.available) return "observer unavailable";
  const report = host.rows.find((row) => row.session === session);
  if (!report) return "run state not shared";
  return (
    <>
      <p>Worker: {report.worker} · last report</p>
      {report.runs.length === 0 ? (
        "No turns reported"
      ) : (
        <ul>
          {report.runs.map((run) => (
            <li key={run.id}>
              {run.id === report.main ? "Main" : "Subagent"} · {run.id} —{" "}
              {run.state} ·{" "}
              {run.activity
                ? new Date(run.activity).toLocaleString()
                : "no entry reported"}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
function OverseerView({ session }: { session: SessionId }) {
  const status = useHeld(MeshOverseer, { session }, []);
  const inbox = useHeld(RequestInbox, {}, []);

  const api = status.kind === "ready" ? status.held.plain : undefined;
  const requests = inbox.kind === "ready" ? inbox.held.plain : undefined;
  const [snapshot, setSnapshot] = useState<{
    local: Report;
    pending?: number;
    hosts?: NavigationHost[];
    remote?: RemoteStatus[];
  }>();
  const [sharing, setSharing] = useState("");
  const [message, setMessage] = useState("Checking session access…");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stale: ReturnType<typeof setTimeout> | undefined;
    let reading: AbortController | undefined;
    const clear = () => {
      clearTimeout(timer);
      clearTimeout(stale);
      reading?.abort();
      setSnapshot(undefined);
    };
    const read = async () => {
      if (disposed || !api || document.hidden) return;
      const controller = new AbortController();
      reading = controller;
      const ctx = withAbortSignal(
        AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        BACKGROUND_CONTEXT,
      );
      try {
        const started = performance.now();
        const [local, pending, observation] = await Promise.all([
          api.snapshot({}, ctx),
          requests?.count({}, ctx).catch(() => undefined),

          api.observe({}, ctx).catch(() => undefined),
        ]);
        if (controller.signal.aborted || disposed) return;
        const hosts = observation?.hosts,
          remote = observation?.status;
        const elapsed = performance.now() - started;
        let lifetime = 15000;
        const fresh = remote?.map((h) => ({
          ...h,
          rows: h.rows.filter((r) => r.remaining > elapsed),
        }));
        for (const h of fresh ?? []) {
          for (const row of h.rows)
            lifetime = Math.min(lifetime, row.remaining - elapsed);
        }
        setSnapshot({
          local,
          ...(fresh ? { remote: fresh } : {}),
          ...(pending === undefined ? {} : { pending }),
          ...(hosts ? { hosts } : {}),
        });
        clearTimeout(stale);
        stale = setTimeout(() => {
          setSnapshot(undefined);
          setMessage("Observation expired.");
        }, lifetime);
      } catch {
        if (controller.signal.aborted || disposed) return;
        setSnapshot(undefined);
        setMessage(
          "Observation unavailable. Check owner access and session availability.",
        );
      } finally {
        if (!controller.signal.aborted && !disposed)
          timer = setTimeout(() => void read(), 5000);
      }
    };
    const visibility = () => {
      clear();
      setMessage("Checking session access…");
      void read();
    };
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      disposed = true;
      clear();
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [api, requests, refresh]);
  return (
    <section aria-label="Mesh Overseer" style={{ overflowWrap: "anywhere" }}>
      <h3>Mesh Overseer</h3>
      <button onClick={() => setRefresh((n) => n + 1)}>Refresh status</button>
      {!snapshot ? (
        <p role="status">
          {status.kind === "ready" || status.kind === "loading"
            ? message
            : "Owner access required."}
        </p>
      ) : (
        <>
          <h4>This session</h4>
          <p>
            Worker: {snapshot.local.worker} · checked{" "}
            {new Date(snapshot.local.observed).toLocaleTimeString()}
          </p>
          <p>
            Inbox on this installation:{" "}
            {snapshot.pending === undefined
              ? "unavailable"
              : `${snapshot.pending} actionable`}
          </p>
          <p>Last reports, not task outcomes</p>
          {!snapshot.local.runs.some((r) => r.id === snapshot.local.main) && (
            <p>Main · no report yet</p>
          )}
          <ul>
            {snapshot.local.runs.map((r) => (
              <li key={r.id}>
                <strong>
                  {r.name} · {r.id}
                </strong>{" "}
                — {r.state}
                <br />
                Last entry: {r.activity}
                {r.warnings.map((w) => (
                  <p key={w}>{w}</p>
                ))}
              </li>
            ))}
          </ul>
          <p>
            Share worker state, conversation IDs, turn states and times with
            configured observers. No messages or names.
          </p>
          <button
            onClick={() => {
              if (!api) return;
              setSharing("Publishing…");
              void api.share({}, BACKGROUND_CONTEXT).then(
                (ok) =>
                  setSharing(
                    ok
                      ? "Snapshot published for up to 15 seconds."
                      : "Not shared.",
                  ),
                () =>
                  setSharing(
                    "Sharing unconfirmed. Check participation and observer configuration.",
                  ),
              );
            }}
            disabled={sharing === "Publishing…"}
          >
            Share one snapshot
          </button>
          <output>{sharing}</output>
          <h4>Delegations · conversation {snapshot.local.main}</h4>
          {snapshot.local.notifications.length > 0 && (
            <section>
              <h5>Recorded outcomes · not live</h5>
              <ul>
                {snapshot.local.notifications.map((n) => (
                  <li key={`${n.delegation}:${n.attempt}:${n.revision}`}>
                    <strong>{n.outcome}</strong>
                    {n.decision && <> · Decision {n.decision}</>}
                    <br />
                    Attempt {n.attempt} · revision {n.revision}
                    <br />
                    Follow-up: {n.delivery}
                    {n.delivery === "accepted"
                      ? " (input only)"
                      : n.delivery === "reserved" || n.delivery === "unknown"
                        ? " · do not retry"
                        : ""}
                  </li>
                ))}
              </ul>
              {snapshot.local.moreNotifications && (
                <p>Showing only the first 50 notifications.</p>
              )}
            </section>
          )}
          {!snapshot.local.attempts.length && <p>No recorded delegations.</p>}
          {snapshot.local.attempts.map((row) => (
            <details key={row.attempt}>
              <summary>
                {row.outcome ??
                  (row.dispatch === "bound"
                    ? "Outcome unknown"
                    : row.dispatch)}{" "}
                · {row.peer}
              </summary>
              <p>{row.assignment}</p>
              <p>
                {row.continuation} · {row.dispatch}
              </p>
              <p>
                Delegation {row.delegation}
                <br />
                Attempt {row.attempt}
              </p>
              {row.session && (
                <p>
                  Session {row.session}
                  <br />
                  Submission {row.submission}
                  {row.job && (
                    <>
                      <br />
                      Job {row.job}
                    </>
                  )}
                </p>
              )}
              {row.revision !== undefined && (
                <p>Recorded revision {row.revision} · not a live check</p>
              )}
              {row.dispatch === "uncertain" && (
                <p>Dispatch unconfirmed. Do not retry.</p>
              )}
            </details>
          ))}
          {snapshot.local.more && <p>Showing only the first 50 attempts.</p>}
          <h4>Other hosts</h4>
          {snapshot.hosts === undefined ? (
            <p>Navigation unavailable. Check participation.</p>
          ) : snapshot.hosts.length === 0 ? (
            <p>No configured hosts.</p>
          ) : (
            snapshot.hosts.map((h) => (
              <section key={h.peer}>
                <strong>{h.peer}</strong>
                {!h.available ? (
                  <p>Host unavailable</p>
                ) : h.sessions.length === 0 ? (
                  <p>No exported Roam sessions</p>
                ) : (
                  <ul>
                    {h.sessions.map((row) => (
                      <li key={row.session}>
                        {row.href ? (
                          <a href={row.href} target="_blank" rel="noreferrer">
                            {row.title}
                          </a>
                        ) : (
                          row.title
                        )}{" "}
                        · {row.session} ·{" "}
                        {remoteState(snapshot.remote, h.peer, row.session)}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))
          )}
        </>
      )}
    </section>
  );
}
function Overseer({ session }: { session: SessionId }) {
  return <OverseerView key={session} session={session} />;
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
    sidePart({
      token: Monitor,
      title: messages.message("overseer"),
      icon: InfoIcon,
      component: Overseer,
    }),
  ]);
});
