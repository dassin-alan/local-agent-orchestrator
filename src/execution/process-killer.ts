import { spawn } from "node:child_process";

function assertPid(pid: number): void {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error("refusing to terminate an invalid process id");
  }
}

export interface KillProcessTreeResult {
  pid: number;
  requested: true;
  succeeded: boolean;
  exitCode: number | null;
  stillRunning: boolean;
  error?: string;
}

export function isProcessRunning(pid: number): boolean {
  assertPid(pid);
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export async function killProcessTree(
  pid: number,
  taskkillExecutable = "taskkill.exe",
): Promise<KillProcessTreeResult> {
  assertPid(pid);
  if (process.platform !== "win32") {
    let errorMessage: string | undefined;
    try {
      process.kill(-pid, "SIGKILL");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ESRCH") errorMessage = error instanceof Error ? error.message : String(error);
    }
    const stillRunning = isProcessRunning(pid);
    return {
      pid,
      requested: true,
      succeeded: !stillRunning && errorMessage === undefined,
      exitCode: null,
      stillRunning,
      ...(errorMessage === undefined ? {} : { error: errorMessage }),
    };
  }

  const outcome = await new Promise<{ exitCode: number | null; error?: string }>((resolve) => {
    const killer = spawn(taskkillExecutable, ["/PID", String(pid), "/T", "/F"], {
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });
    const stderr: Buffer[] = [];
    killer.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    killer.once("error", (error) => resolve({ exitCode: null, error: error.message }));
    killer.once("close", (exitCode) => {
      const message = Buffer.concat(stderr).toString("utf8").trim();
      resolve({
        exitCode,
        ...(exitCode === 0 || message.length === 0 ? {} : { error: message }),
      });
    });
  });
  const stillRunning = isProcessRunning(pid);
  const succeeded = !stillRunning && (outcome.exitCode === 0 || outcome.exitCode === 128);
  return {
    pid,
    requested: true,
    succeeded,
    exitCode: outcome.exitCode,
    stillRunning,
    ...(succeeded || outcome.error === undefined ? {} : { error: outcome.error }),
  };
}
