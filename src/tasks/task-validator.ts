import { z } from "zod";

import type { AgentId, AgentRole } from "./types.js";

const taskRequestSchema = z
  .object({
    agent: z.enum(["codex", "claude"]),
    role: z.enum(["developer", "reviewer"]),
    workspace: z.string().min(1),
    promptFile: z.string().min(1),
    timeoutSeconds: z.number().int().min(10).optional(),
    useWorktree: z.boolean().optional(),
    sourceTaskId: z.string().min(1).optional(),
    idempotencyKey: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/).optional(),
  })
  .strict()
  .superRefine((request, context) => {
    if (request.role === "developer" && request.agent !== "codex") {
      context.addIssue({
        code: "custom",
        message: "developer role requires Codex",
      });
    }
    if (request.role === "reviewer" && request.agent !== "claude") {
      context.addIssue({
        code: "custom",
        message: "reviewer role requires Claude Code",
      });
    }
    if (request.role === "developer" && request.useWorktree === false) {
      context.addIssue({
        code: "custom",
        message: "developer tasks must use a worktree",
      });
    }
    if (request.role === "reviewer" && request.useWorktree === true) {
      context.addIssue({
        code: "custom",
        message: "reviewer tasks are read-only and cannot create a worktree",
      });
    }
    if (request.role === "reviewer" && request.sourceTaskId === undefined) {
      context.addIssue({
        code: "custom",
        message: "reviewer tasks require sourceTaskId",
      });
    }
    if (request.role === "developer" && request.sourceTaskId !== undefined) {
      context.addIssue({
        code: "custom",
        message: "sourceTaskId is only supported for reviewer tasks",
      });
    }
  });

export interface TaskRequestLimits {
  defaultTimeoutSeconds: number;
  maxTimeoutSeconds: number;
}

export interface NormalizedTaskRequest {
  agent: AgentId;
  role: AgentRole;
  workspace: string;
  promptFile: string;
  timeoutSeconds: number;
  useWorktree: boolean;
  sourceTaskId?: string;
  idempotencyKey?: string;
}

export function parseTaskRequest(
  input: unknown,
  limits: TaskRequestLimits,
): NormalizedTaskRequest {
  const request = taskRequestSchema.parse(input);
  const timeoutSeconds = request.timeoutSeconds ?? limits.defaultTimeoutSeconds;
  if (timeoutSeconds > limits.maxTimeoutSeconds) {
    throw new z.ZodError([
      {
        code: "too_big",
        origin: "number",
        maximum: limits.maxTimeoutSeconds,
        inclusive: true,
        path: ["timeoutSeconds"],
        message: `timeoutSeconds must be at most ${limits.maxTimeoutSeconds}`,
      },
    ]);
  }

  return {
    agent: request.agent,
    role: request.role,
    workspace: request.workspace,
    promptFile: request.promptFile,
    timeoutSeconds,
    useWorktree: request.role === "developer",
    ...(request.sourceTaskId === undefined
      ? {}
      : { sourceTaskId: request.sourceTaskId }),
    ...(request.idempotencyKey === undefined
      ? {}
      : { idempotencyKey: request.idempotencyKey }),
  };
}
