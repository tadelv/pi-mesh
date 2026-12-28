# ADR 0063 — Page recorded attempts and notifications independently

The two ADR 0046 owner-only projections can have different lengths and
order. Keep 50 rows per projection per read. Add independent next and first
controls outside the recorded evidence. Paging is not authorization. Never
accept an origin, arbitrary storage cursor, offset or page size from a client.
Each next token is a random reference into a server-facet-local FIFO of at
most 512 cursor mappings. Bind each to caller, session, current agent thing,
main, bridge generation and projection. Recheck access and current scope on
each read. No session or conversation substitution after a change. A missing,
evicted or mismatched token fails closed; offer a reset to first pages.

Polling re-reads both selected pages, not an accumulated or transactionally
frozen archive. Concurrent changes may change the next page. Refreshing or
hiding the pane must not display late data from a previous page. Do not send
page tokens through sharing, navigation, chat or the observer. No durable
schema, new control route or worker demand. Private MeshOverseer v7 only.
