// SPDX-License-Identifier: GPL-3.0-or-later
import {
  arr,
  bool,
  int,
  method,
  obj,
  opt,
  Server,
  SessionId,
  str,
} from "@earendil-works/pi-roam/v1";

import { meshPlugin } from "./plugin.ts";
const endpoint = obj({ peer: str(), id: str(), name: str(), href: opt(str()) });

export const MeshPanel = meshPlugin.remote("panel", {
  version: 2,
  hostAddress: () => Server(),
  params: { session: SessionId },
  admission: obj({}),
  methods: {
    status: method(obj({}), bool()),
    participate: method(obj({ enabled: bool() }), bool()),
    list: method(obj({}), arr(endpoint)),
    replies: method(obj({}), arr(endpoint)),
    reply: method(
      obj({
        selection: str({ min: 1, max: 64 }),
        text: str({ min: 1, max: 4096 }),
      }),
      str(),
    ),
    send: method(
      obj({
        offer: opt(bool()),
        peer: str({ min: 1, max: 256 }),
        id: str({ min: 1, max: 256 }),
        text: str({ min: 1, max: 4096 }),
      }),
      str(),
    ),
  },
});

// Separate owner-only read contract. Navigation never exposes these reports.
export const MeshOverseer = meshPlugin.remote("overseer", {
  version: 11,
  hostAddress: () => Server(),
  params: { session: SessionId },
  admission: obj({}),
  methods: {
    share: method(obj({}), bool()),
    pulse: method(
      obj({
        main: str({ min: 1, max: 128 }),
        next: opt(str({ min: 36, max: 36 })),
      }),
      obj({ next: opt(str()) }),
    ),
    observe: method(
      obj({}),
      obj({
        hosts: arr(
          obj({
            peer: str(),
            available: bool(),
            sessions: arr(
              obj({ session: SessionId, title: str(), href: opt(str()) }),
            ),
          }),
        ),
        status: arr(
          obj({
            peer: str(),
            available: bool(),
            rows: arr(
              obj({
                session: str(),
                worker: str(),
                main: str(),
                remaining: int(),
                runs: arr(
                  obj({
                    id: str(),
                    activity: int(),
                    started: int(),
                    warnings: arr(str()),
                    state: str(),
                  }),
                ),
              }),
            ),
          }),
        ),
      }),
    ),
    snapshot: method(
      obj({
        attemptPage: opt(str({ max: 36 })),
        noticePage: opt(str({ max: 36 })),
      }),
      obj({
        worker: str(),
        main: str(),
        observed: str(),
        more: bool(),
        moreNotifications: bool(),
        nextAttempt: opt(str()),
        nextNotice: opt(str()),
        notifications: arr(
          obj({
            delegation: str(),
            attempt: str(),
            revision: int(),
            outcome: str(),
            decision: opt(str()),
            delivery: str(),
          }),
        ),
        attempts: arr(
          obj({
            delegation: str(),
            attempt: str(),
            peer: str(),
            assignment: str(),
            continuation: str(),
            dispatch: str(),
            review: opt(bool()),
            recordedAt: opt(int()),
            session: opt(str()),
            submission: opt(str()),
            job: opt(str()),
            outcome: opt(str()),
            decision: opt(str()),
            delivery: opt(str()),
            revision: opt(int()),
          }),
        ),
        runs: arr(
          obj({
            id: str(),
            name: str(),
            state: str(),
            activity: str(),
            warnings: arr(str()),
          }),
        ),
      }),
    ),
  },
});
