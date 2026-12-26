import path from "node:path";
import { pathToFileURL } from "node:url";
import { mkdir } from "node:fs/promises";

import Fastify, { type FastifyInstance } from "fastify";

import { AgentRegistry } from "./agents/registry.js";
import { ClaudeAdapter } from "./agents/claude.adapter.js";
import { discoverAgentExecutables } from "./agents/cli-discovery.js";
import { CodexAdapter } from "./agents/codex.adapter.js";
import { registerHealthRoutes, type HealthChecks } from "./api/health.routes.js";
import { registerTaskRoutes } from "./api/tasks.routes.js";
import { loadBridgeConfig } from "./config/loader.js";
import type { BridgeConfig } from "./config/schema.js";
import { ConcurrencyLock } from "./execution/concurrency-lock.js";
import { ProcessRunner } from "./execution/process-runner.js";
import { GitClient } from "./git/git-client.js";
import { WorktreeManager } from "./git/worktree-manager.js";
import { PathPolicy } from "./security/path-policy.js";
import { JsonFileStore } from "./storage/json-file-store.js";
import { TaskManager } from "./tasks/task-manager.js";
import { TaskRunner } from "./tasks/task-runner.js";
import { JsonFileTaskStore } from "./tasks/task-store.js";
import { ValidationRunner } from "./validation/validation-runner.js";
import type { TaskReport } from "./reports/task-report.js";

export async function createDefaultTaskManager(config: BridgeConfig): Promise<TaskManager> {
  const hooksPath = path.join(config.dataDirectory, "empty-git-hooks");
  await mkdir(hooksPath, { recursive: true });
  const git = new GitClient(
    process.platform === "win32" ? "git.exe" : "git",
    config.gitCommandTimeoutSeconds * 1_000,
    hooksPath,
  );
  const executables = await discoverAgentExecutables();
  const agents = new AgentRegistry([
    new CodexAdapter(executables.codex),
    new ClaudeAdapter(executables.claude),
  ]);
  const manager = new TaskManager({
    config,
    taskStore: new JsonFileTaskStore(config.dataDirectory),
    reportStore: new JsonFileStore<TaskReport>(path.join(config.dataDirectory, "reports")),
    pathPolicy: await PathPolicy.create(config.workspaceRoots),
    lock: new ConcurrencyLock({
      readers: config.maxParallelReadAgents,
      writers: config.maxParallelWriteAgents,
    }),
    taskRunner: new TaskRunner(agents, new ProcessRunner()),
    validationRunner: new ValidationRunner(new ProcessRunner(), config.dataDirectory),
    worktrees: new WorktreeManager(
      git,
      path.join(config.workspaceRoots[0]!, ".agent-worktrees"),
    ),
    git,
  });
  await manager.initialize();
  return manager;
}

export async function buildServer(
  config: BridgeConfig,
  manager: TaskManager,
  healthChecks?: HealthChecks,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, bodyLimit: 64 * 1024 });
  await registerHealthRoutes(app, config, manager, healthChecks);
  await registerTaskRoutes(app, manager);
  return app;
}

export async function startServer(configPath?: string): Promise<FastifyInstance> {
  const resolvedConfigPath = path.resolve(
    configPath ?? process.env.BRIDGE_CONFIG ?? path.join("config", "bridge.config.json"),
  );
  const config = await loadBridgeConfig(resolvedConfigPath);
  const manager = await createDefaultTaskManager(config);
  const app = await buildServer(config, manager);
  await app.listen({ host: config.host, port: config.port });
  return app;
}

const isEntrypoint =
  process.argv[1] !== undefined && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  startServer().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`Local Agent Orchestrator failed to start: ${message}\n`);
    process.exitCode = 1;
  });
}
