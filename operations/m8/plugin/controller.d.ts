// SPDX-License-Identifier: GPL-3.0-or-later
interface Agent {
  nonce: string;
  start(): Promise<void>;
  close(): Promise<boolean>;
  call(
    skill: "process.stop",
    args: { job_id: string },
  ): Promise<{ job_id: string; state: string; pid: number }>;
}
export function provision(signal: AbortSignal, supervisor: string): Agent;
export function codecFlow(options: {
  origin: { project: string; session: string; conversation: string };
  agent: Agent;
  signal: AbortSignal;
  continuation: "notification-only";
  use: unknown;
  askChoice: unknown;
  authorize: () => Promise<unknown>;
  observe: unknown;
  gate: unknown;
}): Promise<{
  run(): Promise<string>;
  job(): { job_id: string; pid: number } | undefined;
}>;
