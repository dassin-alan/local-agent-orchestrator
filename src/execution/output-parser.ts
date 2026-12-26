import type { AgentId } from "../tasks/types.js";
import type { ReviewerResult } from "../tasks/types.js";
import type { UsageSummary } from "../tasks/types.js";
import { z } from "zod";

export interface ParsedAgentOutput {
  summary: string;
  rawFormat: "codex-jsonl" | "claude-json" | "plain-text";
  outputValid: boolean;
  review?: ReviewerResult;
  parseError?: string;
  usage?: UsageSummary;
}

const MAX_SUMMARY_LENGTH = 2_000;

const reviewIssueSchema = z
  .object({
    code: z.string().min(1),
    file: z.string().min(1).nullable(),
    line: z.number().int().positive().nullable(),
    message: z.string().min(1),
    evidence: z.string().min(1),
  })
  .strict();

const reviewerResultSchema = z
  .object({
    verdict: z.enum(["PASS", "FAIL", "INCONCLUSIVE"]),
    summary: z.string().min(1),
    blockingIssues: z.array(reviewIssueSchema),
    nonBlockingIssues: z.array(reviewIssueSchema),
    checkedFiles: z.array(z.string()),
    evidenceFiles: z.array(z.string()),
    limitations: z.array(z.string()),
  })
  .strict()
  .superRefine((review, context) => {
    if (review.verdict === "PASS" && review.blockingIssues.length > 0) {
      context.addIssue({ code: "custom", message: "PASS requires no blocking issues" });
    }
    if (review.verdict === "FAIL" && review.blockingIssues.length === 0) {
      context.addIssue({ code: "custom", message: "FAIL requires blocking issues" });
    }
    if (review.verdict === "INCONCLUSIVE" && review.limitations.length === 0) {
      context.addIssue({ code: "custom", message: "INCONCLUSIVE requires limitations" });
    }
  });

function bounded(value: string): string {
  const normalized = value.trim();
  return normalized.length <= MAX_SUMMARY_LENGTH
    ? normalized
    : `${normalized.slice(0, MAX_SUMMARY_LENGTH - 1)}…`;
}

export function parseAgentOutput(agent: AgentId, stdout: string): ParsedAgentOutput {
  if (agent === "claude") {
    try {
      const parsed = JSON.parse(stdout) as {
        result?: unknown;
        usage?: { input_tokens?: number; cache_read_input_tokens?: number; output_tokens?: number };
      };
      if (typeof parsed.result === "string") {
        if (/^\s*```/.test(parsed.result)) {
          throw new Error("reviewer JSON must not be wrapped in Markdown fences");
        }
        const review = reviewerResultSchema.parse(JSON.parse(parsed.result));
        return {
          summary: bounded(review.summary),
          rawFormat: "claude-json",
          outputValid: true,
          review,
          ...(parsed.usage === undefined ? {} : { usage: {
            inputTokens: parsed.usage.input_tokens ?? null,
            cachedInputTokens: parsed.usage.cache_read_input_tokens ?? null,
            outputTokens: parsed.usage.output_tokens ?? null,
            estimatedCost: null,
          } }),
        };
      }
      throw new Error("Claude output is missing a string result field");
    } catch (error) {
      return {
        summary: bounded(stdout),
        rawFormat: "plain-text",
        outputValid: false,
        parseError: error instanceof Error ? error.message : "invalid reviewer output",
      };
    }
  } else {
    let lastMessage: string | undefined;
    let usage: UsageSummary | undefined;
    for (const line of stdout.split(/\r?\n/)) {
      try {
        const event = JSON.parse(line) as {
          type?: unknown;
          item?: { type?: unknown; text?: unknown };
          usage?: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
        };
        if (event.usage !== undefined) {
          usage = {
            inputTokens: event.usage.input_tokens ?? null,
            cachedInputTokens: event.usage.cached_input_tokens ?? null,
            outputTokens: event.usage.output_tokens ?? null,
            estimatedCost: null,
          };
        }
        if (
          event.type === "item.completed" &&
          event.item?.type === "agent_message" &&
          typeof event.item.text === "string"
        ) {
          lastMessage = event.item.text;
        }
      } catch {
        // Non-JSON diagnostic output is handled by the fallback below.
      }
    }
    if (lastMessage !== undefined) {
      return {
        summary: bounded(lastMessage),
        rawFormat: "codex-jsonl",
        outputValid: true,
        ...(usage === undefined ? {} : { usage }),
      };
    }
  }

  return {
    summary: bounded(stdout),
    rawFormat: "plain-text",
    outputValid: false,
    parseError: "agent output did not match the required format",
  };
}
