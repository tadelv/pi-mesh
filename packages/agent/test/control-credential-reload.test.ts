// SPDX-License-Identifier: GPL-3.0-or-later

import { randomBytes, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { ErrorCode } from "@pi-mesh/shared";
import {
  createAgentServer,
  loadControlCredentials,
  saveControlCredential,
  sendSkill,
  type PeerRecord,
} from "../src/index.js";

const agentIdentity = {
  peerId: "22222222-2222-4222-8222-222222222222",
  name: "agent",
};
/**
 * A UUID whose hex letters give its upper- and lowercase spellings different
 * bytes. A digits-only UUID is the same string in either case, so it cannot
 * exercise a case-sensitive credential lookup at all.
 */
const mixedCaseControlId = "ABCDEF01-2345-4678-9ABC-DEF012345678";
/** One spelling of a lettered id, so a single clause is under test at a time. */
const lowerCaseControlId = mixedCaseControlId.toLowerCase();
const swarmKey = Buffer.from("pi-mesh-vector-key-0123456789abc");
const unauthorized = { code: ErrorCode.Unauthorized };

/**
 * Give the credentials file a distinctly newer mtime after a write. Without it
 * the test would depend on filesystem timestamp granularity: two writes in the
 * same millisecond are indistinguishable to an mtime-based reload.
 */
let ticks = 0;
async function bumpMtime(path: string): Promise<void> {
  const later = new Date(Date.now() + 5_000 * ++ticks);
  await utimes(path, later, later);
}

/** A running agent whose control-credentials file the test writes underneath it. */
async function running(label: string, controlPeerId: string = randomUUID()) {
  const directory = await mkdtemp(join(tmpdir(), `pi-mesh-${label}-`));
  // Its own directory, so a test can make the credentials file unreadable
  // without also breaking the sessions root the server reads.
  const pairingDirectory = join(directory, "pairing");
  await mkdir(pairingDirectory, { mode: 0o700 });
  const credentialsPath = join(pairingDirectory, "control-credentials.json");
  const server = createAgentServer({
    port: 0,
    swarmKey,
    identity: agentIdentity,
    sessionsRoot: join(directory, "sessions"),
    controlCredentialsPath: credentialsPath,
  });
  const address = await server.start();
  const peer: PeerRecord = {
    id: agentIdentity.peerId,
    name: agentIdentity.name,
    serviceType: "mesh",
    host: "127.0.0.1",
    port: address.port,
    txt: { id: agentIdentity.peerId },
    lastSeen: Date.now(),
  };
  const controlIdentity = { peerId: controlPeerId, name: "control" };
  const request = (secret: Uint8Array, peerId = controlIdentity.peerId) =>
    sendSkill(
      peer,
      "session.list",
      {},
      { swarmKey: secret, identity: { peerId, name: "control" } },
    );
  return {
    peer,
    controlIdentity,
    credentialsPath,
    request,
    /** What `pi-mesh-agent pair <token>` does, in its own process. */
    async pair(secret: Uint8Array, controlId = controlIdentity.peerId) {
      await saveControlCredential(
        {
          controlId,
          credential: Buffer.from(secret).toString("base64"),
          pairedAt: new Date().toISOString(),
        },
        { path: credentialsPath },
      );
      await bumpMtime(credentialsPath);
    },
    /** Remove every entry. saveControlCredential only adds or replaces by id. */
    async clear() {
      await writeFile(
        credentialsPath,
        `${JSON.stringify({ credentials: [] })}\n`,
        { mode: 0o600 },
      );
      await bumpMtime(credentialsPath);
    },
    async stop() {
      await server.stop();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

describe("pairing a running agent", () => {
  it("activates the new credential without a restart", async () => {
    // The README order, which the existing tests do not follow: the agent is
    // started FIRST, then `pair` runs in a separate process and only writes the
    // file. Before the reload path existed the running server kept verifying
    // against the list it read at startup and answered 401 forever (issue #2).
    const agent = await running("reload");
    const secret = randomBytes(32);
    try {
      // Positive control: before the file exists this exact request is refused
      // BY AUTHENTICATION, not by a transport fault, so the test cannot pass
      // because the agent was unreachable.
      await expect(agent.request(secret)).rejects.toMatchObject(unauthorized);

      await agent.pair(secret);
      await expect(agent.request(secret)).resolves.toEqual({ sessions: [] });
    } finally {
      await agent.stop();
    }
  });

  it("stops accepting a credential removed from the file", async () => {
    // A cached entry still verifies, so the retry-after-failure path can never
    // notice a revocation - it only runs when verification fails. This is the
    // clause that makes deleting the entry take effect without a restart.
    const agent = await running("revoke");
    const secret = randomBytes(32);
    try {
      await agent.pair(secret);
      await expect(agent.request(secret)).resolves.toEqual({ sessions: [] });

      await agent.clear();
      await expect(agent.request(secret)).rejects.toMatchObject(unauthorized);
    } finally {
      await agent.stop();
    }
  });

  it("uses a rotated credential and retires the old one", async () => {
    const agent = await running("rotate");
    const original = randomBytes(32);
    const rotated = randomBytes(32);
    try {
      await agent.pair(original);
      await expect(agent.request(original)).resolves.toEqual({ sessions: [] });

      await agent.pair(rotated);
      await expect(agent.request(rotated)).resolves.toEqual({ sessions: [] });
      await expect(agent.request(original)).rejects.toMatchObject(unauthorized);
    } finally {
      await agent.stop();
    }
  });

  it("does not fall back to swarm authentication for a paired control id", async () => {
    // Signing with a random key would fail under either signer, which proves
    // nothing. Signing with the REAL swarm key while claiming the paired
    // control id is the discriminator: a fallback from the known control id to
    // swarm auth would make this succeed.
    const agent = await running("fallback");
    const secret = randomBytes(32);
    try {
      await agent.pair(secret);
      // Positive control: the paired key works, so the refusal below is about
      // which key was used and not about a malformed request.
      await expect(agent.request(secret)).resolves.toEqual({ sessions: [] });

      await expect(
        sendSkill(
          agent.peer,
          "session.list",
          {},
          {
            swarmKey,
            identity: agent.controlIdentity,
          },
        ),
      ).rejects.toMatchObject(unauthorized);
    } finally {
      await agent.stop();
    }
  });

  it("binds a paired control id in every casing and refuses a swarm claim of it", async () => {
    // Paired in uppercase, claimed in lowercase: a case-sensitive lookup missed
    // the entry, fell back to the swarm key, and authenticated a swarm-signed
    // claim of the same principal as a peer.
    const agent = await running("case", mixedCaseControlId);
    const secret = randomBytes(32);
    const lower = mixedCaseControlId.toLowerCase();
    try {
      // Positive control: before the pairing the swarm key may claim this id.
      await expect(agent.request(swarmKey, lower)).resolves.toEqual({
        sessions: [],
      });

      await agent.pair(secret, mixedCaseControlId);

      await expect(agent.request(secret, mixedCaseControlId)).resolves.toEqual({
        sessions: [],
      });
      await expect(agent.request(secret, lower)).resolves.toEqual({
        sessions: [],
      });
      await expect(agent.request(swarmKey, lower)).rejects.toMatchObject(
        unauthorized,
      );
      // Positive control: an unrelated swarm peer still authenticates.
      await expect(
        agent.request(swarmKey, agentIdentity.peerId),
      ).resolves.toEqual({ sessions: [] });
    } finally {
      await agent.stop();
    }
  });

  it("replaces the credential when the same control id is re-paired in another casing", async () => {
    const agent = await running("rotate-case", mixedCaseControlId);
    const original = randomBytes(32);
    const rotated = randomBytes(32);
    const lower = mixedCaseControlId.toLowerCase();
    try {
      await agent.pair(original, mixedCaseControlId);
      await expect(agent.request(original, lower)).resolves.toEqual({
        sessions: [],
      });

      // Re-pair the same principal with the other spelling of its own id.
      await agent.pair(rotated, lower);
      await expect(agent.request(rotated, lower)).resolves.toEqual({
        sessions: [],
      });
      await expect(agent.request(original, lower)).rejects.toMatchObject(
        unauthorized,
      );
      const records = await loadControlCredentials({
        path: agent.credentialsPath,
      });
      expect(records.map((item) => item.controlId)).toEqual([lower]);
    } finally {
      await agent.stop();
    }
  });

  it("refuses a control id a legacy save left twice in different spellings", async () => {
    // The old upsert compared ids case-sensitively and appended the rotated
    // entry, so such a file holds one principal twice with the retired secret
    // first. Taking the first match would re-enable that secret.
    const agent = await running("duplicate", mixedCaseControlId);
    const retired = randomBytes(32);
    const rotated = randomBytes(32);
    const lower = mixedCaseControlId.toLowerCase();
    const pairedAt = new Date().toISOString();
    try {
      await writeFile(
        agent.credentialsPath,
        `${JSON.stringify({
          credentials: [
            {
              controlId: mixedCaseControlId,
              credential: Buffer.from(retired).toString("base64"),
              pairedAt,
            },
            {
              controlId: lower,
              credential: Buffer.from(rotated).toString("base64"),
              pairedAt,
            },
          ],
        })}\n`,
        { mode: 0o600 },
      );
      await bumpMtime(agent.credentialsPath);

      await expect(agent.request(retired, lower)).rejects.toMatchObject(
        unauthorized,
      );
      await expect(agent.request(rotated, lower)).rejects.toMatchObject(
        unauthorized,
      );
      await expect(agent.request(swarmKey, lower)).rejects.toMatchObject(
        unauthorized,
      );
      // Positive control: unrelated swarm peers are unaffected.
      await expect(
        agent.request(swarmKey, agentIdentity.peerId),
      ).resolves.toEqual({ sessions: [] });

      // One entry for the principal again ends the refusal.
      await agent.pair(rotated, lower);
      await expect(agent.request(rotated, lower)).resolves.toEqual({
        sessions: [],
      });
      await expect(agent.request(retired, lower)).rejects.toMatchObject(
        unauthorized,
      );
    } finally {
      await agent.stop();
    }
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "fails closed for a paired id when the credentials file cannot be stat-ed, without spurning unrelated peers",
    async () => {
      const agent = await running("stat-error", lowerCaseControlId);
      const secret = randomBytes(32);
      const directory = dirname(agent.credentialsPath);
      try {
        await agent.pair(secret, lowerCaseControlId);
        // Positive control: the credential works before the directory denies
        // traversal, so the refusals below are about the failed generation check.
        await expect(
          agent.request(secret, lowerCaseControlId),
        ).resolves.toEqual({
          sessions: [],
        });

        await chmod(directory, 0o000);
        try {
          await expect(
            agent.request(secret, lowerCaseControlId),
          ).rejects.toMatchObject(unauthorized);
          await expect(
            agent.request(swarmKey, agentIdentity.peerId),
          ).resolves.toEqual({ sessions: [] });
        } finally {
          await chmod(directory, 0o700);
        }

        // Recovery once the generation is readable again.
        await expect(
          agent.request(secret, lowerCaseControlId),
        ).resolves.toEqual({
          sessions: [],
        });
      } finally {
        await agent.stop();
      }
    },
  );

  it("fails closed while the credentials file is malformed, spares unrelated peers, and recovers without a stale key", async () => {
    // One casing throughout: this test is about a broken reload, not about
    // credential lookup case. The paired id is lowercase so that a failure
    // here names the malformed-file clause and nothing else.
    const agent = await running("malformed", lowerCaseControlId);
    const secret = randomBytes(32);
    const rotated = randomBytes(32);
    try {
      await agent.pair(secret, lowerCaseControlId);
      // Positive control: the paired credential is live before the file
      // breaks, so the refusals below cannot pass because nothing was paired.
      await expect(agent.request(secret, lowerCaseControlId)).resolves.toEqual({
        sessions: [],
      });

      // A malformed replacement. The file changed but cannot be read: dropping
      // the known bindings lets the swarm key authenticate the paired id, and
      // keeping the old credential verifies a key the file may have retired.
      await writeFile(agent.credentialsPath, "{", { mode: 0o600 });
      await bumpMtime(agent.credentialsPath);

      await expect(
        agent.request(secret, lowerCaseControlId),
      ).rejects.toMatchObject(unauthorized);
      await expect(
        agent.request(swarmKey, lowerCaseControlId),
      ).rejects.toMatchObject(unauthorized);
      // Positive control: a malformed control-credentials file is the control
      // plane's problem and must not take swarm authentication down for others.
      await expect(
        agent.request(swarmKey, agentIdentity.peerId),
      ).resolves.toEqual({ sessions: [] });

      // Recovery with a rotated credential: the new key works and the one from
      // before the break is retired.
      await writeFile(
        agent.credentialsPath,
        `${JSON.stringify({
          credentials: [
            {
              controlId: lowerCaseControlId,
              credential: Buffer.from(rotated).toString("base64"),
              pairedAt: new Date().toISOString(),
            },
          ],
        })}\n`,
        { mode: 0o600 },
      );
      await bumpMtime(agent.credentialsPath);
      await expect(agent.request(rotated, lowerCaseControlId)).resolves.toEqual(
        {
          sessions: [],
        },
      );
      await expect(
        agent.request(secret, lowerCaseControlId),
      ).rejects.toMatchObject(unauthorized);
      await expect(
        agent.request(swarmKey, lowerCaseControlId),
      ).rejects.toMatchObject(unauthorized);
    } finally {
      await agent.stop();
    }
  });

  it("checks the credentials file before accepting a swarm claim of a newly paired id", async () => {
    const agent = await running("first-claim", lowerCaseControlId);
    const secret = randomBytes(32);
    try {
      // Positive control: before the pairing there is no credential for this
      // id, so the swarm key may claim it. Without this the refusal below could
      // be a transport fault rather than the pairing taking effect.
      await expect(
        agent.request(swarmKey, lowerCaseControlId),
      ).resolves.toEqual({ sessions: [] });

      await agent.pair(secret, lowerCaseControlId);

      // The FIRST request after the pairing is the swarm claim: no control
      // request warmed a cached binding first. Refreshing only when the claimed
      // id was already cached let this claim authenticate as a peer.
      await expect(
        agent.request(swarmKey, lowerCaseControlId),
      ).rejects.toMatchObject(unauthorized);
      // Positive control: the pairing did take effect.
      await expect(agent.request(secret, lowerCaseControlId)).resolves.toEqual({
        sessions: [],
      });
    } finally {
      await agent.stop();
    }
  });
});
