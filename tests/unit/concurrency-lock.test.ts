import { describe, expect, it } from "vitest";

import { ConcurrencyLock } from "../../src/execution/concurrency-lock.js";

describe("ConcurrencyLock", () => {
  it("allows at most one writer", async () => {
    const lock = new ConcurrencyLock({ readers: 2, writers: 1 });
    const releaseFirst = await lock.acquire("write");
    let secondAcquired = false;
    const second = lock.acquire("write").then((release) => {
      secondAcquired = true;
      return release;
    });

    await Promise.resolve();
    expect(secondAcquired).toBe(false);
    releaseFirst();
    const releaseSecond = await second;
    expect(secondAcquired).toBe(true);
    releaseSecond();
  });

  it("allows two readers and queues the third", async () => {
    const lock = new ConcurrencyLock({ readers: 2, writers: 1 });
    const releaseFirst = await lock.acquire("read");
    const releaseSecond = await lock.acquire("read");
    let thirdAcquired = false;
    const third = lock.acquire("read").then((release) => {
      thirdAcquired = true;
      return release;
    });

    await Promise.resolve();
    expect(thirdAcquired).toBe(false);
    releaseFirst();
    const releaseThird = await third;
    expect(thirdAcquired).toBe(true);
    releaseSecond();
    releaseThird();
  });

  it("removes an aborted waiter", async () => {
    const lock = new ConcurrencyLock({ readers: 1, writers: 1 });
    const release = await lock.acquire("read");
    const controller = new AbortController();
    const waiting = lock.acquire("read", controller.signal);
    controller.abort();

    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    release();
    expect(lock.snapshot()).toEqual({ activeReaders: 0, activeWriters: 0 });
  });
});
