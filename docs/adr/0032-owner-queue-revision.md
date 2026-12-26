# Detect short turns through the owner queue

An external viewer can see two idle snapshots even though an entire Pi turn ran between them. Add a volatile per-job `revision` to the existing owner-only `session.queue` result (ADR 0028), counting `agent_settled` events rather than intermediate tool turns or retry attempts. A viewer can then invalidate its transcript without polling full history, opening another stream or exposing private completion messages. This is not a delivery receipt, an unread count or a persistent session version.
