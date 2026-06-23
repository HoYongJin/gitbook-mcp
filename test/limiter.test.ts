import { describe, it, expect } from "vitest";
import { createLimiter } from "../src/limiter.js";

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("createLimiter", () => {
  it("rejects an invalid concurrency", () => {
    expect(() => createLimiter(0)).toThrow(RangeError);
    expect(() => createLimiter(-1)).toThrow(RangeError);
    expect(() => createLimiter(1.5)).toThrow(RangeError);
  });

  it("caps concurrency and queues the rest (FIFO), freeing slots on completion", async () => {
    const limiter = createLimiter(2);
    const deferreds: Array<() => void> = [];
    const make = (): Promise<void> => new Promise<void>((resolve) => deferreds.push(resolve));

    const p1 = limiter.run(() => make());
    const p2 = limiter.run(() => make());
    const p3 = limiter.run(() => make());
    await tick();

    expect(limiter.active).toBe(2);
    expect(limiter.pending).toBe(1);
    expect(deferreds).toHaveLength(2); // p3's fn has not run yet

    deferreds[0]!(); // finish p1 → p3 acquires the freed slot
    await tick();
    expect(limiter.active).toBe(2);
    expect(limiter.pending).toBe(0);
    expect(deferreds).toHaveLength(3); // p3's fn ran

    deferreds[1]!();
    deferreds[2]!();
    await Promise.all([p1, p2, p3]);
    expect(limiter.active).toBe(0);
  });

  it("releases the slot when a task rejects, so the queue still drains", async () => {
    const limiter = createLimiter(1);
    const order: number[] = [];
    const a = limiter
      .run(async () => {
        order.push(1);
        throw new Error("boom");
      })
      .catch(() => {});
    const b = limiter.run(async () => {
      order.push(2);
    });
    await Promise.all([a, b]);
    expect(order).toEqual([1, 2]);
    expect(limiter.active).toBe(0);
  });

  it("returns the task's resolved value", async () => {
    const limiter = createLimiter(4);
    await expect(limiter.run(async () => 42)).resolves.toBe(42);
  });
});
