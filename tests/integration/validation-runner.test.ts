import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ProcessRunner } from "../../src/execution/process-runner.js";
import { ValidationRunner } from "../../src/validation/validation-runner.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

describe("ValidationRunner", () => {
  it("executes configured commands without a shell and records pass/fail evidence", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bridge-validation-"));
    temporaryDirectories.push(root);
    const runner = new ValidationRunner(new ProcessRunner(), root);
    const commands = [
      { id: "pass", command: process.execPath, args: ["-e", "process.exit(0)"], timeoutSeconds: 10 },
      { id: "fail", command: process.execPath, args: ["-e", "process.exit(7)"], timeoutSeconds: 10 },
    ];

    const result = await runner.run(commands, {
      sourceRepository: root,
      worktree: root,
      taskId: "task-1",
      signal: new AbortController().signal,
    });

    expect(result.status).toBe("failed");
    expect(result.commands.map((entry) => [entry.id, entry.status, entry.exitCode])).toEqual([
      ["pass", "passed", 0],
      ["fail", "failed", 7],
    ]);
  });

  it("marks a command timeout as failed evidence", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bridge-validation-"));
    temporaryDirectories.push(root);
    const runner = new ValidationRunner(new ProcessRunner(), root);
    const result = await runner.run([
      { id: "hang", command: process.execPath, args: ["-e", "setInterval(()=>{},1000)"], timeoutSeconds: 0.05 },
    ], {
      sourceRepository: root,
      worktree: root,
      taskId: "task-2",
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({ status: "failed" });
    expect(result.commands[0]).toMatchObject({ status: "timeout", exitCode: null });
  });

  it("records a missing validation executable as a failure", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "bridge-validation-"));
    temporaryDirectories.push(root);
    const runner = new ValidationRunner(new ProcessRunner(), root);
    const result = await runner.run([
      { id: "missing-typecheck", command: path.join(root, "missing-tsc.exe"), args: ["--version"], timeoutSeconds: 10 },
    ], {
      sourceRepository: root,
      worktree: root,
      taskId: "task-3",
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({ status: "failed" });
    expect(result.commands[0]).toMatchObject({ id: "missing-typecheck", status: "failed" });
  });
});
