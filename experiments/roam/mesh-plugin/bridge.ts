// SPDX-License-Identifier: GPL-3.0-or-later
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { isAbsolute } from "node:path";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import * as agent from "@pi-mesh/agent/roam";
import type {
  A2AClientOptions,
  PeerRecord,
  PresencePrincipal,
} from "@pi-mesh/agent/roam";
import type { NavigationHost } from "./contract.ts";

type Destination = {
  id: string;
  name: string;
  session?: SessionId;
  href?: string;
};
type Listing = { peer: string; available: boolean; rows: Destination[] };

type ReturnRoute = {
  peer: string;
  ticket: string;
  received: string;
  placement: string;
  source?: string;
};
type Export = {
  readonly replies: Map<string, ReturnRoute>;
  readonly session: SessionId;
  readonly endpoint: string;
  readonly instance: string;
  readonly notices: Set<string>;
  socket?: Socket;
  epoch?: string;
  active: boolean;
  busy: boolean;
  ready?: Promise<void>;
  timer?: ReturnType<typeof setInterval>;
};
type Delivery = (
  session: SessionId,
  notice: string,
  text: string,
  sender: PresencePrincipal,
  current: () => boolean,
  placement?: string,
) => Promise<boolean>;
const uuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value);
const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

function path(value: unknown): string {
  if (typeof value !== "string" || !isAbsolute(value))
    throw new Error("Isolated mesh paths must be absolute");
  return value;
}
function port(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value > 0 &&
    value <= 65535
  );
}

/** No network peer can supply or change a browser origin. */
export function pinnedOrigins(
  raw: unknown,
  loopback: boolean,
): ReadonlyMap<string, string> {
  const origins = new Map<string, string>();
  for (const [peer, value] of Object.entries(record(raw) ?? {})) {
    if (!uuid(peer) || typeof value !== "string")
      throw new Error("Invalid Roam origin binding");
    const url = new URL(value);
    if (
      (url.protocol !== "https:" &&
        !(
          loopback &&
          url.protocol === "http:" &&
          url.hostname === "127.0.0.1"
        )) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash ||
      [...origins.values()].includes(url.origin)
    )
      throw new Error(
        "Roam origins must be distinct HTTPS origins without path or credentials",
      );
    origins.set(peer, url.origin);
  }
  return origins;
}

export class Bridge {
  private readonly exports = new Map<SessionId, Export>();
  private config: ReturnType<typeof this.load> | undefined;
  private closed = false;
  private readonly deliver: Delivery;

  private readonly configPath: () => string;
  constructor(deliver: Delivery, configPath: () => string) {
    this.configPath = configPath;
    this.deliver = deliver;
  }

  private async load() {
    const config = record(
      JSON.parse(await readFile(path(this.configPath()), "utf8")),
    );
    if (!config || !port(config.agentPort))
      throw new Error("Configure the local mesh agent first");
    const broker = path(config.secondarySocket);
    const tlsFile = path(config.roamTlsConfig);
    await agent.loadRoamTlsConfig(tlsFile);
    const origins = pinnedOrigins(
      config.origins,
      config.allowLoopbackNavigation === true,
    );
    const who = record(
      JSON.parse(await readFile(path(config.identityFile), "utf8")),
    );
    const swarmKey = await agent.loadSwarmKey(path(config.swarmKeyFile));
    if (!uuid(who?.peerId) || !swarmKey)
      throw new Error("Isolated mesh identity is unavailable");
    const local = this.peer(who.peerId, "127.0.0.1", config.agentPort);
    const options: A2AClientOptions = {
      identity: { peerId: local.id, name: "Roam federation" },
      swarmKey,
      timeoutMs: 5500,
    };
    await agent.handshake(local, options);
    const observerFile =
      config.observerTlsConfig === undefined
        ? undefined
        : path(config.observerTlsConfig);
    return { agent, broker, origins, local, options, tlsFile, observerFile };
  }

  private ready() {
    if (this.closed) throw new Error("Mesh facet is closed");
    return (this.config ??= this.load().catch((error: unknown) => {
      this.config = undefined;
      throw error;
    }));
  }

