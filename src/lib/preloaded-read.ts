/** Reuse a successful background read for a limited time. */
export function createPreloadedRead<T>(load: () => Promise<T>, maxAgeMs: number) {
  let result: { value: T; expires: number } | undefined;
  let pending: Promise<T> | undefined;

  function peek(): T | undefined {
    return result && result.expires > Date.now() ? result.value : undefined;
  }

  function read(): Promise<T> {
    const cached = peek();
    if (cached !== undefined) return Promise.resolve(cached);
    if (pending) return pending;
    const request = Promise.resolve().then(load).then(value => {
      if (pending === request) result = { value, expires: Date.now() + maxAgeMs };
      return value;
    }).finally(() => {
      if (pending === request) pending = undefined;
    });
    pending = request;
    return request;
  }

  function invalidate() {
    result = undefined;
    pending = undefined;
  }

  return { read, peek, invalidate };
}
