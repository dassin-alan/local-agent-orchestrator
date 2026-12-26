import { z } from "zod";

const loopbackHostSchema = z.string().refine(
  (value) => value === "127.0.0.1",
  "host must be exactly 127.0.0.1",
);

const SAFE_TEMPLATE_VARIABLES = new Set(["SOURCE_REPO", "WORKTREE", "TASK_ID"]);

function hasOnlySafeTemplates(value: string): boolean {
  for (const match of value.matchAll(/\$\{([^}]+)\}/g)) {
    if (!SAFE_TEMPLATE_VARIABLES.has(match[1]!)) return false;
  }
  return !value.replace(/\$\{(?:SOURCE_REPO|WORKTREE|TASK_ID)\}/g, "").includes("${");
}

const templateStringSchema = z.string().min(1).refine(
  hasOnlySafeTemplates,
  "template may reference only SOURCE_REPO, WORKTREE and TASK_ID",
);

export const validationCommandConfigSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9._-]+$/).max(64),
  command: templateStringSchema,
  args: z.array(templateStringSchema).max(64),
  cwd: templateStringSchema.optional(),
  timeoutSeconds: z.number().positive().max(1800),
}).strict();

export type ValidationCommandConfig = z.infer<typeof validationCommandConfigSchema>;

export const bridgeConfigSchema = z
  .object({
    host: loopbackHostSchema,
    port: z.literal(8787),
    workspaceRoots: z.array(z.string().min(1)).min(1),
    dataDirectory: z.string().min(1),
    automaticWriteInApprovedTask: z.literal(true),
    requireHumanApprovalBeforeEveryWrite: z.literal(false),
    requireHumanApprovalForHighRiskOperations: z.literal(true),
    maxParallelReadAgents: z.literal(2),
    maxParallelWriteAgents: z.literal(1),
    maxRepairRounds: z.literal(2),
    defaultTimeoutSeconds: z.number().int().min(10).max(1800),
    maxTimeoutSeconds: z.literal(1800),
    allowGitCommit: z.boolean(),
    allowGitPush: z.literal(false),
    allowForceReset: z.literal(false),
    allowSecretFileModification: z.literal(false),
    repositoryProfiles: z.record(z.string(), z.object({
      repositoryPath: z.string().min(1),
      validationCommands: z.array(validationCommandConfigSchema).min(1).max(16),
    }).strict()).default({}),
    agentEnvironmentAllowlist: z.object({
      codex: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
      claude: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
    }).strict().default({ codex: [], claude: [] }),
    maxPromptBytes: z.number().int().min(1024).max(1024 * 1024).default(65_536),
    maxAgentOutputBytes: z.number().int().min(1024).max(100 * 1024 * 1024).default(10_485_760),
    maxLogBytes: z.number().int().min(1024).max(500 * 1024 * 1024).default(52_428_800),
    maxReportSummaryLength: z.number().int().min(100).max(20_000).default(4_000),
    gitCommandTimeoutSeconds: z.number().positive().max(300).default(30),
  })
  .strict();

export type BridgeConfig = z.infer<typeof bridgeConfigSchema>;

export function parseBridgeConfig(value: unknown): BridgeConfig {
  return bridgeConfigSchema.parse(value);
}