  private peer(id: string, host: string, port: number): PeerRecord {
    return {
      id,
      host,
      port,
      name: id,
      serviceType: "mesh",
      txt: {},
      lastSeen: Date.now(),
    };
  }

  private live(entry: Export) {
    return (
      !this.closed &&
      this.exports.get(entry.session) === entry &&
      entry.active &&
      entry.socket?.destroyed === false
    );
  }

  active(session: SessionId): boolean {
    const entry = this.exports.get(session);
    return !!entry && this.live(entry);
  }

  async enable(session: SessionId, name: string) {
    const config = await this.ready();
    if (this.closed || !uuid(session) || this.exports.size >= 128)
      throw new Error("Export is unavailable");
    if (this.exports.has(session)) return this.active(session);
    const entry: Export = {
      session,
      endpoint: config.agent.ROAM_ENDPOINT_PREFIX + randomUUID(),
      instance: randomUUID(),
      notices: new Set(),
      replies: new Map(),
      active: false,
      busy: false,
    };
    this.exports.set(session, entry);
    entry.ready = this.register(entry, name, config);
    try {
      await entry.ready;
      return this.live(entry);
    } catch (error) {
      if (this.exports.get(session) === entry) await this.disable(session);
      throw error;
    }
  }

  private async register(
    entry: Export,
    name: string,
    config: Awaited<ReturnType<Bridge["load"]>>,
  ) {
    const socket = connect(config.broker);
    entry.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () => socket.destroy(new Error("Local broker registration timed out")),
        4000,
      );
      socket.on("error", reject);
      socket.once("close", () => {
        clearTimeout(timer);
        reject(new Error("Local broker disconnected"));
        if (entry.active && this.exports.get(entry.session) === entry)
          void this.disable(entry.session).catch(() => undefined);
      });
      socket.on(
        "data",
        config.agent.createIntercomFrameReader(
          (frame) => {
            const parsed = record(frame);
            if (
              parsed?.type === "registered" &&
              parsed.sessionId === entry.endpoint
            ) {
              clearTimeout(timer);
              resolve();
            } else if (parsed?.type === "message") {
              const message = record(parsed.message);
              const text = record(message?.content)?.text;
              const notice =
                typeof text === "string" &&
                text.startsWith(config.agent.ROAM_NOTICE_PREFIX)
                  ? text.slice(config.agent.ROAM_NOTICE_PREFIX.length)
                  : undefined;
              const messageId = message?.id;
              if (!uuid(messageId)) return;
              void (
                uuid(notice)
                  ? this.onNotice(entry, notice).catch(() => false)
                  : Promise.resolve(false)
              ).then((placed) => {
                if (!socket.destroyed)
                  socket.write(
                    config.agent.encodeIntercomFrame({
                      type: "message_receipt",
                      receipt: {
                        messageId,
                        timestamp: Date.now(),
                        status: placed ? "receiver_received" : "expired",
                      },
                    }),
                  );
              });
            } else if (parsed?.type === "error") {
              socket.destroy(new Error("Local broker refused registration"));
            }
          },
          (error) => socket.destroy(error),
        ),
      );
      socket.once("connect", () => {
        const now = Date.now();
        socket.write(
          config.agent.encodeIntercomFrame({
            type: "register",
            sessionId: entry.endpoint,
            session: {
              name,
              cwd: ".",
              model: "roam",
              pid: process.pid,
              startedAt: now,
              lastActivity: now,
              runtimeFallbackAlias: true,
              acknowledgesReceipts: true,
            },
          }),
        );
      });
    });
    const local = new config.agent.IntercomClient({
      socketPath: config.broker,
    });
    const epoch = (await local.listSessions()).find(
      ({ id }) => id === entry.endpoint,
    )?.endpointEpoch;
    if (
      !uuid(epoch) ||
      socket.destroyed ||
      this.exports.get(entry.session) !== entry ||
      this.closed
    )
      throw new Error("Export ended before registration");
    entry.epoch = epoch;
    const result = await this.presence(entry, "register");
    if (
      !result ||
      socket.destroyed ||
      this.exports.get(entry.session) !== entry ||
      this.closed
    )
      throw new Error("Agent refused export registration");
    entry.active = true;
    entry.timer = setInterval(() => void this.renew(entry), 15_000);
    entry.timer.unref();
  }

  private async presence(
    entry: Export,
    action: "register" | "renew" | "withdraw",
  ) {
    // Withdrawal may finish during facet teardown, after new work was closed.
    const { agent, local, options } = await this.config!;
    const result = await agent.sendSkill(
      local,
      "session.presence",
      {
        action,
        session_id: entry.endpoint,
        instance_id: entry.instance,
        broker: "secondary",
        roam: { session_id: entry.session, endpoint_epoch: entry.epoch },
      },
      options,
    );
    return record(result)?.active === true;
  }

  private async renew(entry: Export) {
    if (!this.live(entry) || entry.busy) return;
    entry.busy = true;
    try {
      if (
        !(await this.presence(entry, "renew")) &&
        this.exports.get(entry.session) === entry
      )
        await this.disable(entry.session);
    } catch {
      if (this.exports.get(entry.session) === entry)
        await this.disable(entry.session).catch(() => undefined);
    } finally {
      entry.busy = false;
    }
  }

  async disable(session: SessionId) {
    const entry = this.exports.get(session);
    if (!entry) return;
    this.exports.delete(session);
    entry.active = false;
    clearInterval(entry.timer);
    entry.socket?.destroy();
    await entry.ready?.catch(() => undefined);
    if (entry.epoch) await this.presence(entry, "withdraw");
  }

  async close() {
    this.closed = true;
    await Promise.allSettled(
      [...this.exports.keys()].map((session) => this.disable(session)),
    );
  }

  private async onNotice(entry: Export, notice: string) {
    if (
      !this.live(entry) ||
      entry.notices.has(notice) ||
      entry.notices.size >= 128
    )
      return false;
    entry.notices.add(notice);
    try {
      const { agent, local, options } = await this.ready();
      if (!this.live(entry)) return false;
      const answer = record(
        await agent.sendSkill(
          local,
          "intercom.claim",
          {
            want_ack: true,
            notice_id: notice,
            instance_id: entry.instance,
            endpoint_id: entry.endpoint,
          },
          options,
        ),
      );
      const sender = record(answer?.sender);
      if (
        !this.live(entry) ||
        answer?.session_id !== entry.session ||
        typeof answer.text !== "string" ||
        (sender?.kind !== "peer" && sender?.kind !== "control") ||
        typeof sender.id !== "string"
      )
        return false;
      const placement =
        uuid(answer.return_ticket) && sender.kind === "peer"
          ? randomUUID()
          : undefined;
      const placed = await this.deliver(
        entry.session,
        notice,
        answer.text,
        { kind: sender.kind, id: sender.id },
        () => this.live(entry),
        placement,
      );
      if (
        placed &&
        this.live(entry) &&
        placement &&
        uuid(answer.return_ticket)
      ) {
        // Bounded owner selections only; never give the browser a ticket.
        if (entry.replies.size >= 8)
          entry.replies.delete(entry.replies.keys().next().value!);
        entry.replies.set(randomUUID(), {
          peer: sender.id,
          ticket: answer.return_ticket,
          placement,
          received: new Date().toISOString(),
        });
      }
      if (placed && this.live(entry) && uuid(answer.ack_token)) {
        // ADR 0043: only the local agent sees the one-use proof. A failed
        // acknowledgement never changes placement or causes another send.
        await agent
          .sendSkill(
            local,
            "intercom.ack",
            {
              notice_id: notice,
              endpoint_id: entry.endpoint,
              instance_id: entry.instance,
              ack_token: answer.ack_token,
            },
            options,
          )
          .catch(() => undefined);
      }
      return placed;
    } finally {
      entry.notices.delete(notice);
    }
  }

  async publish(session: SessionId, report: unknown, current: () => void) {
    const active = this.guard(session, current);
    const entry = this.exports.get(session)!;
    const config = await this.ready();
    active();
    if (!config.observerFile) throw new Error("Observer not configured");
    const answer = record(
      await config.agent.sendSkill(
        config.local,
        "roam.report",
        {
          endpoint_id: entry.endpoint,
          instance_id: entry.instance,
          report: agent.parseRunReport(report),
        },
        config.options,
      ),
    );
    active();
    return answer?.published === true;
  }

  async observe(session: SessionId, current: () => void) {
    const active = this.guard(session, current);
    const setup = await this.peers(true).catch(() => undefined);
    if (!setup) return { hosts: await this.navigate(active), status: [] };
    const { agent, peers, options, configured } = setup;
    const results = await Promise.allSettled(
      peers.map(async (peer) => {
        active();
        await agent.handshake(peer, options);
        active();
        const start = performance.now();
        const values = record(
          await agent.sendSkill(peer, "roam.observe", {}, options),
        )?.observations;
        if (!Array.isArray(values) || values.length > 128)
          throw new Error("Invalid status");
        const seen = new Set<string>();
        const rows = values.flatMap((value) => {
          const v = record(value);
          if (
            !v ||
            !uuid(v.session) ||
            seen.has(v.session) ||
            typeof v.ageMs !== "number" ||
            !Number.isSafeInteger(v.ageMs) ||
            v.ageMs < 0
          )
            throw new Error("Ambiguous status");
          seen.add(v.session);
          if (typeof v.endpoint !== "string")
            throw new Error("No observation endpoint");
          const report = agent.parseRunReport(v.report);
          const expires = start + 15000 - v.ageMs;
          return [
            {
              session: v.session,
              endpoint: v.endpoint,
              expires,
              worker: report.worker,
              main: report.main,
              runs: report.runs,
            },
          ];
        });
        return { peer: peer.id, rows };
      }),
    );
    active();
    // One final roster supplies both links and generation checks. Never
    // attach an observation to a separately refreshed navigation snapshot.
    const hosts = await this.roster(active);
    active();
    const now = performance.now();
    const status = configured.map((peer) => {
      const nav = hosts.find((h) => h.peer === peer && h.available);
      const host = results.flatMap((r) =>
        r.status === "fulfilled" && r.value.peer === peer ? [r.value] : [],
      )[0];
      return {
        peer,
        available: !!host && !!nav,
        rows: (host?.rows ?? []).flatMap(({ expires, endpoint, ...r }) =>
          nav?.rows.some(
            (row) => row.session === r.session && row.id === endpoint,
          ) && expires > now + 1
            ? [{ ...r, remaining: Math.floor(expires - now) }]
            : [],
        ),
      };
    });
    return { hosts: this.navigationFrom(hosts), status };
  }

  private async peers(observer = false) {
    const config = await this.ready();
    const raw = record(
      await config.agent.sendSkill(
        config.local,
        "mesh.peers",
        {},
        config.options,
      ),
    )?.peers;
    if (!Array.isArray(raw)) throw new Error("Mesh inventory unavailable");
    // Never dial an advertised host. Refresh operator bindings for every read
    // or send, including after certificate rotation. Local calls above and
    // presence/claims always retain the original loopback-only options.
    const binding = observer ? config.observerFile : config.tlsFile;
    if (!binding) throw new Error("Observer not configured");
    const roamTls = await agent.loadRoamTlsConfig(binding);
    const rows = raw.map((value) => {
      const p = record(value);
      if (!p || typeof p.id !== "string")
        throw new Error("Invalid mesh inventory");
      return {
        id: p.id,
        serviceType:
          p.serviceType === "mesh" ? ("mesh" as const) : ("control" as const),
        expiresAt: typeof p.expiresAt === "number" ? p.expiresAt : 0,
      };
    });
    const configured = roamTls.peerIds.filter((id) => id !== config.local.id);
    if (configured.length > 32)
      throw new Error("Too many configured mesh peers");
    const peers = configured.flatMap((id) => {
      const peer = agent.resolveRoamTlsPeer(rows, id, roamTls);
      return peer ? [peer] : [];
    });
    return {
      agent,
      peers,
      configured,
      origins: config.origins,
      options: { ...config.options, roamTls },
    };
  }

  // Pin a request to one participation generation. Withdrawal followed by a
  // quick re-export must not resurrect the previous request.
  guard(session: SessionId, current: () => void) {
    const entry = this.exports.get(session);
    const check = () => {
      current();
      if (!entry || !this.live(entry))
        throw new Error("Mesh export is not active");
    };
    check();
    return check;
  }

  private async roster(current: () => void): Promise<Listing[]> {
    current();
    const { agent, peers, options, origins, configured } = await this.peers();
    const results = await Promise.allSettled(
      peers.map(async (peer) => {
        current();
        await agent.handshake(peer, options);
        current();
        const visible = record(
          await agent.sendSkill(peer, "intercom.list", {}, options),
        )?.sessions;
        if (!Array.isArray(visible)) throw new Error("Invalid roster");
        const origin = origins.get(peer.id);
        const seen = new Set<string>();
        return visible.map((value): Destination => {
          const p = record(value);
          if (!p || typeof p.id !== "string")
            throw new Error("Invalid endpoint");
          const name = typeof p.name === "string" ? p.name : "Untitled";
          if (p.roam_session_id === undefined) return { id: p.id, name };
          if (
            !uuid(p.roam_session_id) ||
            !p.id.startsWith(agent.ROAM_ENDPOINT_PREFIX) ||
            seen.has(p.roam_session_id)
          )
            throw new Error("Ambiguous Roam endpoint");
          seen.add(p.roam_session_id);
          const session = p.roam_session_id as SessionId;
          return {
            id: p.id,
            name,
            session,
            ...(origin
              ? { href: `${origin}/at/w/${encodeURIComponent(session)}` }
              : {}),
          };
        });
      }),
    );
    current();
    const hosts = new Map<string, Listing>();
    for (const id of new Set([...configured, ...origins.keys()]))
      hosts.set(id, { peer: id, available: false, rows: [] });
    results.forEach((result, index) => {
      const peer = peers[index]!.id;
      hosts.set(
        peer,
        result.status === "fulfilled"
          ? { peer, available: true, rows: result.value }
          : { peer, available: false, rows: [] },
      );
    });
    return [...hosts.values()];
  }

  async navigate(current: () => void): Promise<NavigationHost[]> {
    return this.navigationFrom(await this.roster(current));
  }
  private navigationFrom(hosts: Listing[]): NavigationHost[] {
    return hosts.map(({ peer, available, rows }) => ({
      peer,
      available,
      sessions: rows.flatMap(({ session, name, href }) =>
        session ? [{ session, title: name, ...(href ? { href } : {}) }] : [],
      ),
    }));
  }

  async list(session: SessionId, current: () => void) {
    if (!this.active(session)) return [];
    const active = this.guard(session, current);
    const listings = await this.roster(active);
    active();
    return listings.flatMap(({ peer, rows }) =>
      rows.map(({ id, name, href }) => ({
        peer,
        id,
        name,
        ...(href ? { href } : {}),
      })),
    );
  }

  private async resolveReply(
    entry: Export,
    route: ReturnRoute,
    active: () => void,
  ) {
    const { agent, peers, options } = await this.peers();
    const peer = peers.find((p) => p.id === route.peer);
    if (!peer) throw new Error("Reply host unavailable");
    active();
    await agent.handshake(peer, options);
    active();
    const response = record(
      await agent.sendSkill(
        peer,
        "intercom.list",
        { return_ticket: route.ticket, responding_endpoint: entry.endpoint },
        options,
      ),
    );
    active();
    const rows = response?.sessions;
    const source =
      Array.isArray(rows) && rows.length === 1 ? record(rows[0]) : undefined;
    if (
      response?.return_verified !== true ||
      !uuid(source?.roam_session_id) ||
      typeof source?.id !== "string" ||
      !source.id.startsWith(agent.ROAM_ENDPOINT_PREFIX) ||
      !uuid(source.id.slice(agent.ROAM_ENDPOINT_PREFIX.length)) ||
      (route.source && route.source !== source.id)
    )
      throw new Error("Reply source unavailable");
    route.source = source.id;
    return {
      id: source.id,
      name: typeof source.name === "string" ? source.name : "Roam",
      session: source.roam_session_id,
    };
  }

  async replies(session: SessionId, current: () => void) {
    const active = this.guard(session, current);
    const entry = this.exports.get(session)!;
    const rows = await Promise.allSettled(
      [...entry.replies].map(async ([id, route]) => {
        const source = await this.resolveReply(entry, route, active);
        if (entry.replies.get(id) !== route) throw new Error("Reply expired");
        return {
          id,
          peer: route.peer,
          name: `#${route.placement} · ${source.name} · ${source.session} · ${route.received}`,
        };
      }),
    );
    active();
    return rows.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  }

  async reply(
    session: SessionId,
    selection: string,
    text: string,
    current: () => void,
    reauthorize: () => Promise<void>,
  ) {
    const active = this.guard(session, current);
    const entry = this.exports.get(session)!;
    const route = entry.replies.get(selection);
    if (!route?.source || !text.trim() || Buffer.byteLength(text) > 4096)
      throw new Error("No current reply selection");
    const source = await this.resolveReply(entry, route, active);
    active();
    if (!entry.replies.delete(selection))
      throw new Error("Reply already submitted");
    return this.send(
      session,
      source.id,
      route.peer,
      text,
      active,
      {
        reply: route.ticket,
      },
      reauthorize,
    );
  }

  async send(
    session: SessionId,
    id: string,
    peerId: string,
    text: string,
    current: () => void,
    mode: "offer" | { reply: string } | undefined,
    reauthorize: () => Promise<void>,
  ) {
    if (!this.active(session) || !text.trim() || Buffer.byteLength(text) > 4096)
      throw new Error("Mesh chat is unavailable");
    const active = this.guard(session, current);
    const { agent, peers, options } = await this.peers();
    const peer = peers.find((item) => item.id === peerId);
    if (!peer) throw new Error("Exact mesh host is unavailable");
    active();
    await agent.handshake(peer, options);
    active();
    const entry = this.exports.get(session)!;
    let routing = {};
    if (mode === "offer") {
      const config = await this.ready();
      active();
      const offer = record(
        await agent.sendSkill(
          config.local,
          "intercom.return",
          {
            endpoint_id: entry.endpoint,
            instance_id: entry.instance,
            peer_id: peerId,
            destination: id,
          },
          config.options,
        ),
      );
      active();
      if (!uuid(offer?.return_ticket))
        throw new Error("Return address unavailable");
      routing = { return_ticket: offer.return_ticket };
    } else if (mode)
      routing = {
        in_reply_to: mode.reply,
        responding_endpoint: entry.endpoint,
      };
    await reauthorize();
    active();
    try {
      const result = record(
        await agent.sendSkill(
          peer,
          "intercom.send",
          { target_id: id, message: text, ...routing },
          options,
        ),
      );
      if (
        result?.delivery === "accepted" &&
        result.injected === false &&
        id.startsWith("pi-mesh-roam:")
      )
        return "accepted by Roam — no model response confirmed";
      if (result?.delivery === "delivered" || result?.delivery === "failed")
        return result.delivery;
    } catch (error) {
      // Known pre-submission denials are not the same as a lost reply.
      if (
        [-32100, -32101, -32102, -32602].includes(record(error)?.code as number)
      )
        return "refused";
    }
    return "unknown — do not retry automatically";
  }
}

// Only the two supported time observations are supplied. No synthetic cost,
// token count, session file, failure streak or action policy.
export function activityWarnings(
  id: string,
  startedAt: number,
  lastActivity: number,
  now: number,
) {
  if (startedAt <= 0 || startedAt > now) return [];
  const lastUpdate = Math.max(startedAt, lastActivity);
  return agent
    .evaluateRules(
      [
        {
          runId: id,
          runDir: "",
          state: "running",
          startedAt,
          lastUpdate,
          statusAgeMs: Math.max(0, now - lastUpdate),
          steps: [],
        },
      ],
      agent.DEFAULT_RULES,
      now,
    )
    .map((f) =>
      f.rule === "run-stale"
        ? `Check activity: latest entry ${Math.floor((now - lastUpdate) / 60000)} min ago. This does not prove a stall.`
        : f.summary,
    );
}
