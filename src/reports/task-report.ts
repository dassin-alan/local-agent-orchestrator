import { z } from "zod";

import { validationResultSchema } from "../validation/validation-runner.js";

const issueSchema = z.object({
  code: z.string(),
  file: z.string().nullable(),
  line: z.number().int().positive().nullable(),
  message: z.string(),
  evidence: z.string(),
}).strict();

export const taskReportSchema = z.object({
  taskId: z.string().uuid(),
  agent: z.enum(["codex", "claude"]),
  role: z.enum(["developer", "reviewer"]),
  status: z.string().min(1),
  agentExecution: z.object({
    exitCode: z.number().int().nullable(),
    startedAt: z.string().datetime(),
    finishedAt: z.string().datetime(),
    stdoutLogFile: z.string(),
    stderrLogFile: z.string(),
    summary: z.string(),
  }).strict(),
  repository: z.object({
    sourcePath: z.string(),
    repositoryRoot: z.string(),
    headBefore: z.string().nullable(),
    headAfter: z.string().nullable(),
    worktreePath: z.string().nullable(),
    branch: z.string().nullable(),
  }).strict(),
  changes: z.object({
    changedFiles: z.array(z.object({
      path: z.string(),
      status: z.enum(["added", "modified", "deleted", "renamed"]),
      oldPath: z.string().optional(),
    }).strict()),
    diffStat: z.string(),
    hasCodeChanges: z.boolean(),
    forbiddenFiles: z.array(z.string()),
  }).strict(),
  validation: validationResultSchema,
  review: z.object({
    verdict: z.enum(["PASS", "FAIL", "INCONCLUSIVE"]).nullable(),
    blockingIssues: z.array(issueSchema),
    nonBlockingIssues: z.array(issueSchema),
    limitations: z.array(z.string()),
    checkedFiles: z.array(z.string()),
    evidenceFiles: z.array(z.string()),
  }).strict(),
  usage: z.object({
    inputTokens: z.number().int().nonnegative().nullable(),
    cachedInputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
    estimatedCost: z.number().nonnegative().nullable(),
  }).strict(),
  error: z.object({ code: z.string().nullable(), message: z.string().nullable() }).strict(),
  createdAt: z.string().datetime(),
  finishedAt: z.string().datetime(),
}).strict();

export type TaskReport = z.infer<typeof taskReportSchema>;

export function parseTaskReport(value: unknown): TaskReport {
  return taskReportSchema.parse(value);
}
