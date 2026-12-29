// SPDX-License-Identifier: GPL-3.0-or-later
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  type Static,
  participant,
  bool,
  num,
  nullable,
  opt,
  method,
  obj,
  oneOf,
  plugin,
  Server,
  Session,
  SessionId,
  str,
} from "@earendil-works/pi-roam/v1";
export const fixture = plugin("mesh.fence-fixture");
// Only the isolated test controller holds this local. No wire or page surface.
export const reference = {
  session: SessionId,
  conversation: ConversationKey,
  attempt: str({ min: 1, max: 64 }),
  peer: str({ min: 1, max: 64 }),
};
const bound = { ...reference, delegation: str(), submission: str() };
const stopRequest = obj({ ...bound, generation: str() });
type StopGrant = (request: Static<typeof stopRequest>) => boolean;
export const Seal = fixture.registry<StopGrant, StopGrant | undefined>("seal", {
  version: 1,
});
const publicationRef = obj({ ...bound, kind: str() });
type ReviewCheck = {
  publication?: (ref: Static<typeof publicationRef>) => boolean;
  check: (request: Static<typeof stopRequest>) => boolean;
  invalidate: () => void;
};
export const Review = fixture.registry<ReviewCheck, ReviewCheck | undefined>(
  "review",
  { version: 2 },
);
const predecessor = { ...bound, decision: str(), requestId: str() };
const progress = obj(predecessor);
const nextKind = oneOf("input-required", "completed");
type ProgressGuard = (
  ref: Static<typeof progress> & { kind?: string; nextSubmission?: string },
  phase: "claim" | "publish",
) => boolean;
export const Progress = fixture.registry<
  ProgressGuard,
  ProgressGuard | undefined
>("progress", { version: 1 });
type CostSink = (total: number) => Promise<void>;
export const Cost = fixture.registry<CostSink, CostSink | undefined>("cost", {
  version: 1,
});
const kind = oneOf("input-required", "failed", "completed");
export const Fence = fixture.local("control", {
  version: 4,
  params: {},
  members: {
    reserve: method(obj(reference), bool()),
    terminal: method(obj(reference), bool()),
    bind: method(obj(bound), bool()),
    stopAccepted: method(stopRequest, oneOf("fenced", "exit-confirmed")),
    markReview: method(stopRequest, bool()),
    needsReview: method(obj(bound), bool()),
    advance: method(
      obj({ ...predecessor, nextSubmission: str(), kind: nextKind }),
      bool(),
    ),
    publish: method(obj({ ...bound, kind }), bool()),
    reportHint: oneOf("empty", "ready", "closed"),
    reportState: method(obj(bound), oneOf("absent", "ready", "unavailable")),
    readReport: method(
      obj(bound),
      nullable(obj({ kind, requestId: opt(str()), revision: oneOf("1", "2") })),
    ),
    phase: method(obj({}), oneOf("empty", "reserved", "stopped")),
  },
});

// Only the server can call this on the fresh, single-use worker.
const turn = {
  attempt: str(),
  submission: str(),
  conversation: ConversationKey,
};
export const Placement = fixture.remote("placement", {
  version: 10,
  state: { held: nullable(obj(turn)) },
  ticks: { read: { gives: ["held"] } },
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: {
    progress: method(progress, obj({ kind: nextKind, nextSubmission: str() })),
    finishBusy: method(obj(turn), bool()),
    completeNotice: method(
      obj({ ...turn, requestId: str() }),
      obj({
        submissionId: str(),
        requestId: str(),
        firstEntry: str(),
        firstAnswer: str(),
        entry: str(),
        answer: str(),
        text: str(),
        plugin: str(),
      }),
    ),
    pending: method(obj(turn), nullable(str())),
    answer: method(obj({ ...turn, handle: str(), value: bool() }), bool()),
    active: method(
      obj({ attempt: str(), submission: str(), conversation: ConversationKey }),
      bool(),
    ),
    steer: method(
      obj({ attempt: str(), submission: str(), conversation: ConversationKey }),
      str(),
    ),
    verifyAbort: method(
      obj({ attempt: str(), submission: str(), conversation: ConversationKey }),
      str(),
    ),
    challengeSpentCost: method(obj({}), bool()),
    sampleActivity: method(
      obj({}),
      obj({
        activity: str(),
        delivered: bool(),
        attempts: num(),
        finished: bool(),
      }),
    ),
    probeDemand: method(
      obj({ subscribe: bool() }),
      obj({ observed: bool(), activity: str() }),
    ),
    holding: method(obj({}), bool()),
    audit: method(
      obj({ conversation: ConversationKey }),
      obj({
        outcome: str(),
        reportFree: opt(bool()),
        modelSettled: opt(bool()),
        competingReports: opt(str()),
        permission: opt(str()),
        permissionCall: opt(str()),
        confirmed: opt(str()),
        marker: opt(str()),
        queued: str(),
        inputs: str(),
        answers: str(),
        submissionId: str(),
        text: str(),
        plugin: str(),
      }),
    ),
    place: method(
      obj({ conversation: ConversationKey, attempt: reference.attempt }),
      obj({
        session: SessionId,
        conversation: ConversationKey,
        requestId: str(),
        submissionId: str(),
        status: str(),
      }),
    ),
  },
});

const Assignment = oneOf(
  "denied",
  "continuation",
  "completed",
  "failed",
  "task",
  "busy-origin",
  "decision-origin",
  "progress-task",
  "cost-task",
  "permission-task",
);
export const Claim = fixture.remote("claim", {
  version: 6,
  params: { session: SessionId },
  hostAddress: () => Server(),
  admission: obj({}),
  methods: {
    cost: method(obj({ total: num({ min: 0 }) }), bool()),
    progress: method(progress, bool()),
    notice: method(
      obj({
        attempt: reference.attempt,
        conversation: ConversationKey,
        requestId: str(),
      }),
      bool(),
    ),
    consume: method(
      obj({ attempt: reference.attempt, conversation: ConversationKey }),
      Assignment,
    ),
  },
});

// The isolated operator fixture supplies this server-local authority.
export const Authority = fixture.local("authority", {
  version: 5,
  params: {},
  members: { check: method(obj(reference), Assignment) },
});

export const PublishApproval = fixture.request("publish", {
  version: 1,
  input: obj({ attempt: reference.attempt }),
  answer: obj({ allow: bool() }),
  answeredBy: { atLeast: participant },
  raisedBy: "agents",
  workerRaise: true,
  notice: false,
  lasts: 45000,
  title: "Isolated completion",
  describe: ({ attempt }) =>
    `Allow the isolated worker to declare completion for attempt ${attempt}?`,
  waiting: "Waiting for publication approval",
});
