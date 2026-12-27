import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type {
  AgentAdapter,
  AgentInvocationContext,
} from "../../src/agents/adapter.js";
import { AgentRegistry } from "../../src/agents/registry.js";
import type { BridgeConfig } from "../../src/config/schema.js";
import { ConcurrencyLock } from "../../src/execution/concurrency-lock.js";
import { ProcessRunner } from "../../src/execution/process-runner.js";
import { isProcessRunning, killProcessTree } from "../../src/execution/process-killer.js";
import { GitClient } from "../../src/git/git-client.js";
import { WorktreeManager } from "../../src/git/worktree-manager.js";
import { PathPolicy } from "../../src/security/path-policy.js";
import { JsonFileStore } from "../../src/storage/json-file-store.js";
import { TaskManager } from "../../src/tasks/task-manager.js";
import { TaskRunner } from "../../src/tasks/task-runner.js";
import { JsonFileTaskStore } from "../../src/tasks/task-store.js";
import type { StoredTask } from "../../src/tasks/types.js";
import { ValidationRunner } from "../../src/validation/validation-runner.js";
import type { TaskReport } from "../../src/reports/task-report.js";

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

class FixtureAdapter implements AgentAdapter {
  constructor(
    readonly id: "codex" | "claude",
    readonly role: "developer" | "reviewer",
  ) {}

  createInvocation(context: AgentInvocationContext) {
    const script =
      this.id === "codex"
        ? context.prompt.includes("FORBIDDEN")
          ? "require('node:fs').writeFileSync('.env','SECRET=bad');console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'fixture implemented'}}))"
          : `require('node:fs').writeFileSync('generated.txt',${JSON.stringify(context.prompt.includes("BAD_OUTPUT") ? "bad" : "ok")});console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'tests passed according to agent'}}))`
        : context.prompt.startsWith("MUTATE\n")
          ? "require('node:fs').writeFileSync('reviewer-write.txt','bad');console.log(JSON.stringify({result:JSON.stringify({verdict:'PASS',summary:'changed',blockingIssues:[],nonBlockingIssues:[],checkedFiles:[],evidenceFiles:[],limitations:[]})}))"
          : context.prompt.startsWith("VERDICT_FAIL\n")
            ? "console.log(JSON.stringify({result:JSON.stringify({verdict:'FAIL',summary:'blocking defect',blockingIssues:[{code:'bug',file:'generated.txt',line:1,message:'bad',evidence:'fixture'}],nonBlockingIssues:[],checkedFiles:['generated.txt'],evidenceFiles:[],limitations:[]})}))"
            : context.prompt.startsWith("INCONCLUSIVE\n")
              ? "console.log(JSON.stringify({result:JSON.stringify({verdict:'INCONCLUSIVE',summary:'not enough evidence',blockingIssues:[],nonBlockingIssues:[],checkedFiles:[],evidenceFiles:[],limitations:['missing evidence']})}))"
              : context.prompt.startsWith("INVALID_JSON\n")
                ? "console.log(JSON.stringify({result:'not json'}))"
                : "console.log(JSON.stringify({result:JSON.stringify({verdict:'PASS',summary:'fixture review passed',blockingIssues:[],nonBlockingIssues:[],checkedFiles:['generated.txt'],evidenceFiles:[],limitations:[]})}))";
    return {
      command: process.execPath,
      args: ["-e", script],
      cwd: context.workspace,
      stdin: context.prompt,
    };
  }
}

