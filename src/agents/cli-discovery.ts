import { realpath, stat } from "node:fs/promises";
import path from "node:path";

async function firstExistingFile(candidates: readonly string[]): Promise<string | undefined> {
  for (const candidate of candidates) {
    if (candidate.length === 0 || !path.isAbsolute(candidate)) continue;
    try {
      const canonical = await realpath(candidate);
      if ((await stat(canonical)).isFile()) return canonical;
    } catch {
      // Try the next known installation location.
    }
  }
  return undefined;
}

export interface AgentExecutables {
  codex: string;
  claude: string;
}

export async function discoverAgentExecutables(
  environment: NodeJS.ProcessEnv = process.env,
): Promise<AgentExecutables> {
  if (process.platform !== "win32") {
    return {
      codex: environment.LOCAL_AGENT_CODEX_EXECUTABLE || "codex",
      claude: environment.LOCAL_AGENT_CLAUDE_EXECUTABLE || "claude",
    };
  }

  const appData = environment.APPDATA ?? "";
  const userProfile = environment.USERPROFILE ?? "";
  const codex = await firstExistingFile([
    environment.LOCAL_AGENT_CODEX_EXECUTABLE ?? "",
    path.join(
      appData,
      "npm",
      "node_modules",
      "@openai",
      "codex",
      "node_modules",
      "@openai",
      "codex-win32-x64",
      "vendor",
      "x86_64-pc-windows-msvc",
      "bin",
      "codex.exe",
    ),
  ]);
  const claude = await firstExistingFile([
    environment.LOCAL_AGENT_CLAUDE_EXECUTABLE ?? "",
    path.join(userProfile, ".local", "bin", "claude.exe"),
  ]);

  return {
    codex: codex ?? "codex.exe",
    claude: claude ?? "claude.exe",
  };
}
