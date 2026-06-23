/**
 * A minimal async concurrency limiter (counting semaphore). Bounds how many
 * `run`-wrapped operations execute at once; the rest queue FIFO until a slot
 * frees. Used to cap concurrent outbound GitBook HTTP requests so a fanned-out
 * model cannot exhaust the upstream rate limit in one burst.
 */
export interface Limiter {
  run<T>(fn: () => Promise<T>): Promise<T>;
  readonly active: number;
  readonly pending: number;
}

export function createLimiter(maxConcurrency: number): Limiter {
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
    throw new RangeError(`maxConcurrency must be a positive integer (got ${maxConcurrency})`);
  }

  let active = 0;
  const queue: Array<() => void> = [];

  const acquire = (): Promise<void> => {
    if (active < maxConcurrency) {
      active++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => queue.push(resolve));
  };

  const release = (): void => {
    const next = queue.shift();
    if (next) {
      // Hand the slot directly to the next waiter (active stays unchanged).
      next();
    } else {
      active--;
    }
  };

  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      return acquire().then(() => {
        try {
          return Promise.resolve(fn()).finally(release);
        } catch (err) {
          // Synchronous throw from fn(): release the slot before propagating.
          release();
          throw err;
        }
      });
    },
    get active() {
      return active;
    },
    get pending() {
      return queue.length;
    },
  };
}
