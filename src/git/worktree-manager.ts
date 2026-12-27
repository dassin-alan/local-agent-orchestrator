import { mkdir, realpath } from "node:fs/promises";
import path from "node:path";

import { GitClient } from "./git-client.js";

export interface ManagedWorktree {
  path: string;
  branch: string;
  baseCommit?: string;
}

function validateTaskId(taskId: string): void {
  if (!/^[A-Za-z0-9-]+$/.test(taskId)) {
    throw new Error("task id contains unsupported characters");
  }
}

function normalized(value: string): string {
  const result = path.normalize(value);
  return process.platform === "win32" ? result.toLowerCase() : result;
}

export class WorktreeManager {
  constructor(
    private readonly git: GitClient,
    private readonly worktreeRoot: string,
  ) {}

  async create(repository: string, taskId: string, signal?: AbortSignal): Promise<ManagedWorktree> {
    validateTaskId(taskId);
    const repositoryRoot = await this.git.repositoryRoot(repository, signal);
    const container = await this.ensureRepositoryContainer(repositoryRoot);
    const location = path.join(container, taskId);
    this.assertUnderRoot(location);
    const branch = `agent/task-${taskId}`;
    const baseCommit = await this.git.currentHead(repositoryRoot, signal);
    await mkdir(path.dirname(location), { recursive: true });
    await this.git.createWorktree(repositoryRoot, location, branch, signal, baseCommit);
    const resolvedLocation = await realpath(location);
    this.assertUnderRoot(resolvedLocation);
    return { path: resolvedLocation, branch, baseCommit };
  }

  async get(repository: string, taskId: string, signal?: AbortSignal): Promise<ManagedWorktree | undefined> {
    validateTaskId(taskId);
    const repositoryRoot = await this.git.repositoryRoot(repository, signal);
    const container = await this.ensureRepositoryContainer(repositoryRoot);
    const expected = normalized(path.join(container, taskId));
    const entry = (await this.git.listWorktrees(repositoryRoot, signal)).find(
      (candidate) => normalized(candidate.path) === expected,
    );
    if (entry === undefined) return undefined;
    this.assertUnderRoot(entry.path);
    // A user can repurpose a clean checkout between execution and review.
    if (entry.branch !== `agent/task-${taskId}`) {
      throw new Error("managed worktree is detached or on a different branch");
    }
    return { path: path.normalize(entry.path), branch: entry.branch };
  }

  async cleanup(repository: string, taskId: string, signal?: AbortSignal): Promise<void> {
    const repositoryRoot = await this.git.repositoryRoot(repository, signal);
    const worktree = await this.get(repositoryRoot, taskId, signal);
    if (worktree === undefined) return;
    const status = await this.git.statusPorcelain(worktree.path, signal);
    if (status.trim().length > 0) {
      throw new Error("refusing to remove a dirty worktree");
    }
    await this.git.removeWorktree(repositoryRoot, worktree.path, signal);
  }

  private async ensureRepositoryContainer(repository: string): Promise<string> {
    const repositoryName = path.basename(repository).replace(/[^A-Za-z0-9._-]/g, "-");
    await mkdir(this.worktreeRoot, { recursive: true });
    const canonicalRoot = await realpath(this.worktreeRoot);
    this.assertUnderRoot(canonicalRoot);
    const container = path.join(this.worktreeRoot, repositoryName);
    await mkdir(container, { recursive: true });
    const canonicalContainer = await realpath(container);
    const relative = path.relative(normalized(canonicalRoot), normalized(canonicalContainer));
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("worktree repository directory escapes the configured root");
    }
    this.assertUnderRoot(canonicalContainer);
    return canonicalContainer;
  }

  private assertUnderRoot(candidate: string): void {
    const relative = path.relative(normalized(path.resolve(this.worktreeRoot)), normalized(candidate));
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("worktree path escapes the configured worktree root");
    }
  }
}
