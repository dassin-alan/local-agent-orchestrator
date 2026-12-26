import { describe, expect, it } from "vitest";

import { assertTaskTransition } from "../../src/tasks/task-state.js";

describe("assertTaskTransition", () => {
  it.each([
    ["queued", "waiting_for_lock"],
    ["queued", "requires_approval"],
    ["waiting_for_lock", "running"],
    ["running", "agent_completed"],
    ["agent_completed", "verifying"],
    ["verifying", "succeeded"],
    ["agent_completed", "review_pending"],
    ["review_pending", "review_failed"],
    ["review_pending", "inconclusive"],
    ["running", "failed"],
    ["running", "cancelled"],
    ["running", "timeout"],
  ] as const)("allows %s -> %s", (from, to) => {
    expect(() => assertTaskTransition(from, to)).not.toThrow();
  });

  it("rejects transitions out of a terminal state", () => {
    expect(() => assertTaskTransition("succeeded", "running")).toThrow(
      /invalid task status transition/,
    );
  });

  it("rejects running -> succeeded because CLI completion is not delivery success", () => {
    expect(() => assertTaskTransition("running", "succeeded")).toThrow(
      /invalid task status transition/,
    );
  });
});
