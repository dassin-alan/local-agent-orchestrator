import { describe, expect, it } from "vitest";

import { discoverAgentExecutables } from "../../src/agents/cli-discovery.js";

describe("discoverAgentExecutables", () => {
  it("finds directly spawnable native executables on this Windows host", async () => {
    if (process.platform !== "win32") return;
    const executables = await discoverAgentExecutables();

    expect(executables.codex.toLowerCase()).toMatch(/codex\.exe$/);
    expect(executables.codex.toLowerCase()).not.toContain("windowsapps");
    expect(executables.claude.toLowerCase()).toMatch(/claude\.exe$/);
  });
});
