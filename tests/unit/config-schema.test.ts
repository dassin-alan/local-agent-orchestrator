import { describe, expect, it } from "vitest";

import { parseBridgeConfig } from "../../src/config/schema.js";

describe("bridge config schema", () => {
  it("accepts the frozen loopback-only policy", () => {
    const config = parseBridgeConfig({
      host: "127.0.0.1",
      port: 8787,
      workspaceRoots: ["C:\\Users\\ExampleUser\\projects"],
      dataDirectory: "C:\\Users\\ExampleUser\\projects\\local-agent-orchestrator\\data",
      automaticWriteInApprovedTask: true,
      requireHumanApprovalBeforeEveryWrite: false,
      requireHumanApprovalForHighRiskOperations: true,
      maxParallelReadAgents: 2,
      maxParallelWriteAgents: 1,
      maxRepairRounds: 2,
      defaultTimeoutSeconds: 900,
      maxTimeoutSeconds: 1800,
      allowGitCommit: true,
      allowGitPush: false,
      allowForceReset: false,
      allowSecretFileModification: false,
    });

    expect(config.host).toBe("127.0.0.1");
    expect(config.maxParallelWriteAgents).toBe(1);
  });

  it("rejects a non-loopback bind address", () => {
    expect(() =>
      parseBridgeConfig({
        host: "0.0.0.0",
        port: 8787,
        workspaceRoots: ["C:\\Users\\ExampleUser\\projects"],
        dataDirectory: "C:\\temp",
        automaticWriteInApprovedTask: true,
        requireHumanApprovalBeforeEveryWrite: false,
        requireHumanApprovalForHighRiskOperations: true,
        maxParallelReadAgents: 2,
        maxParallelWriteAgents: 1,
        maxRepairRounds: 2,
        defaultTimeoutSeconds: 900,
        maxTimeoutSeconds: 1800,
        allowGitCommit: true,
        allowGitPush: false,
        allowForceReset: false,
        allowSecretFileModification: false,
      }),
    ).toThrow(/127\.0\.0\.1/);
  });

  it("accepts only server-owned validation templates and applies resource defaults", () => {
    const config = parseBridgeConfig({
      host: "127.0.0.1",
      port: 8787,
      workspaceRoots: ["C:\\Users\\ExampleUser\\projects"],
      dataDirectory: "C:\\temp",
      automaticWriteInApprovedTask: true,
      requireHumanApprovalBeforeEveryWrite: false,
      requireHumanApprovalForHighRiskOperations: true,
      maxParallelReadAgents: 2,
      maxParallelWriteAgents: 1,
      maxRepairRounds: 2,
      defaultTimeoutSeconds: 900,
      maxTimeoutSeconds: 1800,
      allowGitCommit: true,
      allowGitPush: false,
      allowForceReset: false,
      allowSecretFileModification: false,
      repositoryProfiles: {
        bridge: {
          repositoryPath: "C:\\Users\\ExampleUser\\projects\\local-agent-orchestrator",
          validationCommands: [{
            id: "tests",
            command: "node.exe",
            args: ["${SOURCE_REPO}\\node_modules\\vitest\\vitest.mjs", "--root", "${WORKTREE}"],
            cwd: "${WORKTREE}",
            timeoutSeconds: 300,
          }],
        },
      },
      agentEnvironmentAllowlist: { codex: ["CODEX_HOME"], claude: ["CLAUDE_CONFIG_DIR"] },
    });

    expect(config.maxPromptBytes).toBe(65_536);
    expect(config.maxAgentOutputBytes).toBe(10_485_760);
    expect(config.repositoryProfiles.bridge?.validationCommands).toHaveLength(1);

    expect(() => parseBridgeConfig({
      ...config,
      repositoryProfiles: {
        bridge: {
          repositoryPath: config.repositoryProfiles.bridge!.repositoryPath,
          validationCommands: [{
            id: "unsafe",
            command: "node.exe",
            args: ["${HOME}"],
            timeoutSeconds: 10,
          }],
        },
      },
    })).toThrow(/template/i);
  });
});
