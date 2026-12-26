import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ProcessRunner } from "../../src/execution/process-runner.js";
import { isProcessRunning, killProcessTree } from "../../src/execution/process-killer.js";

const temporaryDirectories: string[] = [];

async function makeLogPaths() {
  const directory = await mkdtemp(path.join(tmpdir(), "bridge-process-"));
  temporaryDirectories.push(directory);
  return {
    stdout: path.join(directory, "stdout.log"),
    stderr: path.join(directory, "stderr.log"),
  };
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true }),
    ),
  );
});

describe("ProcessRunner", () => {
  it("captures successful output and redacts persisted secrets", async () => {
    const logs = await makeLogPaths();
    const runner = new ProcessRunner();
    const result = await runner.run({
      command: process.execPath,
      args: ["-e", "console.log('Authorization: Bearer abc.def.ghi')"],
      cwd: process.cwd(),
      timeoutMs: 5_000,
      logs,
    });

    expect(result.status).toBe("succeeded");
    expect(result.exitCode).toBe(0);
    expect(await readFile(logs.stdout, "utf8")).toContain("[REDACTED]");
  });

  it("reports a non-zero exit as failed", async () => {
    const logs = await makeLogPaths();
    const result = await new ProcessRunner().run({
      command: process.execPath,
      args: ["-e", "process.exit(7)"],
      cwd: process.cwd(),
      timeoutMs: 5_000,
      logs,
    });

    expect(result).toMatchObject({ status: "failed", exitCode: 7 });
  });

  it("kills and reports a timed out process", async () => {
    const logs = await makeLogPaths();
    const result = await new ProcessRunner().run({
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
      cwd: process.cwd(),
      timeoutMs: 100,
      logs,
    });

    expect(result.status).toBe("timeout");
    expect(result.kill).toMatchObject({ succeeded: true, stillRunning: false });
    expect(isProcessRunning(result.pid!)).toBe(false);
  });

  it("kills and reports a cancelled process", async () => {
    const logs = await makeLogPaths();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    const result = await new ProcessRunner().run({
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
      cwd: process.cwd(),
      timeoutMs: 5_000,
      logs,
      signal: controller.signal,
    });

    expect(result.status).toBe("cancelled");
  });

  it("kills the complete spawned process tree on cancellation", async () => {
    const logs = await makeLogPaths();
    const marker = path.join(path.dirname(logs.stdout), "child-survived.txt");
    const childScript = `setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 1200)`;
    const parentScript = [
      "const { spawn } = require('node:child_process')",
      `spawn(process.execPath, ['-e', ${JSON.stringify(childScript)}])`,
      "setInterval(() => {}, 1000)",
    ].join(";");
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 150);

    const result = await new ProcessRunner().run({
      command: process.execPath,
      args: ["-e", parentScript],
      cwd: process.cwd(),
      timeoutMs: 5_000,
      logs,
      signal: controller.signal,
    });
    await new Promise((resolve) => setTimeout(resolve, 1_400));

    expect(result.status).toBe("cancelled");
    await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("reports taskkill failure while the target process remains alive", async () => {
    if (process.platform !== "win32") return;
    const child = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
      shell: false,
      windowsHide: true,
      stdio: "ignore",
    });
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    try {
      const result = await killProcessTree(child.pid!, "missing-taskkill-fixture.exe");
      expect(result).toMatchObject({ succeeded: false, stillRunning: true });
    } finally {
      await killProcessTree(child.pid!);
    }
  });

  it("terminates and explicitly marks output that exceeds the byte limit", async () => {
    const logs = await makeLogPaths();
    const result = await new ProcessRunner().run({
      command: process.execPath,
      args: ["-e", "process.stdout.write('x'.repeat(100000));setInterval(()=>{},1000)"],
      cwd: process.cwd(),
      timeoutMs: 5_000,
      maxOutputBytes: 1_024,
      logs,
    });

    expect(result).toMatchObject({ status: "failed", outputTruncated: true });
    await expect(readFile(logs.stderr, "utf8")).resolves.toContain("OUTPUT TRUNCATED");
  });
});
