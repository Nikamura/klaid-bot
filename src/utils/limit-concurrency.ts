/** Returns a function that runs tasks at most `max` at a time; the rest wait their turn, first come, first served. */
export function limitConcurrency(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  const waiting: (() => void)[] = [];
  let active = 0;

  return async (task) => {
    if (active >= max) {
      // The finishing task hands its slot over, so `active` stays the same.
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active++;
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}
