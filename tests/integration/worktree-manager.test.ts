import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { GitClient } from "../../src/git/git-client.js";
import { WorktreeManager } from "../../src/git/worktree-manager.js";

const temporaryDirectories: string[] = [];

async function runGit(cwd: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("git.exe", args, { cwd, shell: false, stdio: "ignore" });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`git exited ${code}`)),
    );
  });
}

async function createFixtureRepository(): Promise<string> {
  const parent = await mkdtemp(path.join(await realpath(tmpdir()), "bridge-worktree-"));
  temporaryDirectories.push(parent);
  const repository = path.join(parent, "fixture-repo");
  await mkdir(repository);
  await runGit(repository, ["init", "-b", "main"]);
  await runGit(repository, ["config", "user.name", "Bridge Test"]);
  await runGit(repository, ["config", "user.email", "bridge@example.test"]);
  await writeFile(path.join(repository, "README.md"), "fixture\n", "utf8");
  await runGit(repository, ["add", "README.md"]);
  await runGit(repository, ["commit", "-m", "fixture"]);
  return repository;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("WorktreeManager", () => {
  it("pins the checkout to the recorded commit if the source branch advances", async () => {
    const repository = await createFixtureRepository();
    class AdvancingGit extends GitClient {
      override async currentHead(cwd: string, signal?: AbortSignal): Promise<string> {
        const original = await super.currentHead(cwd, signal);
        await runGit(cwd, ["commit", "--allow-empty", "-m", "concurrent source update"]);
        return original;
      }
    }
    const manager = new WorktreeManager(new AdvancingGit(), path.join(path.dirname(repository), "isolated"));
    const created = await manager.create(repository, "pinned");
    const git = new GitClient();
    expect(await git.currentHead(repository)).not.toBe(created.baseCommit);
    expect(await git.currentHead(created.path)).toBe(created.baseCommit);
  });

  it.each([["--detach"], ["-c", "manual"]])("preserves a checkout switched with %s", async (...args) => {
    const repository = await createFixtureRepository();
    const git = new GitClient();
    const manager = new WorktreeManager(git, path.join(path.dirname(repository), "isolated"));
    const created = await manager.create(repository, "handoff");
    const original = await readFile(path.join(created.path, "README.md"));
    await runGit(created.path, ["switch", ...args]);
    await expect(manager.get(repository, "handoff")).rejects.toThrow(/branch/i);
    await expect(manager.cleanup(repository, "handoff")).rejects.toThrow(/branch/i);
    expect(await readFile(path.join(created.path, "README.md"))).toEqual(original);
    expect(await git.statusPorcelain(repository)).toBe("");
  });

  it("creates, queries and cleanly removes a task worktree", async () => {
    const repository = await createFixtureRepository();
    const worktreeRoot = path.join(path.dirname(repository), ".agent-worktrees");
    const manager = new WorktreeManager(new GitClient(), worktreeRoot);

    const created = await manager.create(repository, "task-123");
    expect(created.branch).toBe("agent/task-task-123");
    expect(
      (await readFile(path.join(created.path, "README.md"), "utf8")).replaceAll(
        "\r\n",
        "\n",
      ),
    ).toBe("fixture\n");
    expect(await manager.get(repository, "task-123")).toMatchObject({
      path: created.path,
      branch: created.branch,
    });

    await manager.cleanup(repository, "task-123");
    expect(await manager.get(repository, "task-123")).toBeUndefined();
  });

  it("refuses to remove a dirty worktree", async () => {
    const repository = await createFixtureRepository();
    const worktreeRoot = path.join(path.dirname(repository), ".agent-worktrees");
    const manager = new WorktreeManager(new GitClient(), worktreeRoot);
    const created = await manager.create(repository, "task-dirty");
    await writeFile(path.join(created.path, "README.md"), "changed\n", "utf8");

    await expect(manager.cleanup(repository, "task-dirty")).rejects.toThrow(/dirty/);
    expect(await manager.get(repository, "task-dirty")).toBeDefined();
  });

  it("rejects a Junction that redirects a worktree repository directory", async () => {
    if (process.platform !== "win32") return;
    const repository = await createFixtureRepository();
    const parent = path.dirname(repository);
    const worktreeRoot = path.join(parent, ".agent-worktrees");
    const outside = path.join(parent, "outside-worktrees");
    await mkdir(worktreeRoot);
    await mkdir(outside);
    await symlink(outside, path.join(worktreeRoot, "fixture-repo"), "junction");
    const manager = new WorktreeManager(new GitClient(), worktreeRoot);

    await expect(manager.create(repository, "task-escape")).rejects.toThrow(/escapes/);
  });

  it("reports committed changes relative to the Worktree base commit", async () => {
    const repository = await createFixtureRepository();
    const manager = new WorktreeManager(new GitClient(), path.join(path.dirname(repository), ".agent-worktrees"));
    const created = await manager.create(repository, "task-commit");
    await writeFile(path.join(created.path, "committed.txt"), "committed\n", "utf8");
    await runGit(created.path, ["add", "committed.txt"]);
    await runGit(created.path, ["commit", "-m", "agent commit"]);

    await expect(new GitClient().changedFileEntries(created.path, created.baseCommit)).resolves.toContainEqual({
      path: "committed.txt",
      status: "added",
    });
  });
});
