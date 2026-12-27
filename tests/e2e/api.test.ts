import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type {
  AgentAdapter,
  AgentInvocationContext,
} from "../../src/agents/adapter.js";
import { AgentRegistry } from "../../src/agents/registry.js";
import type { BridgeConfig } from "../../src/config/schema.js";
import { ConcurrencyLock } from "../../src/execution/concurrency-lock.js";
import { ProcessRunner } from "../../src/execution/process-runner.js";
import { GitClient } from "../../src/git/git-client.js";
import { WorktreeManager } from "../../src/git/worktree-manager.js";
import { PathPolicy } from "../../src/security/path-policy.js";
import { buildServer } from "../../src/server.js";
import { JsonFileStore } from "../../src/storage/json-file-store.js";
import { TaskManager } from "../../src/tasks/task-manager.js";
import { TaskRunner } from "../../src/tasks/task-runner.js";
import { JsonFileTaskStore } from "../../src/tasks/task-store.js";
import { ValidationRunner } from "../../src/validation/validation-runner.js";
import type { TaskReport } from "../../src/reports/task-report.js";

async function runGit(cwd: string, args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn("git.exe", args, { cwd, shell: false, stdio: "ignore" });
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`git exited ${code}`)),
    );
  });
}

class ApiFixtureAdapter implements AgentAdapter {
  constructor(
    readonly id: "codex" | "claude",
    readonly role: "developer" | "reviewer",
  ) {}

  createInvocation(context: AgentInvocationContext) {
    const script = [
      "let input=''",
      "process.stdin.setEncoding('utf8')",
      "process.stdin.on('data', chunk => input += chunk)",
      "process.stdin.on('end', () => {",
      "if (input.includes('FAIL')) process.exit(7)",
      "if (input.includes('HANG') || input.includes('TIMEOUT')) return setInterval(() => {}, 1000)",
      this.id === "codex"
        ? "require('node:fs').writeFileSync('api-result.txt','ok');console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'api success'}}))"
        : "console.log(JSON.stringify({result:JSON.stringify({verdict:'PASS',summary:'review success',blockingIssues:[],nonBlockingIssues:[],checkedFiles:['api-result.txt'],evidenceFiles:[],limitations:[]})}))",
      "})",
    ].join(";");
    return {
      command: process.execPath,
      args: ["-e", script],
      cwd: context.workspace,
      stdin: context.prompt,
    };
  }
}

async function waitForStatus(
  app: FastifyInstance,
  taskId: string,
  terminalStatuses = ["succeeded", "verification_failed", "review_failed", "inconclusive", "failed", "cancelled", "timeout", "requires_approval"],
) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const response = await app.inject({ method: "GET", url: `/v1/tasks/${taskId}` });
    const body = response.json<Record<string, unknown>>();
    if (terminalStatuses.includes(String(body.status))) return body;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`task ${taskId} did not reach a terminal state`);
}

