import { realpath as resolveRealpath, stat } from "node:fs/promises";
import path from "node:path";

export type PathPolicyErrorCode =
  | "path_outside_workspace_roots"
  | "workspace_root_not_allowed"
  | "prompt_outside_workspace"
  | "workspace_not_directory"
  | "prompt_not_file"
  | "repository_root_invalid";

export class PathPolicyError extends Error {
  constructor(
    public readonly code: PathPolicyErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PathPolicyError";
  }
}

export interface ValidatedTaskPaths {
  workspace: string;
  promptFile: string;
}

function normalizeForComparison(value: string): string {
  const normalized = path.normalize(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function isContainedBy(parent: string, candidate: string): boolean {
  const relative = path.relative(
    normalizeForComparison(parent),
    normalizeForComparison(candidate),
  );
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

export class PathPolicy {
  private constructor(private readonly workspaceRoots: readonly string[]) {}

  static realpath(value: string): Promise<string> {
    return resolveRealpath(path.resolve(value));
  }

  static async create(workspaceRoots: readonly string[]): Promise<PathPolicy> {
    const resolvedRoots = await Promise.all(workspaceRoots.map(PathPolicy.realpath));
    return new PathPolicy([...new Set(resolvedRoots.map(path.normalize))]);
  }

  async validateWorkspaceAndPrompt(
    workspace: string,
    promptFile: string,
  ): Promise<ValidatedTaskPaths> {
    const resolvedWorkspace = await PathPolicy.realpath(workspace);
    const resolvedPromptFile = await PathPolicy.realpath(promptFile);

    if (!this.workspaceRoots.some((root) => isContainedBy(root, resolvedWorkspace))) {
      throw new PathPolicyError(
        "path_outside_workspace_roots",
        "workspace must be located inside an approved workspace root",
      );
    }

    if (
      this.workspaceRoots.some(
        (root) => normalizeForComparison(root) === normalizeForComparison(resolvedWorkspace),
      )
    ) {
      throw new PathPolicyError(
        "workspace_root_not_allowed",
        "workspace must be a concrete project below an approved workspace root",
      );
    }

    if (!isContainedBy(resolvedWorkspace, resolvedPromptFile)) {
      throw new PathPolicyError(
        "prompt_outside_workspace",
        "prompt file must be located inside the selected workspace",
      );
    }

    const [workspaceStat, promptStat] = await Promise.all([
      stat(resolvedWorkspace),
      stat(resolvedPromptFile),
    ]);
    if (!workspaceStat.isDirectory()) {
      throw new PathPolicyError("workspace_not_directory", "workspace must be a directory");
    }
    if (!promptStat.isFile()) {
      throw new PathPolicyError("prompt_not_file", "promptFile must be a regular file");
    }

    return {
      workspace: resolvedWorkspace,
      promptFile: resolvedPromptFile,
    };
  }

  contains(candidate: string): boolean {
    return this.workspaceRoots.some((root) => isContainedBy(root, candidate));
  }

  async validateRepositoryRoot(workspace: string, repositoryRoot: string): Promise<string> {
    const [canonicalWorkspace, canonicalRepository] = await Promise.all([
      PathPolicy.realpath(workspace),
      PathPolicy.realpath(repositoryRoot),
    ]);
    const equalsApprovedRoot = this.workspaceRoots.some(
      (root) => normalizeForComparison(root) === normalizeForComparison(canonicalRepository),
    );
    if (!this.contains(canonicalRepository) || equalsApprovedRoot) {
      throw new PathPolicyError(
        "repository_root_invalid",
        "Git repository root must be a concrete project inside an approved workspace root",
      );
    }
    if (!isContainedBy(canonicalRepository, canonicalWorkspace)) {
      throw new PathPolicyError(
        "repository_root_invalid",
        "workspace must belong to the validated Git repository root",
      );
    }
    if (!(await stat(canonicalRepository)).isDirectory()) {
      throw new PathPolicyError("repository_root_invalid", "Git repository root is unavailable");
    }
    return canonicalRepository;
  }
}
