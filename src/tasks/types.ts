export type AgentId = "codex" | "claude";
export type AgentRole = "developer" | "reviewer";

export type TaskStatus =
  | "queued"
  | "waiting_for_lock"
  | "running"
  | "agent_completed"
  | "verifying"
  | "verification_failed"
  | "review_pending"
  | "review_failed"
  | "inconclusive"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "timeout"
  | "requires_approval";

export interface StoredTask {
  taskId: string;
  agent: AgentId;
  role: AgentRole;
  workspace: string;
  promptFile: string;
  timeoutSeconds: number;
  useWorktree: boolean;
  sourceTaskId?: string;
  idempotencyKey?: string;
  promptSha256: string;
  status: TaskStatus;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  exitCode?: number | null;
  summary?: string;
  errorCode?: string | null;
  executionWorkspace?: string;
  repositoryRoot?: string;
  repositoryConfigFingerprint?: string;
  agentFinishedAt?: string;
  worktreePath?: string;
  worktreeBranch?: string;
  baseCommit?: string;
  stdoutLog?: string;
  stderrLog?: string;
  reportPath?: string;
  worktreeCleaned?: boolean;
  reviewVerdict?: ReviewerVerdict | null;
  validationSummary?: { passed: number; failed: number; notRun: number };
  processId?: number;
  processStartedAt?: string;
  processCommand?: string;
  killStatus?: "kill_requested" | "kill_succeeded" | "kill_failed";
}

export type ReviewerVerdict = "PASS" | "FAIL" | "INCONCLUSIVE";

export interface ReviewIssue {
  code: string;
  file: string | null;
  line: number | null;
  message: string;
  evidence: string;
}

export interface ReviewerResult {
  verdict: ReviewerVerdict;
  summary: string;
  blockingIssues: ReviewIssue[];
  nonBlockingIssues: ReviewIssue[];
  checkedFiles: string[];
  evidenceFiles: string[];
  limitations: string[];
}

export interface UsageSummary {
  inputTokens: number | null;
  cachedInputTokens: number | null;
  outputTokens: number | null;
  estimatedCost: number | null;
}
