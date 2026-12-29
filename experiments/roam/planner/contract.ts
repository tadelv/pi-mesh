// SPDX-License-Identifier: GPL-3.0-or-later
import {
  obj,
  method,
  str,
  Session,
  SessionId,
  plugin,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
export const planner = plugin("mesh.plan");
export const plan = "Check the pinned codec suite on the other Mac.";
export const ready = "Ready for the offline check.";
export const summary =
  "Verified codec checks at 5425334: 27 passed, 0 skipped.";
export const answer = "The planned check passed. No additional work started.";
export const Delivery = planner.remote("delivery", {
  version: 1,
  params: { session: SessionId },
  hostAddress: ({ session }) => Session({ session }),
  admission: obj({}),
  methods: {
    place: method(
      obj({
        conversation: ConversationKey,
        requestId: str(),
        owner: str(),
        input: str(),
        reply: str(),
      }),
      obj({
        requestId: str(),
        session: SessionId,
        conversation: ConversationKey,
        submissionId: str(),
      }),
    ),
  },
});
