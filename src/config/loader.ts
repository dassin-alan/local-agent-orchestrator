import { readFile } from "node:fs/promises";
import path from "node:path";

import { type BridgeConfig, parseBridgeConfig } from "./schema.js";

export async function loadBridgeConfig(configPath: string): Promise<BridgeConfig> {
  const absoluteConfigPath = path.resolve(configPath);
  const configDirectory = path.dirname(absoluteConfigPath);
  const source = await readFile(absoluteConfigPath, "utf8");
  const parsed: unknown = JSON.parse(source);
  const config = parseBridgeConfig(parsed);

  return {
    ...config,
    workspaceRoots: config.workspaceRoots.map((root) =>
      path.resolve(configDirectory, root),
    ),
    dataDirectory: path.resolve(configDirectory, config.dataDirectory),
    repositoryProfiles: Object.fromEntries(
      Object.entries(config.repositoryProfiles).map(([name, profile]) => [name, {
        ...profile,
        repositoryPath: path.resolve(configDirectory, profile.repositoryPath),
      }]),
    ),
  };
}
