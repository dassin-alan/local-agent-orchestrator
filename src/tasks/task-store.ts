import path from "node:path";

import { JsonFileStore } from "../storage/json-file-store.js";
import type { StoredTask } from "./types.js";

export class JsonFileTaskStore {
  private readonly store: JsonFileStore<StoredTask>;

  public constructor(dataDirectory: string) {
    this.store = new JsonFileStore<StoredTask>(path.join(dataDirectory, "tasks"));
  }

  public get(taskId: string): Promise<StoredTask | undefined> {
    return this.store.get(taskId);
  }

  public save(task: StoredTask): Promise<void> {
    return this.store.save(task.taskId, task);
  }

  public list(): Promise<StoredTask[]> {
    return this.store.list();
  }
}
