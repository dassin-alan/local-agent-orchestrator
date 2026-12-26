import type { TaskStatus } from "./types.js";

const transitions: Readonly<Record<TaskStatus, readonly TaskStatus[]>> = {
  queued: ["waiting_for_lock", "cancelled", "requires_approval", "failed"],
  waiting_for_lock: ["running", "cancelled", "failed"],
  running: ["agent_completed", "failed", "cancelled", "timeout"],
  agent_completed: ["verifying", "review_pending", "failed", "cancelled", "timeout"],
  verifying: [
    "succeeded",
    "verification_failed",
    "requires_approval",
    "failed",
    "cancelled",
    "timeout",
  ],
  review_pending: [
    "succeeded",
    "review_failed",
    "inconclusive",
    "requires_approval",
    "failed",
  ],
  verification_failed: [],
  review_failed: [],
  inconclusive: [],
  succeeded: [],
  failed: [],
  cancelled: [],
  timeout: [],
  requires_approval: [],
};

export function assertTaskTransition(from: TaskStatus, to: TaskStatus): void {
  if (!transitions[from].includes(to)) {
    throw new Error(`invalid task status transition: ${from} -> ${to}`);
  }
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return transitions[status].length === 0;
}
