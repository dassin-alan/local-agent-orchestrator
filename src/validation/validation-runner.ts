import path from "node:path";
import { z } from "zod";

import type { ValidationCommandConfig } from "../config/schema.js";
import type { ProcessRunner } from "../execution/process-runner.js";

export const validationResultSchema = z.object({
  status: z.enum(["passed", "failed", "not_run"]),
  commands: z.array(z.object({
    id: z.string(),
    command: z.string(),
    args: z.array(z.string()),
    cwd: z.string(),
    startedAt: z.string().datetime(),
    finishedAt: z.string().datetime(),
    exitCode: z.number().int().nullable(),
    status: z.enum(["passed", "failed", "timeout", "cancelled"]),
    stdoutLogFile: z.string(),
    stderrLogFile: z.string(),
    summary: z.string(),
  }).strict()),
}).strict();

export type ValidationResult = z.infer<typeof validationResultSchema>;

export interface ValidationContext {
  sourceRepository: string;
  worktree: string;
  taskId: string;
  signal: AbortSignal;
}

const ALLOWED_VARIABLES = new Set(["SOURCE_REPO", "WORKTREE", "TASK_ID"]);

function interpolate(template: string, context: ValidationContext): string {
  return template.replace(/\$\{([^}]+)\}/g, (_match, name: string) => {
    if (!ALLOWED_VARIABLES.has(name)) throw new Error(`unsafe validation template variable: ${name}`);
    if (name === "SOURCE_REPO") return context.sourceRepository;
    if (name === "WORKTREE") return context.worktree;
    return context.taskId;
  });
}

export class ValidationRunner {
  constructor(
    private readonly processRunner: ProcessRunner,
    private readonly dataDirectory: string,
  ) {}

  async run(
    commands: readonly ValidationCommandConfig[],
    context: ValidationContext,
  ): Promise<ValidationResult> {
    if (commands.length === 0) return { status: "not_run", commands: [] };
    const results: ValidationResult["commands"] = [];
    for (const item of commands) {
      const command = interpolate(item.command, context);
      const args = item.args.map((argument) => interpolate(argument, context));
      const cwd = interpolate(item.cwd ?? "${WORKTREE}", context);
      const prefix = path.join(this.dataDirectory, "logs", `${context.taskId}.validation.${item.id}`);
      const stdoutLogFile = `${prefix}.stdout.log`;
      const stderrLogFile = `${prefix}.stderr.log`;
      const startedAt = new Date().toISOString();
      const result = await this.processRunner.run({
        command,
        args,
        cwd,
        timeoutMs: item.timeoutSeconds * 1_000,
        logs: { stdout: stdoutLogFile, stderr: stderrLogFile },
        signal: context.signal,
        env: {
          PATH: process.env.PATH,
          PATHEXT: process.env.PATHEXT,
          SYSTEMROOT: process.env.SYSTEMROOT,
          WINDIR: process.env.WINDIR,
          COMSPEC: process.env.COMSPEC,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "Never",
        },
      });
      const finishedAt = new Date().toISOString();
      const status = result.status === "succeeded" ? "passed" : result.status;
      results.push({
        id: item.id,
        command,
        args,
        cwd,
        startedAt,
        finishedAt,
        exitCode: result.exitCode,
        status,
        stdoutLogFile,
        stderrLogFile,
        summary: status === "passed" ? "Validation passed." : `Validation ${status}.`,
      });
      if (status !== "passed") break;
    }
    return {
      status: results.length === commands.length && results.every((item) => item.status === "passed")
        ? "passed"
        : "failed",
      commands: results,
    };
  }
}
