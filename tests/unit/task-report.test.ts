import { describe, expect, it } from "vitest";

import { parseTaskReport } from "../../src/reports/task-report.js";

describe("task report schema", () => {
  it("requires structured changes, validation, review, usage and error evidence", () => {
    const report = parseTaskReport({
      taskId: "00000000-0000-4000-8000-000000000000",
      agent: "codex",
      role: "developer",
      status: "succeeded",
      agentExecution: {
        exitCode: 0,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        stdoutLogFile: "stdout.log",
        stderrLogFile: "stderr.log",
        summary: "done",
      },
      repository: {
        sourcePath: "C:\\repo",
        repositoryRoot: "C:\\repo",
        headBefore: "abc",
        headAfter: "abc",
        worktreePath: "C:\\worktree",
        branch: "agent/task-x",
      },
      changes: {
        changedFiles: [{ path: "src/a.ts", status: "modified" }],
        diffStat: "1 file changed",
        hasCodeChanges: true,
        forbiddenFiles: [],
      },
      validation: { status: "passed", commands: [] },
      review: {
        verdict: null,
        blockingIssues: [],
        nonBlockingIssues: [],
        limitations: [],
        checkedFiles: [],
        evidenceFiles: [],
      },
      usage: {
        inputTokens: null,
        cachedInputTokens: null,
        outputTokens: null,
        estimatedCost: null,
      },
      error: { code: null, message: null },
      createdAt: new Date().toISOString(),
      finishedAt: new Date().toISOString(),
    });

    expect(report.validation.status).toBe("passed");
    expect(report.changes.changedFiles[0]?.status).toBe("modified");
  });
});
