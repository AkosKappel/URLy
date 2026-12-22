// Runs tasks one at a time, in order. A failed task rejects for its own caller
// and does not block the ones after it.
export function createQueue() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = last.then(task);
    last = run.catch(() => {});
    return run;
  };
}
