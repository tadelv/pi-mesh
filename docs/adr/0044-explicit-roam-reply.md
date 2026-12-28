# ADR 0044 — Reply to one placement, not the last speaker

Accepted for isolated development after the M6 canary. Neither broker metadata
nor a peer label authenticates the originating conversation. Reply is optional
and owner initiated, not an automatic model response or delegation outcome.

1. A participating owner sending to an exact Roam endpoint can request a return
   address. A new local-only `intercom.return` call proves the current export
   instance exactly as for claim, and supplies the expected peer and destination
   endpoint. The source agent mints a random single-use ticket bound to this
   export generation, peer and endpoint. Expire after ten minutes; limit 128
   outstanding, volatile only. No fallback from an ambiguous send.
2. Only exact remote mTLS Roam chat may include `return_ticket`. The destination
   retains it in the admission, off the broker. After successful placement the
   destination plugin can show an owner-only Reply option. Resolve the ticket
   via a targeted `intercom.list` over reverse mTLS to the **authenticated**
   peer. Return only the matching source row while the ticket, peer, destination
   and source export are current. Require a positive correlation field; older
   brokers/agents and unfiltered list responses prove nothing. No new remote
   method, alias, forwarder, credential, transcript or navigation field.
3. Reply takes a local opaque selection and freshly authored text. Recheck
   owner, session and destination generation, resolve the same ticket again,
   then exact-send to the verified source with `in_reply_to` and responding
   endpoint. The source rechecks the ordinary send grant, exact live binding,
   ticket and peer, consuming once before admission. A reply cannot carry a
   new return ticket. Remove the local selection before send; an uncertain
   result may mean delivery. Never automatically repeat it.
4. A peer can still send ordinary authorized chat, and its installation is
   trusted for its own local attribution. Do not equate that trust with
   verified individual identity. An opt-out, stale ticket, different peer,
   changed endpoint or missing grant cannot redirect a reply or start work.
   No ticket may appear in browser data, message text, logs or presence.

Prove two simultaneous origins (including matching names), reversed reply
order, real receipt and exact input attribution. Prove refusal before wake on
wrong peer, expiry, replay, withdrawal and re-export; no automatic return.
