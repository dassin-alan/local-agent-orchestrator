import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { redactLogText } from "../security/log-redactor.js";
import { killProcessTree, type KillProcessTreeResult } from "./process-killer.js";

export type ProcessRunStatus = "succeeded" | "failed" | "cancelled" | "timeout";

export interface ProcessRunOptions {
  command: string;
  args: readonly string[];
  cwd: string;
  stdin?: string;
  timeoutMs: number;
  logs: { stdout: string; stderr: string };
  signal?: AbortSignal;
  maxOutputBytes?: number;
  env?: NodeJS.ProcessEnv;
  onSpawn?: (metadata: { pid: number; startedAt: string; command: string }) => void | Promise<void>;
  onKill?: (result: KillProcessTreeResult) => void | Promise<void>;
}

export interface ProcessRunResult {
  status: ProcessRunStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  pid?: number;
  startedAt?: string;
  finishedAt?: string;
  kill?: KillProcessTreeResult;
  outputTruncated?: boolean;
}

export class ProcessRunner {
  async run(options: ProcessRunOptions): Promise<ProcessRunResult> {
    if (options.signal?.aborted) {
      await this.persistLogs(options.logs, "", "");
      return { status: "cancelled", exitCode: null, stdout: "", stderr: "" };
    }
    if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
      throw new Error("timeoutMs must be positive");
    }

    const maxOutputBytes = options.maxOutputBytes ?? 10 * 1024 * 1024;
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
      ...(options.env === undefined ? {} : { env: options.env }),
    });
    const startedAt = new Date().toISOString();
    if (child.pid !== undefined) {
      await options.onSpawn?.({ pid: child.pid, startedAt, command: options.command });
    }

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let capturedBytes = 0;
    let requestedStatus: "cancelled" | "timeout" | "failed" | undefined;
    let killRequested = false;
    let killResult: KillProcessTreeResult | undefined;
    let terminationPromise: Promise<void> | undefined;
    let outputTruncated = false;

    const terminate = (status: "cancelled" | "timeout" | "failed") => {
      if (killRequested) return terminationPromise ?? Promise.resolve();
      killRequested = true;
      requestedStatus = status;
      terminationPromise = (async () => {
        if (child.pid !== undefined) {
          killResult = await killProcessTree(child.pid);
          await options.onKill?.(killResult);
          if (!killResult.succeeded && killResult.stillRunning) {
            try {
              child.kill("SIGKILL");
            } catch {
              // The verified result remains kill_failed; caller must not claim normal cancellation.
            }
          }
        }
      })();
      return terminationPromise;
    };

    const capture = (destination: Buffer[], chunk: Buffer) => {
      if (capturedBytes + chunk.length > maxOutputBytes) {
        outputTruncated = true;
        void terminate("failed");
        return;
      }
      capturedBytes += chunk.length;
      destination.push(chunk);
    };
    child.stdout.on("data", (chunk: Buffer) => capture(stdoutChunks, chunk));
    child.stderr.on("data", (chunk: Buffer) => capture(stderrChunks, chunk));

    if (options.stdin !== undefined) child.stdin.end(options.stdin, "utf8");
    else child.stdin.end();

    const onAbort = () => void terminate("cancelled");
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const timeout = setTimeout(() => void terminate("timeout"), options.timeoutMs);

    const { exitCode, spawnError } = await new Promise<{
      exitCode: number | null;
      spawnError?: Error;
    }>((resolve) => {
      let spawnError: Error | undefined;
      child.once("error", (error) => {
        spawnError = error;
      });
      child.once("close", (exitCode) =>
        resolve(
          spawnError === undefined
            ? { exitCode }
            : { exitCode, spawnError },
        ),
      );
    });

    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", onAbort);
    await terminationPromise;
    const stdout = Buffer.concat(stdoutChunks).toString("utf8");
    const stderr = `${Buffer.concat(stderrChunks).toString("utf8")}${outputTruncated ? "\n[OUTPUT TRUNCATED: configured byte limit exceeded]" : ""}`;
    await this.persistLogs(
      options.logs,
      stdout,
      spawnError === undefined ? stderr : `${stderr}\n${spawnError.message}`.trim(),
    );

    const status =
      requestedStatus ?? (spawnError !== undefined || exitCode !== 0 ? "failed" : "succeeded");
    return {
      status,
      exitCode: status === "cancelled" || status === "timeout" ? null : exitCode,
      stdout,
      stderr,
      ...(child.pid === undefined ? {} : { pid: child.pid }),
      startedAt,
      finishedAt: new Date().toISOString(),
      ...(killResult === undefined ? {} : { kill: killResult }),
      ...(outputTruncated ? { outputTruncated: true } : {}),
    };
  }

  private async persistLogs(
    logs: ProcessRunOptions["logs"],
    stdout: string,
    stderr: string,
  ): Promise<void> {
    await Promise.all([
      mkdir(path.dirname(logs.stdout), { recursive: true }),
      mkdir(path.dirname(logs.stderr), { recursive: true }),
    ]);
    await Promise.all([
      writeFile(logs.stdout, redactLogText(stdout), "utf8"),
      writeFile(logs.stderr, redactLogText(stderr), "utf8"),
    ]);
  }
}
