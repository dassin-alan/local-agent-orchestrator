export type LockKind = "read" | "write";
export type ReleaseLock = () => void;

interface Waiter {
  resolve: (release: ReleaseLock) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  onAbort?: () => void;
}

function abortError(): Error {
  const error = new Error("lock acquisition was aborted");
  error.name = "AbortError";
  return error;
}

export class ConcurrencyLock {
  private readonly limits: Record<LockKind, number>;
  private readonly active: Record<LockKind, number> = { read: 0, write: 0 };
  private readonly queues: Record<LockKind, Waiter[]> = { read: [], write: [] };

  constructor(limits: { readers: number; writers: number }) {
    if (limits.readers < 1 || limits.writers < 1) {
      throw new Error("concurrency limits must be positive");
    }
    this.limits = { read: limits.readers, write: limits.writers };
  }

  acquire(kind: LockKind, signal?: AbortSignal): Promise<ReleaseLock> {
    if (signal?.aborted) return Promise.reject(abortError());
    if (this.active[kind] < this.limits[kind] && this.queues[kind].length === 0) {
      this.active[kind] += 1;
      return Promise.resolve(this.makeRelease(kind));
    }

    return new Promise<ReleaseLock>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject };
      if (signal !== undefined) {
        waiter.signal = signal;
        waiter.onAbort = () => {
          const index = this.queues[kind].indexOf(waiter);
          if (index >= 0) this.queues[kind].splice(index, 1);
          reject(abortError());
        };
        signal.addEventListener("abort", waiter.onAbort, { once: true });
      }
      this.queues[kind].push(waiter);
    });
  }

  snapshot(): { activeReaders: number; activeWriters: number } {
    return {
      activeReaders: this.active.read,
      activeWriters: this.active.write,
    };
  }

  private makeRelease(kind: LockKind): ReleaseLock {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active[kind] -= 1;
      this.drain(kind);
    };
  }

  private drain(kind: LockKind): void {
    while (this.active[kind] < this.limits[kind]) {
      const waiter = this.queues[kind].shift();
      if (waiter === undefined) return;
      if (waiter.signal?.aborted) continue;
      if (waiter.signal !== undefined && waiter.onAbort !== undefined) {
        waiter.signal.removeEventListener("abort", waiter.onAbort);
      }
      this.active[kind] += 1;
      waiter.resolve(this.makeRelease(kind));
    }
  }
}
