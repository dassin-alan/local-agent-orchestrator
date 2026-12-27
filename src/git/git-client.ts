import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { killProcessTree } from "../execution/process-killer.js";

export interface GitWorktreeEntry {
  path: string;
  head?: string;
  branch?: string;
}

export interface GitChangedFile {
  path: string;
  status: "added" | "modified" | "deleted" | "renamed";
  oldPath?: string;
}

export class GitCommandError extends Error {
  constructor(
    message: string,
    public readonly exitCode: number | null,
    public readonly stderr: string,
  ) {
    super(message);
    this.name = "GitCommandError";
  }
}

export class GitClient {
  constructor(
    private readonly executable = process.platform === "win32" ? "git.exe" : "git",
    private readonly timeoutMs = 30_000,
    private readonly hooksPath = process.platform === "win32" ? "NUL" : "/dev/null",
    private readonly executablePrefix: readonly string[] = [],
  ) {}

  async repositoryRoot(cwd: string, signal?: AbortSignal): Promise<string> {
    return (await this.run(cwd, ["rev-parse", "--show-toplevel"], signal)).trim();
  }

  async currentHead(cwd: string, signal?: AbortSignal): Promise<string> {
    return (await this.run(cwd, ["rev-parse", "HEAD"], signal)).trim();
  }

  async createWorktree(
    repository: string,
    worktreePath: string,
    branch: string,
    signal?: AbortSignal,
    startPoint = "HEAD",
  ): Promise<void> {
    await this.run(repository, ["worktree", "add", "-b", branch, worktreePath, startPoint], signal);
  }

  async listWorktrees(repository: string, signal?: AbortSignal): Promise<GitWorktreeEntry[]> {
    const output = await this.run(repository, ["worktree", "list", "--porcelain"], signal);
    return output
      .trim()
      .split(/\r?\n\r?\n/)
      .filter(Boolean)
      .map((block) => {
        const entry: GitWorktreeEntry = { path: "" };
        for (const line of block.split(/\r?\n/)) {
          if (line.startsWith("worktree ")) entry.path = line.slice(9);
          else if (line.startsWith("HEAD ")) entry.head = line.slice(5);
          else if (line.startsWith("branch refs/heads/")) entry.branch = line.slice(18);
        }
        return entry;
      })
      .filter((entry) => entry.path.length > 0);
  }

  async statusPorcelain(worktree: string, signal?: AbortSignal): Promise<string> {
    return this.run(worktree, ["status", "--porcelain", "--untracked-files=all"], signal);
  }

  async changedFiles(worktree: string, baseCommit?: string, signal?: AbortSignal): Promise<string[]> {
    return (await this.changedFileEntries(worktree, baseCommit, signal)).map((entry) => entry.path);
  }

