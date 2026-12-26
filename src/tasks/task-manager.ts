import { createHash, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { BridgeConfig, ValidationCommandConfig } from "../config/schema.js";
import type { ConcurrencyLock, ReleaseLock } from "../execution/concurrency-lock.js";
import { isProcessRunning, killProcessTree } from "../execution/process-killer.js";
import type { GitChangedFile, GitClient } from "../git/git-client.js";
import type { WorktreeManager } from "../git/worktree-manager.js";
import { parseTaskReport, type TaskReport } from "../reports/task-report.js";
import { evaluatePrompt, isSecretFilePath } from "../security/operation-policy.js";
import { PathPolicy } from "../security/path-policy.js";
import type { JsonFileStore } from "../storage/json-file-store.js";
import type { ValidationResult, ValidationRunner } from "../validation/validation-runner.js";
import { assertTaskTransition, isTerminalTaskStatus } from "./task-state.js";
import type { TaskRunner, TaskRunnerResult } from "./task-runner.js";
import type { JsonFileTaskStore } from "./task-store.js";
import { parseTaskRequest } from "./task-validator.js";
import type { ReviewerResult, StoredTask, TaskStatus } from "./types.js";

export interface TaskManagerDependencies {
  config: BridgeConfig;
  taskStore: JsonFileTaskStore;
  reportStore: JsonFileStore<TaskReport>;
  pathPolicy: PathPolicy;
  lock: ConcurrencyLock;
  taskRunner: TaskRunner;
  validationRunner: ValidationRunner;
  worktrees: WorktreeManager;
  git: GitClient;
}

interface CompletionEvidence {
  result?: TaskRunnerResult;
  changes?: GitChangedFile[];
  diffStat?: string;
  forbiddenFiles?: string[];
  validation?: ValidationResult;
  review?: ReviewerResult;
}

type TerminalStatus = Extract<TaskStatus,
  "succeeded" | "verification_failed" | "review_failed" | "inconclusive" |
  "failed" | "cancelled" | "timeout" | "requires_approval">;

type CompletionFields = Pick<StoredTask, "summary" | "exitCode" | "errorCode"> & {
  summary: string;
  exitCode: number | null;
  errorCode: string | null;
  killStatus?: StoredTask["killStatus"];
  reviewVerdict?: StoredTask["reviewVerdict"];
};

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function now(): string {
  return new Date().toISOString();
}

function normalized(value: string): string {
  const result = path.normalize(value);
  return process.platform === "win32" ? result.toLowerCase() : result;
}

const emptyValidation: ValidationResult = { status: "not_run", commands: [] };

export class TaskManager {
  private readonly controllers = new Map<string, AbortController>();
  private readonly executions = new Map<string, Promise<StoredTask>>();

  constructor(private readonly dependencies: TaskManagerDependencies) {}

  async initialize(): Promise<void> {
    const tasks = await this.dependencies.taskStore.list();
    for (const task of tasks) {
      if (["waiting_for_lock", "running", "agent_completed", "verifying", "review_pending"].includes(task.status)) {
        let killStatus: StoredTask["killStatus"];
        if (task.processId !== undefined && isProcessRunning(task.processId)) {
          const killed = await killProcessTree(task.processId);
          killStatus = killed.succeeded ? "kill_succeeded" : "kill_failed";
        }
        await this.completeTask(task, "failed", {
          errorCode: "bridge_restarted",
          summary: "Task interrupted because the bridge restarted; its worktree was preserved.",
          exitCode: null,
          ...(killStatus === undefined ? {} : { killStatus }),
        });
      } else if (task.status === "queued") {
        this.schedule(task.taskId);
      }
    }
  }

  async create(input: unknown): Promise<StoredTask> {
    const request = parseTaskRequest(input, this.dependencies.config);
    if (request.idempotencyKey !== undefined) {
      const existing = (await this.dependencies.taskStore.list()).find(
        (task) => task.idempotencyKey === request.idempotencyKey,
      );
      if (existing !== undefined) return existing;
    }

    const validated = await this.dependencies.pathPolicy.validateWorkspaceAndPrompt(
      request.workspace,
      request.promptFile,
    );
    const promptStat = await stat(validated.promptFile);
    if (promptStat.size > this.dependencies.config.maxPromptBytes) {
      throw new Error(`prompt exceeds maxPromptBytes (${this.dependencies.config.maxPromptBytes})`);
    }
    const prompt = await readFile(validated.promptFile, "utf8");
    const discoveredRoot = await this.dependencies.git.repositoryRoot(validated.workspace);
    const repositoryRoot = await this.dependencies.pathPolicy.validateRepositoryRoot(
      validated.workspace,
      discoveredRoot,
    );

    if (request.role === "developer") this.requireRepositoryProfile(repositoryRoot);
    if (request.role === "reviewer") {
      await this.validateReviewSource(request.sourceTaskId!, validated.workspace, repositoryRoot);
    }

    const timestamp = now();
    const task: StoredTask = {
      taskId: randomUUID(),
      agent: request.agent,
      role: request.role,
      workspace: validated.workspace,
      repositoryRoot,
      promptFile: validated.promptFile,
      promptSha256: sha256(prompt),
      timeoutSeconds: request.timeoutSeconds,
      useWorktree: request.useWorktree,
      ...(request.sourceTaskId === undefined ? {} : { sourceTaskId: request.sourceTaskId }),
      ...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
      status: "queued",
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    if (task.role === "developer") {
      const policy = evaluatePrompt(prompt);
      if (!policy.allowed) {
        await this.dependencies.taskStore.save(task);
        return this.completeTask(task, "requires_approval", {
          errorCode: policy.reason,
          summary: "Task requires human approval under the server policy.",
          exitCode: null,
        });
      }
    }

    await this.dependencies.taskStore.save(task);
    this.schedule(task.taskId);
    return task;
  }

  get(taskId: string): Promise<StoredTask | undefined> {
    return this.dependencies.taskStore.get(taskId);
  }

  async cancel(taskId: string): Promise<StoredTask | undefined> {
    const task = await this.get(taskId);
    if (task === undefined || isTerminalTaskStatus(task.status)) return task;
    this.controllers.get(taskId)?.abort();
    const execution = this.executions.get(taskId);
    if (execution !== undefined) return execution;
    return this.get(taskId);
  }

  async waitForTerminal(taskId: string): Promise<StoredTask> {
    const execution = this.executions.get(taskId);
    if (execution !== undefined) return execution;
    const task = await this.get(taskId);
    if (task === undefined) throw new Error(`task not found: ${taskId}`);
    if (isTerminalTaskStatus(task.status)) return task;
    throw new Error(`task is not scheduled: ${taskId}`);
  }

  activeTaskCount(): number {
    return this.executions.size;
  }

  schedulerSnapshot() {
    return { ...this.dependencies.lock.snapshot(), runningTasks: this.executions.size };
  }

  private schedule(taskId: string): void {
    if (this.executions.has(taskId)) return;
    const controller = new AbortController();
    this.controllers.set(taskId, controller);
    const execution = Promise.resolve()
      .then(() => this.runTask(taskId, controller.signal))
      .finally(() => {
        this.controllers.delete(taskId);
        this.executions.delete(taskId);
      });
    this.executions.set(taskId, execution);
  }

  private async runTask(taskId: string, signal: AbortSignal): Promise<StoredTask> {
    let task = await this.requireTask(taskId);
    let release: ReleaseLock | undefined;
    try {
      task = await this.transition(task, "waiting_for_lock");
      release = await this.dependencies.lock.acquire(task.role === "developer" ? "write" : "read", signal);
      if (signal.aborted) return this.cancelled(task, "Task cancelled before execution.");

      const prompt = await readFile(task.promptFile, "utf8");
      if (sha256(prompt) !== task.promptSha256) {
        return this.completeTask(task, "failed", {
          errorCode: "prompt_changed",
          summary: "Prompt file changed after task validation.",
          exitCode: null,
        });
      }

      let executionWorkspace = task.workspace;
      if (task.role === "developer") {
        const worktree = await this.dependencies.worktrees.create(task.repositoryRoot!, task.taskId, signal);
        executionWorkspace = worktree.path;
        task = {
          ...task,
          executionWorkspace,
          worktreePath: worktree.path,
          worktreeBranch: worktree.branch,
          ...(worktree.baseCommit === undefined ? {} : { baseCommit: worktree.baseCommit }),
          repositoryConfigFingerprint: await this.dependencies.git.localConfigurationFingerprint(task.repositoryRoot!, signal),
          updatedAt: now(),
        };
      } else {
        const source = await this.validateReviewSource(task.sourceTaskId!, task.workspace, task.repositoryRoot!);
        executionWorkspace = await this.validateExecutionWorkspace(source.worktreePath!);
        task = { ...task, executionWorkspace, updatedAt: now() };
      }

      task = await this.transition(task, "running", { startedAt: now() });
      const logs = {
        stdout: path.join(this.dependencies.config.dataDirectory, "logs", `${task.taskId}.stdout.log`),
        stderr: path.join(this.dependencies.config.dataDirectory, "logs", `${task.taskId}.stderr.log`),
      };
      task = { ...task, stdoutLog: logs.stdout, stderrLog: logs.stderr, updatedAt: now() };
      await this.dependencies.taskStore.save(task);

      const reviewFingerprint = task.role === "reviewer"
        ? await this.dependencies.git.workingTreeFingerprint(executionWorkspace, signal)
        : undefined;
      const effectivePrompt = task.role === "reviewer"
        ? await this.reviewerPrompt(task, prompt)
        : prompt;
      const result = await this.dependencies.taskRunner.run({
        agent: task.agent,
        workspace: executionWorkspace,
        prompt: effectivePrompt,
        timeoutMs: task.timeoutSeconds * 1_000,
        logs,
        signal,
        maxOutputBytes: Math.min(this.dependencies.config.maxAgentOutputBytes, this.dependencies.config.maxLogBytes),
        environmentAllowlist: this.dependencies.config.agentEnvironmentAllowlist[task.agent],
        onSpawn: async (metadata) => {
          task = { ...task, processId: metadata.pid, processStartedAt: metadata.startedAt, processCommand: path.basename(metadata.command), updatedAt: now() };
          await this.dependencies.taskStore.save(task);
        },
        onKill: async (kill) => {
          task = { ...task, killStatus: kill.succeeded ? "kill_succeeded" : "kill_failed", updatedAt: now() };
          await this.dependencies.taskStore.save(task);
        },
      });
      task = { ...task, agentFinishedAt: result.finishedAt ?? now(), exitCode: result.exitCode, summary: result.summary, updatedAt: now() };
      await this.dependencies.taskStore.save(task);

      if ((result.status === "cancelled" || result.status === "timeout") && result.kill?.succeeded === false) {
        return this.completeTask(task, "failed", {
          errorCode: "process_kill_failed",
          summary: "The Agent process tree could not be verified as terminated.",
          exitCode: null,
          killStatus: "kill_failed",
        }, { result });
      }
      if (result.status !== "succeeded") {
        return this.completeTask(task, result.status, {
          errorCode: result.outputTruncated ? "agent_output_limit_exceeded" : result.status,
          summary: result.outputTruncated ? "Agent output exceeded the configured byte limit." : result.summary,
          exitCode: result.exitCode,
        }, { result });
      }
      if (!result.outputValid) {
        return this.completeTask(task, "failed", {
          errorCode: task.role === "reviewer" ? "reviewer_output_invalid" : "agent_output_invalid",
          summary: result.parseError ?? "Agent output did not match the required format.",
          exitCode: result.exitCode,
        }, { result });
      }

      task = await this.transition(task, "agent_completed");
      if (task.role === "reviewer") {
        if (reviewFingerprint !== await this.dependencies.git.workingTreeFingerprint(executionWorkspace, signal)) {
          return this.completeTask(task, "failed", {
            errorCode: "readonly_violation",
            summary: "Reviewer changed the worktree despite the read-only policy.",
            exitCode: result.exitCode,
          }, { result, ...(result.review === undefined ? {} : { review: result.review }) });
        }
        task = await this.transition(task, "review_pending");
        const review = result.review!;
        const status: TerminalStatus = review.verdict === "PASS" ? "succeeded" : review.verdict === "FAIL" ? "review_failed" : "inconclusive";
        return this.completeTask(task, status, {
          errorCode: status === "succeeded" ? null : status,
          summary: review.summary,
          exitCode: result.exitCode,
          reviewVerdict: review.verdict,
        }, { result, review });
      }

      task = await this.transition(task, "verifying");
      const managed = await this.dependencies.worktrees.get(task.repositoryRoot!, task.taskId, signal);
      if (managed === undefined || normalized(managed.path) !== normalized(task.worktreePath!)) {
        return this.completeTask(task, "verification_failed", {
          errorCode: "worktree_missing",
          summary: "Agent completed, but its managed worktree is unavailable.",
          exitCode: result.exitCode,
        }, { result });
      }
      const changes = await this.dependencies.git.changedFileEntries(executionWorkspace, task.baseCommit, signal);
      const diffStat = await this.dependencies.git.diffStat(executionWorkspace, task.baseCommit, signal);
      if (changes.length === 0) {
        return this.completeTask(task, "verification_failed", {
          errorCode: "no_changes",
          summary: "Agent completed, but Git found no repository changes.",
          exitCode: result.exitCode,
        }, { result, changes, diffStat });
      }
      const forbiddenFiles = changes.flatMap((change) => [change.path, ...(change.oldPath ? [change.oldPath] : [])]).filter(isSecretFilePath);
      const configurationAfter = await this.dependencies.git.localConfigurationFingerprint(task.repositoryRoot!, signal);
      if (forbiddenFiles.length > 0 || configurationAfter !== task.repositoryConfigFingerprint) {
        return this.completeTask(task, "requires_approval", {
          errorCode: forbiddenFiles.length > 0 ? "secret_modification" : "git_configuration_modified",
          summary: forbiddenFiles.length > 0 ? "Agent changed protected credential files." : "Agent modified repository remotes or local Git configuration.",
          exitCode: result.exitCode,
        }, { result, changes, diffStat, forbiddenFiles });
      }
      const profile = this.requireRepositoryProfile(task.repositoryRoot!);
      const validation = await this.dependencies.validationRunner.run(profile.validationCommands, {
        sourceRepository: task.repositoryRoot!,
        worktree: executionWorkspace,
        taskId: task.taskId,
        signal,
      });
      const summary = this.validationSummary(validation, profile.validationCommands);
      task = { ...task, validationSummary: summary, updatedAt: now() };
      await this.dependencies.taskStore.save(task);
      if (signal.aborted || validation.commands.some((command) => command.status === "cancelled")) {
        return this.completeTask(task, "cancelled", {
          errorCode: "cancelled",
          summary: "Task cancelled during Bridge validation.",
          exitCode: null,
        }, { result, changes, diffStat, validation });
      }
      if (validation.status !== "passed") {
        return this.completeTask(task, "verification_failed", {
          errorCode: "validation_failed",
          summary: "Agent completed, but one or more Bridge validation commands failed.",
          exitCode: result.exitCode,
        }, { result, changes, diffStat, validation });
      }
      return this.completeTask(task, "succeeded", {
        errorCode: null,
        summary: result.summary,
        exitCode: result.exitCode,
      }, { result, changes, diffStat, validation });
    } catch (error) {
      task = await this.requireTask(taskId);
      if (isTerminalTaskStatus(task.status)) return task;
      if ((error as Error).name === "AbortError") return this.cancelled(task, "Task cancelled while waiting for execution capacity.");
      return this.completeTask(task, "failed", {
        errorCode: "execution_error",
        summary: error instanceof Error ? error.message.slice(0, 500) : "Unknown execution error",
        exitCode: null,
      });
    } finally {
      release?.();
    }
  }

  private async validateReviewSource(sourceTaskId: string, workspace: string, repositoryRoot: string): Promise<StoredTask> {
    const source = await this.requireTask(sourceTaskId);
    if (source.status !== "succeeded" || source.agent !== "codex" || source.role !== "developer" ||
      source.worktreePath === undefined || source.repositoryRoot === undefined ||
      normalized(source.workspace) !== normalized(workspace) || normalized(source.repositoryRoot) !== normalized(repositoryRoot)) {
      throw new Error("invalid sourceTaskId: reviewer source must be a successful Codex developer task from the same repository");
    }
    await this.dependencies.pathPolicy.validateRepositoryRoot(source.workspace, source.repositoryRoot);
    const managed = await this.dependencies.worktrees.get(source.repositoryRoot, source.taskId);
    if (managed === undefined || normalized(managed.path) !== normalized(source.worktreePath)) {
      throw new Error("invalid sourceTaskId: source worktree is missing or does not belong to the task");
    }
    return source;
  }

  private async reviewerPrompt(task: StoredTask, userPrompt: string): Promise<string> {
    const sourceReport = await this.dependencies.reportStore.get(task.sourceTaskId!);
    if (sourceReport === undefined) throw new Error("source task report is unavailable");
    return [
      userPrompt,
      "\n--- BRIDGE REVIEW CONTRACT ---",
      "Review only the task, Git changes, Bridge validation evidence, and relevant files.",
      "Do not trust the developer's self-reported success. Do not claim commands were run unless the Bridge evidence says so.",
      "If evidence is insufficient, verdict must be INCONCLUSIVE. PASS requires all Bridge validation evidence to pass.",
      "Return only strict JSON with keys: verdict, summary, blockingIssues, nonBlockingIssues, checkedFiles, evidenceFiles, limitations.",
      "Do not wrap JSON in Markdown fences.",
      `BRIDGE_SOURCE_REPORT=${JSON.stringify(sourceReport)}`,
    ].join("\n");
  }

  private requireRepositoryProfile(repositoryRoot: string): { validationCommands: ValidationCommandConfig[] } {
    const profile = Object.values(this.dependencies.config.repositoryProfiles).find(
      (candidate) => normalized(candidate.repositoryPath) === normalized(repositoryRoot),
    );
    if (profile === undefined) throw new Error("no server validation profile is configured for this repository");
    return profile;
  }

  private validationSummary(validation: ValidationResult, configured: readonly ValidationCommandConfig[]) {
    const passed = validation.commands.filter((command) => command.status === "passed").length;
    const failed = validation.commands.filter((command) => command.status !== "passed").length;
    return { passed, failed, notRun: configured.length - validation.commands.length };
  }

  private async validateExecutionWorkspace(workspace: string): Promise<string> {
    const canonical = await PathPolicy.realpath(workspace);
    if (!this.dependencies.pathPolicy.contains(canonical)) throw new Error("source worktree is outside approved workspace roots");
    if (!(await stat(canonical)).isDirectory()) throw new Error("source worktree is unavailable");
    return canonical;
  }

  private async transition(task: StoredTask, status: TaskStatus, changes: Partial<StoredTask> = {}): Promise<StoredTask> {
    assertTaskTransition(task.status, status);
    const updated = { ...task, ...changes, status, updatedAt: now() };
    await this.dependencies.taskStore.save(updated);
    return updated;
  }

  private async cancelled(task: StoredTask, summary: string): Promise<StoredTask> {
    return this.completeTask(task, "cancelled", { errorCode: "cancelled", summary, exitCode: null });
  }

  private async completeTask(
    task: StoredTask,
    status: TerminalStatus,
    result: CompletionFields,
    evidence: CompletionEvidence = {},
  ): Promise<StoredTask> {
    const finishedAt = now();
    const reportPath = path.join(this.dependencies.config.dataDirectory, "reports", `${task.taskId}.json`);
    const report = await this.buildReport(task, status, result, evidence, finishedAt);
    try {
      await this.dependencies.reportStore.save(task.taskId, parseTaskReport(report));
    } catch {
      const failed = {
        ...task,
        status: "failed" as const,
        errorCode: "report_write_failed",
        summary: "Final report could not be written atomically.",
        exitCode: result.exitCode,
        finishedAt,
        reportPath,
        updatedAt: now(),
      };
      assertTaskTransition(task.status, "failed");
      await this.dependencies.taskStore.save(failed);
      return failed;
    }
    return this.transition(task, status, {
      summary: result.summary,
      exitCode: result.exitCode,
      errorCode: result.errorCode,
      finishedAt,
      reportPath,
      ...(result.killStatus === undefined ? {} : { killStatus: result.killStatus }),
      ...(result.reviewVerdict === undefined ? {} : { reviewVerdict: result.reviewVerdict }),
    });
  }

  private async buildReport(
    task: StoredTask,
    status: TerminalStatus,
    result: CompletionFields,
    evidence: CompletionEvidence,
    finishedAt: string,
  ): Promise<TaskReport> {
    let headAfter: string | null = null;
    if (task.worktreePath !== undefined) {
      try { headAfter = await this.dependencies.git.currentHead(task.worktreePath); } catch { headAfter = null; }
    }
    const review = evidence.review;
    return {
      taskId: task.taskId,
      agent: task.agent,
      role: task.role,
      status,
      agentExecution: {
        exitCode: result.exitCode ?? null,
        startedAt: task.startedAt ?? task.createdAt,
        finishedAt: task.agentFinishedAt ?? finishedAt,
        stdoutLogFile: task.stdoutLog ?? "",
        stderrLogFile: task.stderrLog ?? "",
        summary: (result.summary ?? "").slice(0, this.dependencies.config.maxReportSummaryLength),
      },
      repository: {
        sourcePath: task.workspace,
        repositoryRoot: task.repositoryRoot ?? task.workspace,
        headBefore: task.baseCommit ?? null,
        headAfter,
        worktreePath: task.worktreePath ?? null,
        branch: task.worktreeBranch ?? null,
      },
      changes: {
        changedFiles: evidence.changes ?? [],
        diffStat: evidence.diffStat ?? "",
        hasCodeChanges: (evidence.changes?.length ?? 0) > 0,
        forbiddenFiles: evidence.forbiddenFiles ?? [],
      },
      validation: evidence.validation ?? emptyValidation,
      review: {
        verdict: review?.verdict ?? null,
        blockingIssues: review?.blockingIssues ?? [],
        nonBlockingIssues: review?.nonBlockingIssues ?? [],
        limitations: review?.limitations ?? [],
        checkedFiles: review?.checkedFiles ?? [],
        evidenceFiles: review?.evidenceFiles ?? [],
      },
      usage: evidence.result?.usage ?? { inputTokens: null, cachedInputTokens: null, outputTokens: null, estimatedCost: null },
      error: { code: result.errorCode ?? null, message: status === "succeeded" ? null : result.summary ?? null },
      createdAt: task.createdAt,
      finishedAt,
    };
  }

  private async requireTask(taskId: string): Promise<StoredTask> {
    const task = await this.dependencies.taskStore.get(taskId);
    if (task === undefined) throw new Error(`task not found: ${taskId}`);
    return task;
  }
}
