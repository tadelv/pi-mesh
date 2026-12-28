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
type Export = {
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

  constructor(deliver: Delivery) {
    this.deliver = deliver;
  }

  private async load() {
    const config = record(
      JSON.parse(await readFile(path(process.env.PI_MESH_ROAM_CONFIG), "utf8")),
    );
    if (!config || !port(config.agentPort))
      throw new Error("Configure the isolated local mesh agent first");
    const broker = path(config.secondarySocket);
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
    return { agent, broker, origins, local, options };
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
      return await this.deliver(
        entry.session,
        notice,
        answer.text,
        { kind: sender.kind, id: sender.id },
        () => this.live(entry),
      );
    } finally {
      entry.notices.delete(notice);
    }
  }

  private async peers() {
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
    const peers = raw.flatMap((value) => {
      const p = record(value);
      // The current mesh client speaks HTTP. Do not send it over LAN; isolated
      // tests use loopback agent endpoints (or operator-provided tunnels).
      if (
        !p ||
        !uuid(p.id) ||
        typeof p.host !== "string" ||
        !config.agent.isLoopbackRemoteAddress(p.host) ||
        !port(p.port) ||
        p.id === config.local.id ||
        !Array.isArray(p.skills) ||
        !p.skills.includes("intercom.list")
      )
        return [];
      return [this.peer(p.id, p.host, p.port)];
    });
    return {
      ...config,
      peers: peers
        .filter((peer) => peers.filter((p) => p.id === peer.id).length === 1)
        .slice(0, 32),
    };
  }

  async list(session: SessionId, current: () => void) {
    if (!this.active(session)) return [];
    current();
    const { agent, peers, options, origins } = await this.peers();
    const rows = await Promise.allSettled(
      peers.map(async (peer) => {
        current();
        if (!this.active(session)) return [];
        await agent.handshake(peer, options);
        current();
        if (!this.active(session)) return [];
        const visible = record(
          await agent.sendSkill(peer, "intercom.list", {}, options),
        )?.sessions;
        if (!Array.isArray(visible)) return [];
        return visible.flatMap((value) => {
          const p = record(value);
          if (!p || typeof p.id !== "string") return [];
          const origin = origins.get(peer.id);
          const href =
            origin && uuid(p.roam_session_id)
              ? `${origin}/at/w/${encodeURIComponent(p.roam_session_id)}`
              : undefined;
          return [
            {
              peer: peer.id,
              id: p.id,
              name: typeof p.name === "string" ? p.name : p.id,
              ...(href ? { href } : {}),
            },
          ];
        });
      }),
    );
    current();
    return this.active(session)
      ? rows.flatMap((row) => (row.status === "fulfilled" ? row.value : []))
      : [];
  }

  async send(
    session: SessionId,
    id: string,
    peerId: string,
    text: string,
    current: () => void,
  ) {
    if (!this.active(session) || !text.trim() || Buffer.byteLength(text) > 4096)
      throw new Error("Mesh chat is unavailable");
    current();
    const { agent, peers, options } = await this.peers();
    const peer = peers.find((item) => item.id === peerId);
    if (!peer) throw new Error("Exact mesh host is unavailable");
    current();
    if (!this.active(session)) throw new Error("Mesh export is not active");
    await agent.handshake(peer, options);
    current();
    if (!this.active(session)) throw new Error("Mesh export is not active");
    try {
      const result = record(
        await agent.sendSkill(
          peer,
          "intercom.send",
          { target_id: id, message: text },
          options,
        ),
      );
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