describe("HTTP API end-to-end", () => {
  let root: string;
  let repository: string;
  let app: FastifyInstance;
  let manager: TaskManager;
  let config: BridgeConfig;

  beforeEach(async () => {
    root = await mkdtemp(path.join(await realpath(tmpdir()), "bridge-api-"));
    repository = path.join(root, "fixture-repo");
    const dataDirectory = path.join(root, "data");
    await mkdir(repository);
    await runGit(repository, ["init", "-b", "main"]);
    await runGit(repository, ["config", "user.name", "Bridge Test"]);
    await runGit(repository, ["config", "user.email", "bridge@example.test"]);
    await writeFile(path.join(repository, "README.md"), "fixture\n", "utf8");
    await runGit(repository, ["add", "README.md"]);
    await runGit(repository, ["commit", "-m", "fixture"]);
    config = {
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
      defaultTimeoutSeconds: 0.2,
      maxTimeoutSeconds: 1800,
      allowGitCommit: true,
      allowGitPush: false,
      allowForceReset: false,
      allowSecretFileModification: false,
      repositoryProfiles: {
        fixture: {
          repositoryPath: repository,
          validationCommands: [{ id: "fixture", command: process.execPath, args: ["-e", "process.exit(require('node:fs').existsSync('api-result.txt')?0:1)"], timeoutSeconds: 10 }],
        },
      },
      agentEnvironmentAllowlist: { codex: [], claude: [] },
      maxPromptBytes: 65_536,
      maxAgentOutputBytes: 10_485_760,
      maxLogBytes: 52_428_800,
      maxReportSummaryLength: 4_000,
      gitCommandTimeoutSeconds: 30,
    };
    const git = new GitClient();
    manager = new TaskManager({
      config,
      taskStore: new JsonFileTaskStore(dataDirectory),
      reportStore: new JsonFileStore<TaskReport>(path.join(dataDirectory, "reports")),
      pathPolicy: await PathPolicy.create(config.workspaceRoots),
      lock: new ConcurrencyLock({ readers: 2, writers: 1 }),
      taskRunner: new TaskRunner(
        new AgentRegistry([
          new ApiFixtureAdapter("codex", "developer"),
          new ApiFixtureAdapter("claude", "reviewer"),
        ]),
        new ProcessRunner(),
      ),
      validationRunner: new ValidationRunner(new ProcessRunner(), dataDirectory),
      worktrees: new WorktreeManager(git, path.join(root, ".agent-worktrees")),
      git,
    });
    await manager.initialize();
    app = await buildServer(config, manager, {
      storage: async () => true,
      git: async () => true,
      codex: async () => true,
      claude: async () => true,
    });
  });

  afterEach(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });

  async function createTask(prompt: string, extras: Record<string, unknown> = {}) {
    const promptFile = path.join(repository, `${Date.now()}-${Math.random()}.md`);
    await writeFile(promptFile, prompt, "utf8");
    return app.inject({
      method: "POST",
      url: "/v1/tasks",
      payload: {
        agent: "codex",
        role: "developer",
        workspace: repository,
        promptFile,
        ...extras,
      },
    });
  }

  it("exposes only loopback health metadata and rejects policy overrides", async () => {
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.json()).toMatchObject({
      status: "ok",
      components: { storage: "ok", git: "ok", codex: "ok", claude: "ok", scheduler: "ok" },
      scheduler: { activeReaders: 0, activeWriters: 0 },
    });

    const rejected = await createTask("SUCCESS", { allowGitPush: true });
    expect(rejected.statusCode).toBe(400);
    expect(rejected.json()).toMatchObject({ error: "invalid_request" });
  });

  it("persists and reports a successful task", async () => {
    const response = await createTask("SUCCESS");
    expect(response.statusCode).toBe(202);
    const terminal = await waitForStatus(app, response.json().taskId);
    expect(terminal).toMatchObject({
      status: "succeeded",
      summary: "api success",
      validationSummary: { passed: 1, failed: 0, notRun: 0 },
      reviewVerdict: null,
    });
    expect(terminal.reportFile).toMatch(/reports/);
    expect(terminal).not.toHaveProperty("stdoutLog");
  });

  it("reports degraded health when a required component is unavailable", async () => {
    await app.close();
    app = await buildServer(config, manager, {
      storage: async () => true,
      git: async () => true,
      codex: async () => false,
      claude: async () => true,
    });
    const health = await app.inject({ method: "GET", url: "/health" });
    expect(health.json()).toMatchObject({ status: "degraded", components: { codex: "degraded" } });
  });

  it("deduplicates repeated idempotency keys without starting another task", async () => {
    const first = await createTask("SUCCESS", { idempotencyKey: "n8n-execution-1" });
    const second = await createTask("SUCCESS", { idempotencyKey: "n8n-execution-1" });
    expect(second.json().taskId).toBe(first.json().taskId);
    await expect(waitForStatus(app, first.json().taskId)).resolves.toMatchObject({ status: "succeeded" });
  });

  it("rejects a reviewer request without a valid source task", async () => {
    const promptFile = path.join(repository, "review.md");
    await writeFile(promptFile, "Review", "utf8");
    const response = await app.inject({
      method: "POST",
      url: "/v1/tasks",
      payload: { agent: "claude", role: "reviewer", workspace: repository, promptFile, sourceTaskId: "missing" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("reports failed, cancelled and timed-out tasks", async () => {
    const failed = await createTask("FAIL");
    expect(await waitForStatus(app, failed.json().taskId)).toMatchObject({ status: "failed" });

    const hanging = await createTask("HANG", { timeoutSeconds: 10 });
    const hangingId = hanging.json().taskId as string;
    const cancel = await app.inject({
      method: "POST",
      url: `/v1/tasks/${hangingId}/cancel`,
    });
    expect(cancel.statusCode).toBe(202);
    expect(await waitForStatus(app, hangingId)).toMatchObject({ status: "cancelled" });

    const timedOut = await createTask("TIMEOUT");
    expect(await waitForStatus(app, timedOut.json().taskId)).toMatchObject({ status: "timeout" });
  });

  it("rejects workspaces outside the whitelist and returns 404 for unknown tasks", async () => {
    const outside = await mkdtemp(path.join(tmpdir(), "bridge-outside-"));
    try {
      const promptFile = path.join(outside, "task.md");
      await writeFile(promptFile, "SUCCESS", "utf8");
      const rejected = await app.inject({
        method: "POST",
        url: "/v1/tasks",
        payload: {
          agent: "codex",
          role: "developer",
          workspace: outside,
          promptFile,
        },
      });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json()).toMatchObject({ error: "invalid_request" });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }

    const missing = await app.inject({ method: "GET", url: "/v1/tasks/missing" });
    expect(missing.statusCode).toBe(404);
  });

  it("serializes concurrent developer tasks, including single-file HTML work", async () => {
    const first = await createTask("HANG while editing index.html", { timeoutSeconds: 10 });
    const firstId = first.json().taskId as string;
    const runningDeadline = Date.now() + 5_000;
    while (Date.now() < runningDeadline) {
      const current = await app.inject({ method: "GET", url: `/v1/tasks/${firstId}` });
      if (current.json().status === "running") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const second = await createTask("HANG while editing index.html", { timeoutSeconds: 10 });
    const secondId = second.json().taskId as string;
    let secondStatus = "";
    const waitingDeadline = Date.now() + 5_000;
    while (Date.now() < waitingDeadline) {
      const current = await app.inject({ method: "GET", url: `/v1/tasks/${secondId}` });
      secondStatus = current.json().status as string;
      if (secondStatus === "waiting_for_lock") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(secondStatus).toBe("waiting_for_lock");

    await app.inject({ method: "POST", url: `/v1/tasks/${secondId}/cancel` });
    await app.inject({ method: "POST", url: `/v1/tasks/${firstId}/cancel` });
    expect(await waitForStatus(app, secondId)).toMatchObject({ status: "cancelled" });
    expect(await waitForStatus(app, firstId)).toMatchObject({ status: "cancelled" });
  });
});
