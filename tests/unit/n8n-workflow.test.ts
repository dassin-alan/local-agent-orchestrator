import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

describe("n8n workflow quality gates", () => {
  it("requires developer success, reviewer PASS and stable idempotency keys", async () => {
    const file = path.join(process.cwd(), "n8n", "workflows", "local-agent-codex-claude.json");
    const source = await readFile(file, "utf8");
    const workflow = JSON.parse(source) as { nodes: Array<{ name: string; parameters: unknown }>; connections: Record<string, unknown> };
    const byName = new Map(workflow.nodes.map((node) => [node.name, JSON.stringify(node.parameters)]));

    expect(byName.get("Development Pending?")).toContain("verifying");
    expect(byName.get("Review Pending?")).toContain("review_pending");
    expect(byName.get("Review Succeeded?")).toContain("reviewVerdict");
    expect(byName.get("Review Succeeded?")).toContain("PASS");
    expect(byName.get("Start Codex Task")).toContain("idempotencyKey");
    expect(byName.get("Start Claude Review")).toContain("idempotencyKey");
    expect(JSON.stringify(workflow.connections)).toContain("Review Not Passed");
  });
});
