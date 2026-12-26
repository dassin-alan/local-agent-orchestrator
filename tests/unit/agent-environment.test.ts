import { describe, expect, it } from "vitest";

import { buildAgentEnvironment } from "../../src/execution/agent-environment.js";

describe("buildAgentEnvironment", () => {
  it("uses a base allowlist and drops unspecified credentials", () => {
    const invoke = buildAgentEnvironment as unknown as (
      agent: "codex" | "claude",
      adapterAllowlist: readonly string[],
      source: NodeJS.ProcessEnv,
    ) => NodeJS.ProcessEnv;
    const result = invoke("codex", [], {
      PATH: "C:\\tools",
      TEMP: "C:\\temp",
      OPENAI_API_KEY: "test-key",
      SECRET_TEST: "must-not-leak",
      CODEX_CI: "1",
      CODEX_THREAD_ID: "host-thread",
      CLAUDECODE: "1",
    });

    expect(result).toEqual({
      PATH: "C:\\tools",
      TEMP: "C:\\temp",
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "Never",
    });
  });

  it("passes adapter-private variables only when explicitly allowlisted", () => {
    const invoke = buildAgentEnvironment as unknown as (
      agent: "codex" | "claude",
      adapterAllowlist: readonly string[],
      source: NodeJS.ProcessEnv,
    ) => NodeJS.ProcessEnv;
    const source = { PATH: "C:\\tools", CODEX_AUTH_TEST: "codex-only" };
    expect(invoke("codex", ["CODEX_AUTH_TEST"], source)).toHaveProperty(
      "CODEX_AUTH_TEST",
      "codex-only",
    );
    expect(invoke("claude", [], source)).not.toHaveProperty("CODEX_AUTH_TEST");
  });
});
