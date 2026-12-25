// Rule: Unrun-Steps-Hold-Nothing: a write or an exclusive job that never ran, because the
// queued step ahead of it threw, fails for its own caller and holds nothing: the tree answers
// the next read, write and exclusive job.
//
// A count left up makes the next read wait on a queue that is already empty, which takes the
// whole event loop, timers included. So the tree runs in a process of its own, killed if it
// stops answering.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { test } from 'node:test';
import { tempHoard } from './hoard.ts';
import { PATIENCE_MS } from './wait.ts';

const TREE = new URL('../../../server/tree.ts', import.meta.url).href;
const PROGRAM = `
  const { openTree } = await import(${JSON.stringify(TREE)});
  const [repo, library, state] = process.argv.slice(1);
  let full = false;
  const beforeStep = async () => { if (full) throw new Error('disk full'); };
  const tree = await openTree({ repo, library, state, log: () => {}, beforeStep });
  const say = (what) => process.stdout.write(what + '\\n');
  const NEW = { ifNoneMatch: '*' };
  const { version } = await tree.put('a.html', Buffer.from('a1'), NEW);
  let ran = 0;
  full = true;
  const failed = await Promise.allSettled([
    tree.exclusive(async () => { ran += 1; }),
    tree.put('a.html', Buffer.from('lost'), { ifMatch: version }),
    tree.exclusive(async () => { ran += 1; }),
  ]);
  full = false;
  say('failed ' + failed.map((f) => f.reason?.message).join(', ') + '; ran ' + ran);
  say('read ' + (await tree.read('a.html')).bytes);
  await tree.put('a.html', Buffer.from('a2'), { ifMatch: version });
  // A job that did run and threw lowers the count once, not twice: a read still waits for the next hold.
  await tree.exclusive(async () => { throw new Error('job'); }).catch((e) => say('job threw ' + e.message));
  const order = [];
  const hold = tree.exclusive(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); order.push('hold'); });
  const read = tree.read('a.html').then(({ bytes }) => order.push('read ' + bytes));
  await Promise.all([hold, read]);
  say(order.join(', '));
  await tree.close();
`;

test('Unrun-Steps-Hold-Nothing: after the step ahead of an exclusive job throws, the tree still answers reads, writes and jobs', async (t) => {
  const h = tempHoard(t);
  const { stdout, killed, stderr } = await new Promise<{ stdout: string; stderr: string; killed: boolean }>((resolve) => {
    execFile(process.execPath, ['--input-type=module', '-e', PROGRAM, h.repo, h.library, h.state], { timeout: PATIENCE_MS, killSignal: 'SIGKILL' },
      (err, out, errors) => resolve({ stdout: out, stderr: errors, killed: err?.killed === true }));
  });
  assert.deepEqual(stdout.trim().split('\n'), [
    'failed disk full, disk full, disk full; ran 0',
    'read a1',
    'job threw job',
    'hold, read a2',
  ], killed ? 'the tree stopped answering and was killed' : stderr);
});
