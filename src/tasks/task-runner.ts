import type { AgentRegistry } from "../agents/registry.js";
import { buildAgentEnvironment } from "../execution/agent-environment.js";
import { parseAgentOutput } from "../execution/output-parser.js";
import type {
  ProcessRunResult,
  ProcessRunner,
} from "../execution/process-runner.js";
import type { KillProcessTreeResult } from "../execution/process-killer.js";
import { redactLogText } from "../security/log-redactor.js";
import type { AgentId } from "./types.js";

export interface TaskRunnerOptions {
  agent: AgentId;
  workspace: string;
  prompt: string;
  timeoutMs: number;
  logs: { stdout: string; stderr: string };
  signal: AbortSignal;
  maxOutputBytes?: number;
  environmentAllowlist?: readonly string[];
  onSpawn?: (metadata: { pid: number; startedAt: string; command: string }) => void | Promise<void>;
  onKill?: (result: KillProcessTreeResult) => void | Promise<void>;
}

export interface TaskRunnerResult extends ProcessRunResult {
  summary: string;
  outputValid: boolean;
  parseError?: string;
  review?: import("./types.js").ReviewerResult;
  usage?: import("./types.js").UsageSummary;
}

export class TaskRunner {
  constructor(
    private readonly agents: AgentRegistry,
    private readonly processRunner: ProcessRunner,
  ) {}

  async run(options: TaskRunnerOptions): Promise<TaskRunnerResult> {
    const adapter = this.agents.get(options.agent);
    const invocation = adapter.createInvocation({
      workspace: options.workspace,
      prompt: options.prompt,
    });
    const result = await this.processRunner.run({
      ...invocation,
      timeoutMs: options.timeoutMs,
      logs: options.logs,
      signal: options.signal,
      ...(options.maxOutputBytes === undefined ? {} : { maxOutputBytes: options.maxOutputBytes }),
      ...(options.onSpawn === undefined ? {} : { onSpawn: options.onSpawn }),
      ...(options.onKill === undefined ? {} : { onKill: options.onKill }),
      env: buildAgentEnvironment(
        options.agent,
        [...(adapter.environmentAllowlist ?? []), ...(options.environmentAllowlist ?? [])],
      ),
    });
    const parsed = parseAgentOutput(options.agent, result.stdout);
    return {
      ...result,
      summary: redactLogText(
        parsed.summary || `Agent finished with status ${result.status}.`,
      ),
      outputValid: parsed.outputValid,
      ...(parsed.parseError === undefined
        ? {}
        : { parseError: redactLogText(parsed.parseError) }),
      ...(parsed.review === undefined ? {} : { review: parsed.review }),
      ...(parsed.usage === undefined ? {} : { usage: parsed.usage }),
    };
  }
}
