# Pi-mesh: work across machines from any client

[Accepted direction](adr/0035-roam-session-host.md) · [Evaluation roadmap](../tasks/roam-roadmap.md) · [Current architecture](ARCHITECTURE.md)

Start a planning conversation on the workstation. Ask that agent to delegate implementation to another machine. Leave the desk. From a phone over WireGuard, answer a product question and steer the implementation. Return to the desktop and continue the same conversation. Nothing should depend on which screen is open.

## Ownership

- **Roam** hosts managed sessions on the selected machine. **Pi Durable** maintains their conversation and execution state. The destination keeps working if the planning machine disconnects.
- **pi-mesh** connects independent hosts. It discovers peers, authenticates requests and enforces local policy for chat and delegation. No central gateway is required.
- **Terminal Pi** can participate without Roam. A session can chat, delegate or opt out without handing over its process. Sending a message is not a request to start a new worker.
- **People** use the owning host's UI. Start with [federated navigation](../GLOSSARY.md): find a session across the fleet and open it where it lives. Desktop and mobile matter equally. Human authority does not travel with an agent's handoff.

Pocket and the dashboard remain available during evaluation. The [Pocket trial](../tasks/pi-pocket-roadmap.md) supplies comparison workflows, not a requirement to reproduce its external-session bridge.
