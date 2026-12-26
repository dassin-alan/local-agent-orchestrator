import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { loadBridgeConfig } from "../../src/config/loader.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("loadBridgeConfig", () => {
  it("loads strict JSON and resolves relative data paths from the config file", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "bridge-config-"));
    temporaryDirectories.push(directory);
    const configPath = path.join(directory, "bridge.config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        host: "127.0.0.1",
        port: 8787,
        workspaceRoots: [directory],
        dataDirectory: "../bridge-data",
        automaticWriteInApprovedTask: true,
        requireHumanApprovalBeforeEveryWrite: false,
        requireHumanApprovalForHighRiskOperations: true,
        maxParallelReadAgents: 2,
        maxParallelWriteAgents: 1,
        maxRepairRounds: 2,
        defaultTimeoutSeconds: 600,
        maxTimeoutSeconds: 1800,
        allowGitCommit: true,
        allowGitPush: false,
        allowForceReset: false,
        allowSecretFileModification: false,
        repositoryProfiles: {
          fixture: {
            repositoryPath: "../fixture-repo",
            validationCommands: [{ id: "tests", command: "node.exe", args: ["--version"], timeoutSeconds: 10 }],
          },
        },
      }),
      "utf8",
    );

    const config = await loadBridgeConfig(configPath);

    expect(config.dataDirectory).toBe(path.resolve(directory, "../bridge-data"));
    expect(config.repositoryProfiles.fixture?.repositoryPath).toBe(path.resolve(directory, "../fixture-repo"));
  });
});
