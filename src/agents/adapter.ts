export type ReservedAgentId =
  | "hermes"
  | "opencode"
  | "grok"
  | "antigravity";

export interface AgentInvocationContext {
  workspace: string;
  prompt: string;
}

export interface AgentInvocation {
  command: string;
  args: readonly string[];
  cwd: string;
  stdin: string;
}

export interface AgentAdapter {
  readonly id: "codex" | "claude";
  readonly role: "developer" | "reviewer";
  readonly environmentAllowlist?: readonly string[];
  createInvocation(context: AgentInvocationContext): AgentInvocation;
}
