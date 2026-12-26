/** Run tasks one at a time: each server-signed transaction consumes a sequence number. */
export function createQueue() {
  let tail: Promise<unknown> = Promise.resolve();
  return function exclusively<T>(task: () => Promise<T>): Promise<T> {
    const result = tail.then(task);
    tail = result.catch(() => undefined);
    return result;
  };
}

export type Exclusively = ReturnType<typeof createQueue>;
