import { spawn } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FastifyInstance } from "fastify";

import { discoverAgentExecutables } from "../agents/cli-discovery.js";
import type { BridgeConfig } from "../config/schema.js";
import type { TaskManager } from "../tasks/task-manager.js";

export interface HealthChecks {
  storage: () => Promise<boolean>;
  git: () => Promise<boolean>;
  codex: () => Promise<boolean>;
  claude: () => Promise<boolean>;
}

async function commandAvailable(command: string, args: readonly string[]): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const child = spawn(command, [...args], {
      shell: false,
      windowsHide: true,
      stdio: "ignore",
      env: {
        PATH: process.env.PATH,
        PATHEXT: process.env.PATHEXT,
        SYSTEMROOT: process.env.SYSTEMROOT,
        WINDIR: process.env.WINDIR,
        COMSPEC: process.env.COMSPEC,
        USERPROFILE: process.env.USERPROFILE,
        APPDATA: process.env.APPDATA,
        LOCALAPPDATA: process.env.LOCALAPPDATA,
      },
    });
    const timeout = setTimeout(() => { child.kill(); resolve(false); }, 3_000);
    child.once("error", () => { clearTimeout(timeout); resolve(false); });
    child.once("close", (code) => { clearTimeout(timeout); resolve(code === 0); });
  });
}

function defaultChecks(config: BridgeConfig): HealthChecks {
  let executables: Awaited<ReturnType<typeof discoverAgentExecutables>> | undefined;
  const agents = async () => executables ??= await discoverAgentExecutables();
  return {
    storage: async () => {
      const probe = path.join(config.dataDirectory, `.health-${process.pid}.tmp`);
      try {
        await mkdir(config.dataDirectory, { recursive: true });
        await writeFile(probe, "ok", "utf8");
        await rm(probe, { force: true });
        return true;
      } catch { return false; }
    },
    git: () => commandAvailable(process.platform === "win32" ? "git.exe" : "git", ["--version"]),
    codex: async () => commandAvailable((await agents()).codex, ["--version"]),
    claude: async () => commandAvailable((await agents()).claude, ["--version"]),
  };
}

export async function registerHealthRoutes(
  app: FastifyInstance,
  config: BridgeConfig,
  manager: TaskManager,
  checks: HealthChecks = defaultChecks(config),
): Promise<void> {
  app.get("/health", async () => {
    const [storage, git, codex, claude] = await Promise.all([
      checks.storage(), checks.git(), checks.codex(), checks.claude(),
    ]);
    return {
      status: storage && git && codex && claude ? "ok" : "degraded",
      components: {
        storage: storage ? "ok" : "degraded",
        git: git ? "ok" : "degraded",
        codex: codex ? "ok" : "degraded",
        claude: claude ? "ok" : "degraded",
        scheduler: "ok",
      },
      scheduler: manager.schedulerSnapshot(),
    };
  });
}
