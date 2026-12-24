# Pi-mesh: work across machines from any client

Product direction, not a description of shipped capabilities. See the [integration research](research/pi-pocket-integration.md) and [acceptance roadmap](../tasks/pi-pocket-roadmap.md).

Start a planning conversation on the workstation. Ask that agent to delegate implementation to another machine. Leave the desk. From a phone over WireGuard, answer a product question and steer the implementation. Return to the desktop and continue the same conversation. Nothing should depend on which screen is open.

## Ownership

- **Machine daemon:** available with no Pi running. Owns the lifecycle of the jobs it starts and enforces local execution policy. The destination runs its own configured Pi.
- **Session extension:** joins by default with a settings opt-out. Exposes mesh collaboration inside Pi. Registering a manually started terminal does not transfer process ownership or authorize control.
- **Peers:** use A2A to delegate across machines. Intercom addresses live sessions; sending a message is not proof of execution. Overseer can intervene only within explicit delegation.
- **Clients:** Pocket, the existing dashboard and Pi itself are independent. Neither a dashboard nor a central gateway is mandatory. Humans and agents need comparable operations, not interchangeable credentials.

## First release

Desktop and mobile are equally important. Start locally or on a selected authorized node. Aggregate sessions into one inbox, prioritizing unresolved decisions, with unread detail, interactive choices and free text. Separate conversation replies from permission grants. Closing a client or restarting Pocket must neither stop work nor discard a pending decision.

Pocket connects directly to each authorized daemon on the LAN or via the operator's WireGuard network. An agent on A can separately request work on B under its own authority. This is not transparent forwarding of the human's request.

Pursue upstream Pocket integration first. A combined distribution is a later option. Simultaneous terminal attachment, transparent routing, public exposure and recovery across daemon or host restarts are not first-release requirements.
