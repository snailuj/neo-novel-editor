// Waits for the server's tests, limited by the clock. A limit is there so that something stuck
// fails its test by name instead of hanging the run: it never measures speed, so it is long. A
// Windows machine on GitHub has taken over 5 s for a job that takes well under one elsewhere.

/** How long a test waits for something that should happen before it calls it stuck. */
export const PATIENCE_MS = 60_000;

type Found<T> = Exclude<T, false | null | undefined>;

/** Looks every `every` ms until `look` gives something, and gives it back. `what` names it when it never comes. */
export async function until<T>(look: () => T | Promise<T>, what: string, { every = 10, limit = PATIENCE_MS } = {}): Promise<Found<T>> {
  const began = performance.now();
  for (;;) {
    const seen = await look();
    if (seen) return seen as Found<T>;
    if (performance.now() - began >= limit) throw new Error(`${what} never came in ${limit} ms`);
    await new Promise((resolve) => setTimeout(resolve, every));
  }
}

/** `promise`, unless it takes longer than `limit`. */
export async function within<T>(promise: Promise<T>, what: string, limit = PATIENCE_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`${what} never came in ${limit} ms`)), limit); });
  try { return await Promise.race([promise, late]); } finally { clearTimeout(timer); }
}
