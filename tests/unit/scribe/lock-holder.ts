// Another process after the same lock. Each line on stdin is {store, at}: at that time it
// tries for the store's lock, says "held" or "refused", and keeps what it holds.
import { createInterface } from 'node:readline';
import { Locked, takeLock } from '../../../src/scribe/lock.ts';

process.stdout.write('ready\n');
for await (const line of createInterface({ input: process.stdin })) {
  const { store, at } = JSON.parse(line) as { store: string; at: number };
  // both rivals spin to the same millisecond, so that they meet
  while (Date.now() < at);
  try {
    await takeLock(store, () => {});
    process.stdout.write('held\n');
  } catch (e) {
    if (!(e instanceof Locked)) throw e;
    process.stdout.write('refused\n');
  }
}
