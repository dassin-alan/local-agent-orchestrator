import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

async function main(): Promise<void> {
  const [mode, sourceRepository, worktree, taskId] = process.argv.slice(2);
  if (mode !== "typecheck" && mode !== "build") fail("mode must be typecheck or build");
  if (!sourceRepository || !worktree || !taskId || !/^[A-Za-z0-9-]+$/.test(taskId)) {
    fail("expected trusted source repository, worktree and task id arguments");
  }
  const source = path.resolve(sourceRepository);
  const target = path.resolve(worktree);
  const temporary = await mkdtemp(path.join(tmpdir(), `bridge-tsc-${taskId}-`));
  const wrapper = path.join(temporary, "tsconfig.json");
  const baseConfig = path.join(target, mode === "build" ? "tsconfig.build.json" : "tsconfig.json");
  const relativeTarget = path.relative(temporary, target).replaceAll("\\", "/");
  const relativeSource = path.relative(temporary, source).replaceAll("\\", "/");
  const include = mode === "build"
    ? [`${relativeTarget}/src/**/*.ts`]
    : [
        `${relativeTarget}/src/**/*.ts`,
        `${relativeTarget}/tests/**/*.ts`,
        `${relativeTarget}/vitest.config.ts`,
      ];
  const config = {
    extends: baseConfig,
    compilerOptions: {
      paths: {
        "*": [`${relativeSource}/node_modules/*`],
        zod: [`${relativeSource}/node_modules/zod/index.d.cts`],
        vitest: [`${relativeSource}/node_modules/vitest/dist/index.d.ts`],
        "vitest/config": [`${relativeSource}/node_modules/vitest/config.d.ts`],
        "vitest/globals": [`${relativeSource}/node_modules/vitest/globals.d.ts`],
      },
      typeRoots: [
        path.join(source, "node_modules", "@types"),
        path.join(source, "node_modules"),
      ],
      ...(mode === "typecheck" ? { noEmit: true } : { noEmit: false, outDir: path.join(target, "dist") }),
    },
    include,
  };
  await writeFile(wrapper, `${JSON.stringify(config, null, 2)}\n`, "utf8");
  try {
    const tsc = path.join(source, "node_modules", "typescript", "bin", "tsc");
    const exitCode = await new Promise<number>((resolve, reject) => {
      const child = spawn(process.execPath, [tsc, "-p", wrapper], {
        cwd: target,
        shell: false,
        windowsHide: true,
        stdio: "inherit",
        env: {
          PATH: process.env.PATH,
          PATHEXT: process.env.PATHEXT,
          SYSTEMROOT: process.env.SYSTEMROOT,
          WINDIR: process.env.WINDIR,
          COMSPEC: process.env.COMSPEC,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
        },
      });
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? 1));
    });
    process.exitCode = exitCode;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

void main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
