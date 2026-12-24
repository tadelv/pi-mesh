// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Local outbound mesh opt-out for the current Pi session.
 *
 * This is a human-facing collaboration setting, not a sandbox (ADR 0024):
 * opting out stops this extension's `mesh` tool from constructing any
 * request. It says nothing about inbound privacy or local Intercom, and it
 * does not change daemon emergency controls.
 *
 * State is process-local and keyed to the current Pi session: changing the
 * session resets the default (enabled), so an old session's opt-out never
 * carries over silently.
 */

export const DEFAULT_OUTBOUND_ENABLED = true;

export interface OutboundStatus {
  enabled: boolean;
  session: string | undefined;
}

export class SessionOutbound {
  private session: string | undefined;
  private tracked = false;
  private enabled = DEFAULT_OUTBOUND_ENABLED;

  private sync(session: string | undefined): void {
    if (!this.tracked || this.session !== session) {
      this.tracked = true;
      this.session = session;
      this.enabled = DEFAULT_OUTBOUND_ENABLED;
    }
  }

  /** True when the mesh tool may run for this session. */
  isEnabled(session: string | undefined): boolean {
    this.sync(session);
    return this.enabled;
  }

  status(session: string | undefined): OutboundStatus {
    this.sync(session);
    return { enabled: this.enabled, session: this.session };
  }

  setEnabled(session: string | undefined, enabled: boolean): OutboundStatus {
    this.sync(session);
    this.enabled = enabled;
    return this.status(session);
  }

  /** Start `session` from the default participation state. */
  syncSession(session: string | undefined): OutboundStatus {
    this.tracked = true;
    this.session = session;
    this.enabled = DEFAULT_OUTBOUND_ENABLED;
    return { enabled: this.enabled, session: this.session };
  }
}

export interface MeshCommandOutcome {
  text: string;
  level: "info" | "warning";
}

function sessionLabel(session: string | undefined): string {
  if (session === undefined || session === "") return "current session";
  return `session ${session.split("/").pop() ?? session}`;
}

/**
 * Apply a `/mesh` command to the current session's outbound state.
 * `on` re-enables it, `off` disables it, empty/`status` reports it.
 * An unknown argument changes nothing.
 */
export function handleMeshCommand(
  args: string,
  session: string | undefined,
  state: SessionOutbound,
): MeshCommandOutcome {
  const verb = args.trim().toLowerCase();
  const label = sessionLabel(session);
  if (verb === "" || verb === "status") {
    const status = state.status(session);
    return {
      level: "info",
      text: status.enabled
        ? `mesh: outbound mesh tools are enabled for ${label} (default).`
        : `mesh: outbound mesh tools are disabled for ${label}; local Intercom and daemon emergency controls are unaffected.`,
    };
  }
  if (verb === "off" || verb === "disable") {
    state.setEnabled(session, false);
    return {
      level: "info",
      text: `mesh: outbound mesh tools disabled for ${label}; nothing will be sent over the mesh from this session. Local Intercom and daemon emergency controls are unaffected. Use /mesh on to re-enable.`,
    };
  }
  if (verb === "on" || verb === "enable") {
    state.setEnabled(session, true);
    return {
      level: "info",
      text: `mesh: outbound mesh tools enabled for ${label}; this session may use the mesh again.`,
    };
  }
  return {
    level: "warning",
    text: `mesh: unknown option '${args.trim()}'; use /mesh on | off | status.`,
  };
}
