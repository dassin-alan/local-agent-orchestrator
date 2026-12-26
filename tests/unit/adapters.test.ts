import { describe, expect, it } from "vitest";

import { ClaudeAdapter } from "../../src/agents/claude.adapter.js";
import { CodexAdapter } from "../../src/agents/codex.adapter.js";

const context = {
  workspace: "C:\\repo\\worktree",
  prompt: "Fix validation and run tests",
};

describe("CodexAdapter", () => {
  it("uses stdin, workspace-write sandbox and the selected worktree", () => {
    const invocation = new CodexAdapter("C:\\tools\\codex.exe").createInvocation(context);

    expect(invocation.command).toBe("C:\\tools\\codex.exe");
    expect(invocation.stdin).toBe(context.prompt);
    expect(invocation.args).toContain("workspace-write");
    expect(invocation.args).toContain("never");
    expect(invocation.args.join(" ")).not.toContain("elevated");
    expect(invocation.args).toContain(context.workspace);
    expect(invocation.args).toContain("--ignore-user-config");
    expect(invocation.args.at(-1)).toBe("-");
    expect(invocation.args.join(" ")).not.toMatch(/dangerously|push|reset/);
  });
});

describe("ClaudeAdapter", () => {
  it("uses plan mode with read-only tools and stdin", () => {
    const invocation = new ClaudeAdapter("C:\\tools\\claude.exe").createInvocation(context);

    expect(invocation.stdin).toBe(context.prompt);
    expect(invocation.args).toContain("plan");
    expect(invocation.args).toContain("Read,Glob,Grep");
    expect(invocation.args.join(" ")).not.toMatch(/Edit|Write|dangerously/);
  });
});
