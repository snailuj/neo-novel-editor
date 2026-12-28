/** How long an answer may take before the writer is told that it is slow. */
const SLOW_MS = 3_000;

/** What `work` gives; `late` is told once if it has not come by then. A call to the main half may never answer. */
export async function sayingWhenSlow<T>(work: Promise<T>, late: () => void, after = SLOW_MS): Promise<T> {
  const timer = setTimeout(late, after);
  try {
    return await work;
  } finally {
    clearTimeout(timer);
  }
}

/** Whether `work` was done in `ms`, before the writer would be told that it is slow. It goes on either way, and how it ends after that is not told. */
export function doneInTime(work: Promise<unknown>, ms = SLOW_MS): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { resolve(false); }, ms);
    work.then(() => { resolve(true); }, reject).finally(() => { clearTimeout(timer); });
  });
}