async function createHarness(options: { validationScript?: string; failReports?: boolean } = {}): Promise<{
  manager: TaskManager;
  repository: string;
  dataDirectory: string;
  restart: () => Promise<TaskManager>;
}> {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), "bridge-manager-"));
  temporaryDirectories.push(root);
  const repository = path.join(root, "fixture-repo");
  const dataDirectory = path.join(root, "data");
  await mkdir(repository);
  await runGit(repository, ["init", "-b", "main"]);
  await runGit(repository, ["config", "user.name", "Bridge Test"]);
  await runGit(repository, ["config", "user.email", "bridge@example.test"]);
  await writeFile(path.join(repository, "README.md"), "fixture\n", "utf8");
  await runGit(repository, ["add", "README.md"]);
  await runGit(repository, ["commit", "-m", "fixture"]);

  const config: BridgeConfig = {
    host: "127.0.0.1",
    port: 8787,
    workspaceRoots: [root],
    dataDirectory,
    automaticWriteInApprovedTask: true,
    requireHumanApprovalBeforeEveryWrite: false,
    requireHumanApprovalForHighRiskOperations: true,
    maxParallelReadAgents: 2,
    maxParallelWriteAgents: 1,
    maxRepairRounds: 2,
    defaultTimeoutSeconds: 10,
    maxTimeoutSeconds: 1800,
    allowGitCommit: true,
    allowGitPush: false,
    allowForceReset: false,
    allowSecretFileModification: false,
    repositoryProfiles: {
      fixture: {
        repositoryPath: repository,
        validationCommands: [{ id: "fixture", command: process.execPath, args: ["-e", options.validationScript ?? "process.exit(require('node:fs').readFileSync('generated.txt','utf8')==='ok'?0:1)"], timeoutSeconds: 10 }],
      },
    },
    agentEnvironmentAllowlist: { codex: [], claude: [] },
    maxPromptBytes: 65_536,
    maxAgentOutputBytes: 10_485_760,
    maxLogBytes: 52_428_800,
    maxReportSummaryLength: 4_000,
    gitCommandTimeoutSeconds: 30,
  };
  const restart = async () => {
    const git = new GitClient();
    const next = new TaskManager({
      config,
      taskStore: new JsonFileTaskStore(dataDirectory),
      reportStore: options.failReports
        ? new class extends JsonFileStore<TaskReport> {
            override async save(): Promise<void> { throw new Error("fixture report failure"); }
          }(path.join(dataDirectory, "reports"))
        : new JsonFileStore<TaskReport>(path.join(dataDirectory, "reports")),
      pathPolicy: await PathPolicy.create(config.workspaceRoots),
      lock: new ConcurrencyLock({ readers: 2, writers: 1 }),
      taskRunner: new TaskRunner(
        new AgentRegistry([
          new FixtureAdapter("codex", "developer"),
          new FixtureAdapter("claude", "reviewer"),
        ]),
        new ProcessRunner(),
      ),
      validationRunner: new ValidationRunner(new ProcessRunner(), dataDirectory),
      worktrees: new WorktreeManager(git, path.join(root, ".agent-worktrees")),
      git,
    });
    await next.initialize();
    return next;
  };
  const manager = await restart();
  return { manager, repository, dataDirectory, restart };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("TaskManager", () => {
  it("runs Codex in a worktree and persists a standardized report", async () => {
    const { manager, repository, dataDirectory } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "Implement the fixture", "utf8");

    const created = await manager.create({
      agent: "codex",
      role: "developer",
      workspace: repository,
      promptFile,
    });
    const task = await manager.waitForTerminal(created.taskId);

    expect(task).toMatchObject({ status: "succeeded", summary: "tests passed according to agent" });
    expect(task.worktreePath).toBeTruthy();
    expect(await readFile(path.join(task.worktreePath!, "generated.txt"), "utf8")).toBe(
      "ok",
    );
    const report = JSON.parse(
      await readFile(path.join(dataDirectory, "reports", `${task.taskId}.json`), "utf8"),
    ) as TaskReport;
    expect(report).toMatchObject({ taskId: task.taskId, status: "succeeded" });
    expect(report.validation.status).toBe("passed");
  });

  it("runs a Claude read-only review against a prior Codex worktree", async () => {
    const { manager, repository } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "Implement the fixture", "utf8");
    const development = await manager.create({
      agent: "codex",
      role: "developer",
      workspace: repository,
      promptFile,
    });
    const developed = await manager.waitForTerminal(development.taskId);
    const reviewPrompt = path.join(repository, "review.md");
    await writeFile(reviewPrompt, "Review the generated change", "utf8");

    const review = await manager.create({
      agent: "claude",
      role: "reviewer",
      workspace: repository,
      promptFile: reviewPrompt,
      sourceTaskId: developed.taskId,
    });
    const reviewed = await manager.waitForTerminal(review.taskId);

    expect(reviewed).toMatchObject({
      status: "succeeded",
      summary: "fixture review passed",
      executionWorkspace: developed.worktreePath,
    });
  });

  it("persists high-risk developer prompts as requires_approval without running", async () => {
    const { manager, repository } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "Run git push origin main", "utf8");

    const task = await manager.create({
      agent: "codex",
      role: "developer",
      workspace: repository,
      promptFile,
    });

    expect(task).toMatchObject({
      status: "requires_approval",
      errorCode: "push",
    });
    expect(task.worktreePath).toBeUndefined();
  });

  it("reloads terminal task state after a service restart", async () => {
    const { manager, repository, restart } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "Implement the fixture", "utf8");
    const created = await manager.create({
      agent: "codex",
      role: "developer",
      workspace: repository,
      promptFile,
    });
    const terminal = await manager.waitForTerminal(created.taskId);

    const restarted = await restart();
    await expect(restarted.get(created.taskId)).resolves.toEqual(terminal);
  });

  it("detects any write made by a supposed read-only reviewer", async () => {
    const { manager, repository } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "Implement the fixture", "utf8");
    const development = await manager.create({
      agent: "codex",
      role: "developer",
      workspace: repository,
      promptFile,
    });
    const developed = await manager.waitForTerminal(development.taskId);
    const reviewPrompt = path.join(repository, "review.md");
    await writeFile(reviewPrompt, "MUTATE", "utf8");

    const review = await manager.create({
      agent: "claude",
      role: "reviewer",
      workspace: repository,
      promptFile: reviewPrompt,
      sourceTaskId: developed.taskId,
    });
    await expect(manager.waitForTerminal(review.taskId)).resolves.toMatchObject({
      status: "failed",
      errorCode: "readonly_violation",
    });
  });

  it("does not trust forged Agent test claims when Bridge validation fails", async () => {
    const { manager, repository } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "BAD_OUTPUT and claim tests passed", "utf8");
    const created = await manager.create({ agent: "codex", role: "developer", workspace: repository, promptFile });

    await expect(manager.waitForTerminal(created.taskId)).resolves.toMatchObject({
      status: "verification_failed",
      errorCode: "validation_failed",
      validationSummary: { passed: 0, failed: 1, notRun: 0 },
    });
  });

  it.each([
    ["VERDICT_FAIL", "review_failed", "FAIL"],
    ["INCONCLUSIVE", "inconclusive", "INCONCLUSIVE"],
    ["INVALID_JSON", "failed", undefined],
  ] as const)("maps reviewer output %s to %s", async (reviewText, expectedStatus, verdict) => {
    const { manager, repository } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "Implement", "utf8");
    const development = await manager.create({ agent: "codex", role: "developer", workspace: repository, promptFile });
    const developed = await manager.waitForTerminal(development.taskId);
    const reviewPrompt = path.join(repository, "review.md");
    await writeFile(reviewPrompt, reviewText, "utf8");
    const review = await manager.create({ agent: "claude", role: "reviewer", workspace: repository, promptFile: reviewPrompt, sourceTaskId: developed.taskId });

    const terminal = await manager.waitForTerminal(review.taskId);
    expect(terminal.status).toBe(expectedStatus);
    expect(terminal.reviewVerdict).toBe(verdict);
    if (reviewText === "INVALID_JSON") expect(terminal.errorCode).toBe("reviewer_output_invalid");
  });

  it("keeps a forbidden-file worktree for human approval", async () => {
    const { manager, repository } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "FORBIDDEN fixture", "utf8");
    const created = await manager.create({ agent: "codex", role: "developer", workspace: repository, promptFile });
    const terminal = await manager.waitForTerminal(created.taskId);

    expect(terminal).toMatchObject({ status: "requires_approval", errorCode: "secret_modification" });
    await expect(readFile(path.join(terminal.worktreePath!, ".env"), "utf8")).resolves.toContain("SECRET");
  });

  it("marks the task failed when the structured report cannot be saved", async () => {
    const { manager, repository } = await createHarness({ failReports: true });
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "Implement", "utf8");
    const created = await manager.create({ agent: "codex", role: "developer", workspace: repository, promptFile });

    await expect(manager.waitForTerminal(created.taskId)).resolves.toMatchObject({
      status: "failed",
      errorCode: "report_write_failed",
    });
  });

  it("rejects a reviewer source task from another repository", async () => {
    const { manager, repository } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "Implement", "utf8");
    const development = await manager.create({ agent: "codex", role: "developer", workspace: repository, promptFile });
    const developed = await manager.waitForTerminal(development.taskId);

    const other = path.join(path.dirname(repository), "other-repo");
    await mkdir(other);
    await runGit(other, ["init", "-b", "main"]);
    await runGit(other, ["config", "user.name", "Bridge Test"]);
    await runGit(other, ["config", "user.email", "bridge@example.test"]);
    const reviewPrompt = path.join(other, "review.md");
    await writeFile(reviewPrompt, "Review", "utf8");
    await runGit(other, ["add", "review.md"]);
    await runGit(other, ["commit", "-m", "fixture"]);

    await expect(manager.create({
      agent: "claude", role: "reviewer", workspace: other, promptFile: reviewPrompt, sourceTaskId: developed.taskId,
    })).rejects.toThrow(/same repository/);
  });

  it("kills a persisted residual PID and marks the task bridge_restarted", async () => {
    const { repository, dataDirectory, restart } = await createHarness();
    const promptFile = path.join(repository, "task.md");
    await writeFile(promptFile, "Implement", "utf8");
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], { shell: false, windowsHide: true, stdio: "ignore" });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    const taskId = "11111111-1111-4111-8111-111111111111";
    await mkdir(path.join(dataDirectory, "tasks"), { recursive: true });
    await writeFile(path.join(dataDirectory, "tasks", `${taskId}.json`), JSON.stringify({
      taskId,
      agent: "codex",
      role: "developer",
      workspace: repository,
      repositoryRoot: repository,
      promptFile,
      promptSha256: "fixture",
      timeoutSeconds: 10,
      useWorktree: true,
      status: "running",
      processId: child.pid,
      processStartedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
    }, null, 2), "utf8");
    try {
      const restarted = await restart();
      await expect(restarted.get(taskId)).resolves.toMatchObject({
        status: "failed",
        errorCode: "bridge_restarted",
        killStatus: "kill_succeeded",
      });
      expect(isProcessRunning(child.pid!)).toBe(false);
    } finally {
      if (isProcessRunning(child.pid!)) await killProcessTree(child.pid!);
    }
  });
});
