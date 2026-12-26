/**
 * Runs each piece of work after the one before it ended, whether that worked or failed. A chain of
 * promises is the whole queue.
 */
export function createTurns() {
  let last: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const run = last.then(work);
    last = run.catch(() => undefined);
    return run;
  };
}
