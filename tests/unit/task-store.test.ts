import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { JsonFileTaskStore } from "../../src/tasks/task-store.js";
import type { StoredTask } from "../../src/tasks/types.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { force: true, recursive: true }),
    ),
  );
});

describe("JsonFileTaskStore", () => {
  it("persists and reloads a task", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "agent-bridge-store-"));
    temporaryDirectories.push(root);
    const store = new JsonFileTaskStore(root);
    const task: StoredTask = {
      taskId: "7c57d452-2f7f-46d3-85aa-c58f8fc8c760",
      agent: "codex",
      role: "developer",
      workspace: "C:\\Users\\ExampleUser\\projects\\fixture",
      promptFile: "task.md",
      promptSha256: "abc123",
      timeoutSeconds: 900,
      useWorktree: true,
      status: "queued",
      createdAt: "2026-07-17T00:00:00.000Z",
      updatedAt: "2026-07-17T00:00:00.000Z",
    };

    await store.save(task);

    await expect(store.get(task.taskId)).resolves.toEqual(task);
  });

  it("returns undefined for an unknown task", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "agent-bridge-store-"));
    temporaryDirectories.push(root);
    const store = new JsonFileTaskStore(root);

    await expect(store.get("missing")).resolves.toBeUndefined();
  });

  it("serializes repeated writes to the same task on Windows", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "agent-bridge-store-"));
    temporaryDirectories.push(root);
    const store = new JsonFileTaskStore(root);
    const base: StoredTask = {
      taskId: "same-task",
      agent: "codex",
      role: "developer",
      workspace: "C:\\workspace",
      promptFile: "task.md",
      promptSha256: "abc123",
      timeoutSeconds: 900,
      useWorktree: true,
      status: "queued",
      createdAt: "2026-07-17T00:00:00.000Z",
      updatedAt: "2026-07-17T00:00:00.000Z",
    };

    await Promise.all([
      store.save(base),
      store.save({ ...base, status: "waiting_for_lock" }),
      store.save({ ...base, status: "running" }),
    ]);

    await expect(store.get(base.taskId)).resolves.toMatchObject({ status: "running" });
  });
});
