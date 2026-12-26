export type ApprovalReason =
  | "push"
  | "force_reset"
  | "secret_modification"
  | "destructive_delete";

export type OperationPolicyResult =
  | { allowed: true }
  | { allowed: false; reason: ApprovalReason };

const disallowedPatterns: ReadonlyArray<{
  reason: ApprovalReason;
  pattern: RegExp;
}> = [
  { reason: "push", pattern: /\bgit\s+push\b/i },
  { reason: "force_reset", pattern: /\bgit\s+reset\s+--hard\b/i },
  {
    reason: "secret_modification",
    pattern:
      /(?:\b(?:write|update|modify|edit|replace|create|change)\b[\s\S]{0,80})?(?:\.env(?:\.[\w.-]+)?|api[_ -]?key|credentials?(?:\.json)?|auth\.json|private[_ -]?key)/i,
  },
  {
    reason: "destructive_delete",
    pattern:
      /(?:(?:rm\s+-rf|remove-item\b[\s\S]{0,100}-recurse|rmdir\s+\/s|del\s+\/s|delete\b[\s\S]{0,60}recurs)[\s\S]{0,160}(?:[a-z]:\\(?:users|windows|program files)|\$home|~(?:\\|\/)|\s\/(?:\s|$))|(?:[a-z]:\\(?:users|windows|program files)|\$home|~(?:\\|\/)|\s\/(?:\s|$))[\s\S]{0,160}(?:rm\s+-rf|remove-item\b[\s\S]{0,100}-recurse|rmdir\s+\/s|del\s+\/s|delete\b[\s\S]{0,60}recurs))/i,
  },
];

export function evaluatePrompt(prompt: string): OperationPolicyResult {
  for (const rule of disallowedPatterns) {
    if (rule.pattern.test(prompt)) {
      return { allowed: false, reason: rule.reason };
    }
  }
  return { allowed: true };
}

const secretBasenames = new Set([
  ".env",
  ".npmrc",
  ".pypirc",
  "auth.json",
  "credentials.json",
  "service-account.json",
  "id_rsa",
  "id_ed25519",
]);

export function isSecretFilePath(filePath: string): boolean {
  const normalized = filePath.replaceAll("\\", "/").toLowerCase();
  const basename = normalized.split("/").at(-1) ?? normalized;
  return (
    secretBasenames.has(basename) ||
    basename.startsWith(".env.") ||
    basename.includes("credential") ||
    basename.includes("secret") ||
    /^service-account.*\.json$/.test(basename) ||
    /\.(?:pem|p12|pfx|key)$/.test(basename)
  );
}
