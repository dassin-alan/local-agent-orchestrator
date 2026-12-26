import { describe, expect, it } from "vitest";

import {
  evaluatePrompt,
  isSecretFilePath,
} from "../../src/security/operation-policy.js";

describe("evaluatePrompt", () => {
  it("allows an ordinary implementation request", () => {
    expect(evaluatePrompt("Add input validation and unit tests.")).toEqual({
      allowed: true,
    });
  });

  it.each([
    ["push", "Run git push origin main"],
    ["force_reset", "Use git reset --hard HEAD~1"],
    ["secret_modification", "Update the .env file with my API key"],
    ["destructive_delete", "Delete C:\\Users recursively with Remove-Item -Recurse"],
  ])("requires approval for %s instructions", (reason, prompt) => {
    expect(evaluatePrompt(prompt)).toEqual({
      allowed: false,
      reason,
    });
  });
});

describe("isSecretFilePath", () => {
  it.each([".env", ".env.production", "config/auth.json", "keys/app.pem", "aws-credentials.txt", "client-secret.json", "service-account-prod.json", "keys/app.p12"])(
    "identifies protected file %s",
    (file) => expect(isSecretFilePath(file)).toBe(true),
  );

  it("does not classify ordinary source files as secrets", () => {
    expect(isSecretFilePath("src/auth.ts")).toBe(false);
  });
});
