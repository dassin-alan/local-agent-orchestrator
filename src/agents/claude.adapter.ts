import type {
  AgentAdapter,
  AgentInvocation,
  AgentInvocationContext,
} from "./adapter.js";

export class ClaudeAdapter implements AgentAdapter {
  readonly id = "claude" as const;
  readonly role = "reviewer" as const;

  constructor(private readonly executable = "claude.exe") {}

  createInvocation(context: AgentInvocationContext): AgentInvocation {
    return {
      command: this.executable,
      args: [
        "-p",
        "--output-format",
        "json",
        "--permission-mode",
        "plan",
        "--tools",
        "Read,Glob,Grep",
        "--no-session-persistence",
        "--no-chrome",
        "--disable-slash-commands",
      ],
      cwd: context.workspace,
      stdin: context.prompt,
    };
  }
}
