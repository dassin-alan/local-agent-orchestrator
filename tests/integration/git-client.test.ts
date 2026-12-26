import { describe, expect, it } from "vitest";

import { GitClient } from "../../src/git/git-client.js";

describe("GitClient process controls", () => {
  it("times out a stuck Git-compatible subprocess", async () => {
    const client = new GitClient(
      process.execPath,
      75,
      process.platform === "win32" ? "NUL" : "/dev/null",
      ["-e", "setInterval(()=>{},1000)", "--"],
    );
    await expect(client.repositoryRoot(process.cwd())).rejects.toThrow(/timed out/);
  });

  it("cancels a stuck Git-compatible subprocess", async () => {
    const client = new GitClient(
      process.execPath,
      5_000,
      process.platform === "win32" ? "NUL" : "/dev/null",
      ["-e", "setInterval(()=>{},1000)", "--"],
    );
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 75);
    await expect(client.repositoryRoot(process.cwd(), controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
