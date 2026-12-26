const REDACTED = "[REDACTED]";

const redactors: ReadonlyArray<[RegExp, string]> = [
  [
    /(authorization\s*:\s*)(?:bearer\s+|basic\s+)?[^\s,;]+/gi,
    `$1${REDACTED}`,
  ],
  [/(\bbearer\s+)[A-Za-z0-9._~+/=-]+/gi, `$1${REDACTED}`],
  [
    /\b(?:sk|xai)-[A-Za-z0-9_-]{16,}\b/g,
    REDACTED,
  ],
  [
    /\b(?:github_pat_|ghp_|gho_|ghu_|ghs_|ghr_)[A-Za-z0-9_]{16,}\b/g,
    REDACTED,
  ],
  [/\bAIza[A-Za-z0-9_-]{20,}\b/g, REDACTED],
  [
    /((?:api[_-]?key|access[_-]?token|auth[_-]?token|secret|password|token)\s*[=:]\s*)["']?[^\s"']+["']?/gi,
    `$1${REDACTED}`,
  ],
  [
    /((?:x-api-key|api-key)\s*:\s*)[^\s,;]+/gi,
    `$1${REDACTED}`,
  ],
];

export function redactLogText(value: string): string {
  return redactors.reduce(
    (redacted, [pattern, replacement]) => redacted.replace(pattern, replacement),
    value,
  );
}
