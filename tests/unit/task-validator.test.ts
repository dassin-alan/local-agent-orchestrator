import { describe, expect, it } from "vitest";

import { parseTaskRequest } from "../../src/tasks/task-validator.js";

describe("parseTaskRequest", () => {
  const defaults = { defaultTimeoutSeconds: 600, maxTimeoutSeconds: 1800 };

  it("normalizes a Codex developer task", () => {
    expect(
      parseTaskRequest(
        {
          agent: "codex",
          role: "developer",
          workspace: "C:\\repo",
          promptFile: "C:\\repo\\task.md",
        },
        defaults,
      ),
    ).toMatchObject({ timeoutSeconds: 600, useWorktree: true });
  });

  it("accepts a bounded idempotency key but never validation commands", () => {
    expect(
      parseTaskRequest(
        {
          agent: "codex",
          role: "developer",
          workspace: "C:\\repo",
          promptFile: "C:\\repo\\task.md",
          idempotencyKey: "n8n-run-123",
        },
        defaults,
      ),
    ).toMatchObject({ idempotencyKey: "n8n-run-123" });

    expect(() =>
      parseTaskRequest(
        {
          agent: "codex",
          role: "developer",
          workspace: "C:\\repo",
          promptFile: "C:\\repo\\task.md",
          validationCommands: [{ command: "cmd.exe" }],
        },
        defaults,
      ),
    ).toThrow();
  });

  it("normalizes a Claude reviewer task", () => {
    expect(
      parseTaskRequest(
        {
          agent: "claude",
          role: "reviewer",
          workspace: "C:\\repo",
          promptFile: "C:\\repo\\review.md",
          sourceTaskId: "source-task",
        },
        defaults,
      ),
    ).toMatchObject({ timeoutSeconds: 600, useWorktree: false });
  });

  it("rejects request fields that try to override server permissions", () => {
    expect(() =>
      parseTaskRequest(
        {
          agent: "codex",
          role: "developer",
          workspace: "C:\\repo",
          promptFile: "C:\\repo\\task.md",
          allowGitPush: true,
        },
        defaults,
      ),
    ).toThrow();
  });

  it("rejects unsupported agent-role combinations and excessive timeouts", () => {
    expect(() =>
      parseTaskRequest(
        {
          agent: "claude",
          role: "developer",
          workspace: "C:\\repo",
          promptFile: "C:\\repo\\task.md",
        },
        defaults,
      ),
    ).toThrow(/Codex/);

    expect(() =>
      parseTaskRequest(
        {
          agent: "codex",
          role: "developer",
          workspace: "C:\\repo",
          promptFile: "C:\\repo\\task.md",
          timeoutSeconds: 1801,
        },
        defaults,
      ),
    ).toThrow();
  });
});
