import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

const SAFE_KEY = /^[A-Za-z0-9-]+$/;

export class JsonFileStore<T> {
  private readonly pendingWrites = new Map<string, Promise<void>>();

  public constructor(private readonly directory: string) {}

  public async get(key: string): Promise<T | undefined> {
    await this.pendingWrites.get(key);
    const filePath = this.resolvePath(key);
    try {
      return JSON.parse(await readFile(filePath, "utf8")) as T;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        return undefined;
      }
      throw error;
    }
  }

  public async save(key: string, value: T): Promise<void> {
    const previous = this.pendingWrites.get(key) ?? Promise.resolve();
    const write = previous.then(async () => {
      await mkdir(this.directory, { recursive: true });
      const destination = this.resolvePath(key);
      const temporary = path.join(
        this.directory,
        `.${key}.${randomUUID()}.tmp`,
      );
      await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
      try {
        await rename(temporary, destination);
      } catch (error) {
        if (
          process.platform !== "win32" ||
          !isNodeError(error) ||
          (error.code !== "EPERM" && error.code !== "EEXIST")
        ) {
          throw error;
        }
        await rm(destination, { force: true });
        await rename(temporary, destination);
      }
    });
    this.pendingWrites.set(key, write);
    try {
      await write;
    } finally {
      if (this.pendingWrites.get(key) === write) this.pendingWrites.delete(key);
    }
  }

  public async list(): Promise<T[]> {
    await Promise.all(this.pendingWrites.values());
    try {
      const entries = await readdir(this.directory, { withFileTypes: true });
      const values = await Promise.all(
        entries
          .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
          .map((entry) => readFile(path.join(this.directory, entry.name), "utf8")),
      );
      return values.map((value) => JSON.parse(value) as T);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return [];
      throw error;
    }
  }

  private resolvePath(key: string): string {
    if (!SAFE_KEY.test(key)) {
      throw new Error("invalid JSON store key");
    }
    return path.join(this.directory, `${key}.json`);
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
