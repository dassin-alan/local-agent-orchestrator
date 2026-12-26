import { describe, expect, it } from "vitest";

import { parseAgentOutput } from "../../src/execution/output-parser.js";

describe("parseAgentOutput", () => {
  it("extracts the last Codex agent message from JSONL", () => {
    const stdout = [
      JSON.stringify({ type: "thread.started", thread_id: "x" }),
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "Implemented and tested." },
      }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 25, output_tokens: 20 } }),
    ].join("\n");

    expect(parseAgentOutput("codex", stdout)).toEqual({
      summary: "Implemented and tested.",
      rawFormat: "codex-jsonl",
      outputValid: true,
      usage: { inputTokens: 100, cachedInputTokens: 25, outputTokens: 20, estimatedCost: null },
    });
  });

  it("parses a strict Claude PASS verdict", () => {
    const review = {
      verdict: "PASS",
      summary: "No blocking findings.",
      blockingIssues: [],
      nonBlockingIssues: [],
      checkedFiles: ["src/app.ts"],
      evidenceFiles: ["report.json"],
      limitations: [],
    };
    const stdout = JSON.stringify({ result: JSON.stringify(review), is_error: false });
    expect(parseAgentOutput("claude", stdout)).toMatchObject({
      summary: "No blocking findings.",
      rawFormat: "claude-json",
      review,
      outputValid: true,
    });
  });

  it("rejects PASS with blocking issues and markdown-wrapped JSON", () => {
    const invalidPass = JSON.stringify({
      verdict: "PASS",
      summary: "contradiction",
      blockingIssues: [{
        code: "bug",
        file: null,
        line: null,
        message: "blocking",
        evidence: "diff",
      }],
      nonBlockingIssues: [],
      checkedFiles: [],
      evidenceFiles: [],
      limitations: [],
    });
    expect(parseAgentOutput("claude", JSON.stringify({ result: invalidPass }))).toMatchObject({
      outputValid: false,
    });
    expect(
      parseAgentOutput("claude", JSON.stringify({ result: `\`\`\`json\n${invalidPass}\n\`\`\`` })),
    ).toMatchObject({ outputValid: false });
  });

  it("returns a bounded plain-text fallback", () => {
    expect(parseAgentOutput("codex", "plain output").summary).toBe("plain output");
  });
});