  async changedFileEntries(worktree: string, _baseCommit?: string, signal?: AbortSignal): Promise<GitChangedFile[]> {
    const output = await this.run(worktree, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], signal);
    const tokens = output.split("\0");
    const changes: GitChangedFile[] = [];
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (!token) continue;
      const code = token.slice(0, 2);
      const file = token.slice(3);
      if (code.includes("R")) {
        const oldPath = tokens[index + 1];
        if (oldPath !== undefined) index += 1;
        changes.push({ path: file, status: "renamed", ...(oldPath ? { oldPath } : {}) });
      } else if (code.includes("A") || code === "??") {
        changes.push({ path: file, status: "added" });
      } else if (code.includes("D")) {
        changes.push({ path: file, status: "deleted" });
      } else {
        changes.push({ path: file, status: "modified" });
      }
    }
    if (_baseCommit !== undefined) {
      const committed = await this.run(worktree, ["diff", "--name-status", "-z", _baseCommit, "HEAD"], signal);
      const committedTokens = committed.split("\0");
      for (let index = 0; index < committedTokens.length; index += 1) {
        const code = committedTokens[index];
        if (!code) continue;
        const firstPath = committedTokens[index + 1];
        if (!firstPath) break;
        index += 1;
        if (code.startsWith("R")) {
          const newPath = committedTokens[index + 1];
          if (!newPath) break;
          index += 1;
          changes.push({ path: newPath, oldPath: firstPath, status: "renamed" });
        } else {
          changes.push({
            path: firstPath,
            status: code.startsWith("A") ? "added" : code.startsWith("D") ? "deleted" : "modified",
          });
        }
      }
    }
    const deduplicated = new Map<string, GitChangedFile>();
    for (const change of changes) deduplicated.set(`${change.status}:${change.oldPath ?? ""}:${change.path}`, change);
    return [...deduplicated.values()];
  }

  async diffStat(worktree: string, baseCommit?: string, signal?: AbortSignal): Promise<string> {
    return (await this.run(worktree, ["diff", "--stat", baseCommit ?? "HEAD"], signal)).trim();
  }

  async localConfigurationFingerprint(repository: string, signal?: AbortSignal): Promise<string> {
    const [remotes, configuration] = await Promise.all([
      this.run(repository, ["remote", "-v"], signal),
      this.run(repository, ["config", "--local", "--list", "--show-origin"], signal),
    ]);
    return createHash("sha256").update(remotes).update("\0").update(configuration).digest("hex");
  }

  async workingTreeFingerprint(worktree: string, signal?: AbortSignal): Promise<string> {
    const root = await realpath(worktree);
    const files = (await this.changedFiles(root, undefined, signal)).sort();
    const hash = createHash("sha256");
    for (const file of files) {
      hash.update(file.replaceAll("\\", "/"));
      const candidate = path.resolve(root, file);
      const relative = path.relative(
        process.platform === "win32" ? root.toLowerCase() : root,
        process.platform === "win32" ? candidate.toLowerCase() : candidate,
      );
      if (relative.startsWith("..") || path.isAbsolute(relative)) {
        throw new Error("git reported a changed path outside the worktree");
      }
      try {
        const canonical = await realpath(candidate);
        const canonicalRelative = path.relative(
          process.platform === "win32" ? root.toLowerCase() : root,
          process.platform === "win32" ? canonical.toLowerCase() : canonical,
        );
        if (canonicalRelative.startsWith("..") || path.isAbsolute(canonicalRelative)) {
          throw new Error("changed file resolves outside the worktree");
        }
        if ((await stat(canonical)).isFile()) hash.update(await readFile(canonical));
        else hash.update("<non-file>");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") hash.update("<deleted>");
        else throw error;
      }
    }
    return hash.digest("hex");
  }

  async removeWorktree(repository: string, worktreePath: string, signal?: AbortSignal): Promise<void> {
    await this.run(repository, ["worktree", "remove", worktreePath], signal);
  }

  private async run(cwd: string, args: readonly string[], signal?: AbortSignal): Promise<string> {
    if (signal?.aborted) {
      const error = new Error("Git command was cancelled");
      error.name = "AbortError";
      throw error;
    }
    return new Promise<string>((resolve, reject) => {
      const safeArgs = ["-c", `core.hooksPath=${this.hooksPath}`, ...args];
      const child = spawn(this.executable, [...this.executablePrefix, ...safeArgs], {
        cwd,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH,
          PATHEXT: process.env.PATHEXT,
          SYSTEMROOT: process.env.SYSTEMROOT,
          WINDIR: process.env.WINDIR,
          COMSPEC: process.env.COMSPEC,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "Never",
        },
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      let timedOut = false;
      let cancelled = false;
      const onAbort = () => {
        cancelled = true;
        if (child.pid !== undefined) void killProcessTree(child.pid);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      const timeout = setTimeout(() => {
        timedOut = true;
        if (child.pid !== undefined) void killProcessTree(child.pid);
      }, this.timeoutMs);
      child.once("error", (error) => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
        reject(error);
      });
      child.once("close", (exitCode) => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
        const output = Buffer.concat(stdout).toString("utf8");
        const errorOutput = Buffer.concat(stderr).toString("utf8");
        if (cancelled) {
          const error = new GitCommandError(`git ${args[0] ?? "command"} was cancelled`, null, errorOutput);
          error.name = "AbortError";
          reject(error);
        } else if (timedOut) {
          reject(new GitCommandError(`git ${args[0] ?? "command"} timed out`, null, errorOutput));
        } else if (exitCode === 0) resolve(output);
        else {
          reject(
            new GitCommandError(
              `git ${args[0] ?? "command"} failed with exit code ${String(exitCode)}`,
              exitCode,
              errorOutput,
            ),
          );
        }
      });
    });
  }
}
