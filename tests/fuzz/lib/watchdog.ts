// A limit on one wait that holds even when this thread can run nothing else. A read held for
// good by the server's queue spins in microtasks, so no timer here ever fires: only another
// thread can end the process.
import { Worker } from 'node:worker_threads';

const WATCH = `
const { writeSync } = require('node:fs');
const { what, ms } = require('node:worker_threads').workerData;
setTimeout(() => {
  writeSync(2, 'Server-Frozen: ' + what + ' had no answer after ' + ms + ' ms\\n');
  process.kill(process.pid, 'SIGKILL');
}, ms);
`;

/** What `work` comes to, or the end of this process once `ms` have passed without it. */
export async function orDie<T>(what: string, ms: number, work: () => Promise<T>): Promise<T> {
  // none of this process's flags, which would have the text above read as a module
  const watch = new Worker(WATCH, { eval: true, execArgv: [], workerData: { what, ms } });
  try { return await work(); } finally { await watch.terminate(); }
}
