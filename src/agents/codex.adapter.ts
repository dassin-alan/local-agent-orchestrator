import type {
  AgentAdapter,
  AgentInvocation,
  AgentInvocationContext,
} from "./adapter.js";

export class CodexAdapter implements AgentAdapter {
  readonly id = "codex" as const;
  readonly role = "developer" as const;

  constructor(private readonly executable = "codex.exe") {}

  createInvocation(context: AgentInvocationContext): AgentInvocation {
    return {
      command: this.executable,
      args: [
        "--ask-for-approval",
        "never",
        "exec",
        "--sandbox",
        "workspace-write",
        "--cd",
        context.workspace,
        "--json",
        "--ephemeral",
        "--ignore-user-config",
        "--color",
        "never",
        "-",
      ],
      cwd: context.workspace,
      stdin: context.prompt,
    };
  }
}
