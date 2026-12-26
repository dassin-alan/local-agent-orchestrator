import type { AgentId } from "../tasks/types.js";
import type { AgentAdapter } from "./adapter.js";
import { ClaudeAdapter } from "./claude.adapter.js";
import { CodexAdapter } from "./codex.adapter.js";

export class AgentRegistry {
  private readonly adapters: ReadonlyMap<AgentId, AgentAdapter>;

  constructor(adapters: readonly AgentAdapter[] = [new CodexAdapter(), new ClaudeAdapter()]) {
    this.adapters = new Map(adapters.map((adapter) => [adapter.id, adapter]));
  }

  get(agent: AgentId): AgentAdapter {
    const adapter = this.adapters.get(agent);
    if (adapter === undefined) throw new Error(`agent adapter is unavailable: ${agent}`);
    return adapter;
  }
}
