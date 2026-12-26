import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { PathPolicy, PathPolicyError } from "../../src/security/path-policy.js";

const temporaryDirectories: string[] = [];

async function makeTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), "bridge-path-policy-"));
  temporaryDirectories.push(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("PathPolicy", () => {
  it("rejects the workspace root itself", async () => {
    const root = await makeTemporaryDirectory();
    const promptFile = path.join(root, "task.md");
    await writeFile(promptFile, "no", "utf8");
    const policy = await PathPolicy.create([root]);

    await expect(
      policy.validateWorkspaceAndPrompt(root, promptFile),
    ).rejects.toMatchObject({ code: "workspace_root_not_allowed" });
  });

  it("accepts a real workspace and prompt file under an approved root", async () => {
    const root = await makeTemporaryDirectory();
    const workspace = path.join(root, "repo");
    const promptFile = path.join(workspace, "task.md");
    await mkdir(workspace);
    await writeFile(promptFile, "implement the task", "utf8");

    const policy = await PathPolicy.create([root]);
    const result = await policy.validateWorkspaceAndPrompt(workspace, promptFile);

    expect(result.workspace).toBe(await PathPolicy.realpath(workspace));
    expect(result.promptFile).toBe(await PathPolicy.realpath(promptFile));
  });

  it("rejects traversal outside an approved root", async () => {
    const parent = await makeTemporaryDirectory();
    const root = path.join(parent, "approved");
    const outside = path.join(parent, "outside");
    await mkdir(root);
    await mkdir(outside);
    await writeFile(path.join(outside, "task.md"), "no", "utf8");

    const policy = await PathPolicy.create([root]);

    await expect(
      policy.validateWorkspaceAndPrompt(
        path.join(root, "..", "outside"),
        path.join(outside, "task.md"),
      ),
    ).rejects.toBeInstanceOf(PathPolicyError);
  });

  it("rejects a Windows Junction that escapes an approved root", async () => {
    if (process.platform !== "win32") return;

    const parent = await makeTemporaryDirectory();
    const root = path.join(parent, "approved");
    const outside = path.join(parent, "outside");
    const junction = path.join(root, "escaped");
    await mkdir(root);
    await mkdir(outside);
    await writeFile(path.join(outside, "task.md"), "no", "utf8");
    await symlink(outside, junction, "junction");

    const policy = await PathPolicy.create([root]);

    await expect(
      policy.validateWorkspaceAndPrompt(
        junction,
        path.join(junction, "task.md"),
      ),
    ).rejects.toMatchObject({ code: "path_outside_workspace_roots" });
  });

  it("rejects a prompt file outside the selected workspace", async () => {
    const root = await makeTemporaryDirectory();
    const workspace = path.join(root, "repo");
    const sibling = path.join(root, "other");
    const promptFile = path.join(sibling, "task.md");
    await mkdir(workspace);
    await mkdir(sibling);
    await writeFile(promptFile, "no", "utf8");

    const policy = await PathPolicy.create([root]);

    await expect(
      policy.validateWorkspaceAndPrompt(workspace, promptFile),
    ).rejects.toMatchObject({ code: "prompt_outside_workspace" });
  });

  it("rejects a repository root outside the whitelist or equal to the workspace root", async () => {
    const parent = await makeTemporaryDirectory();
    const approved = path.join(parent, "approved");
    const workspace = path.join(approved, "repo", "subdir");
    const outside = path.join(parent, "outside-repo");
    await mkdir(workspace, { recursive: true });
    await mkdir(outside);
    const policy = await PathPolicy.create([approved]);

    await expect(policy.validateRepositoryRoot(workspace, outside)).rejects.toMatchObject({ code: "repository_root_invalid" });
    await expect(policy.validateRepositoryRoot(workspace, approved)).rejects.toMatchObject({ code: "repository_root_invalid" });
    await expect(policy.validateRepositoryRoot(workspace, path.join(approved, "repo"))).resolves.toBe(await PathPolicy.realpath(path.join(approved, "repo")));
  });
});
