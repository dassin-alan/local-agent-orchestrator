import { describe, expect, it } from "vitest";

import { redactLogText } from "../../src/security/log-redactor.js";

describe("redactLogText", () => {
  it("redacts authorization headers, bearer tokens, keys and secret assignments", () => {
    const input = [
      "Authorization: Bearer abc.def.ghi",
      "token=github_pat_1234567890abcdefghijklmnop",
      "OPENAI_API_KEY=sk-1234567890abcdefghijklmnop",
      "x-api-key: xai-1234567890abcdefghijklmnop",
    ].join("\n");

    const output = redactLogText(input);

    expect(output).not.toContain("abc.def.ghi");
    expect(output).not.toContain("github_pat_");
    expect(output).not.toContain("sk-123");
    expect(output).not.toContain("xai-123");
    expect(output.match(/\[REDACTED\]/g)?.length).toBeGreaterThanOrEqual(4);
  });

  it("leaves ordinary output intact", () => {
    expect(redactLogText("tests passed: 12")).toBe("tests passed: 12");
  });
});
