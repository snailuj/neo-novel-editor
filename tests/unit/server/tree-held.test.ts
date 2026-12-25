// Rules: a write made by the job an exclusive hold runs lands at once, inside the hold, and
// raises the seq like any other; a write from outside the job still waits for the hold to end;
// and the tree tells any caller the version it holds for a path, null for none.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openTestTree, tempHoard } from './hoard.ts';

const NEW = { ifNoneMatch: '*' } as const;
const later = () => new Promise<void>((resolve) => setTimeout(resolve, 30));

test('the job holding the tree writes, removes and moves inside its hold, and each raises the seq', async (t) => {
  const { tree } = await openTestTree(tempHoard(t));
  const a = await tree.put('a.html', Buffer.from('a1'), NEW);
  const seqs = await tree.exclusive(async () => {
    const put = await tree.put('a.html', Buffer.from('a2'), { ifMatch: a.version });
    const made = await tree.put('b.html', Buffer.from('b'), NEW);
    const moved = await tree.move('b.html', 'c.html', made.version);
    const gone = await tree.remove('c.html', moved.version);
    const read = await tree.read('a.html');
    return [put.seq, made.seq, moved.seq, gone.seq, read.bytes.toString()];
  });
  assert.deepEqual(seqs, [a.seq + 1, a.seq + 2, a.seq + 3, a.seq + 4, 'a2']);
  await tree.close();
});

test('a write from outside the job still waits for the hold, even while the job writes', async (t) => {
  const { tree } = await openTestTree(tempHoard(t));
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let wrote!: () => void;
  const jobWrote = new Promise<void>((resolve) => { wrote = resolve; });
  const job = tree.exclusive(async () => {
    await tree.put('inside.html', Buffer.from('i'), NEW);
    order.push('job wrote');
    wrote();
    await gate;
    order.push('job ends');
  });
  const outside = tree.put('outside.html', Buffer.from('o'), NEW).then(() => order.push('outside wrote'));
  // Waits for the job's write however slow the machine is; the pause after it only gives the
  // outside write a chance to land too early, so a loaded run can pass late but never fail.
  await jobWrote;
  await later();
  assert.deepEqual(order, ['job wrote']);
  release();
  await Promise.all([job, outside]);
  assert.deepEqual(order, ['job wrote', 'job ends', 'outside wrote']);
});

test('a write the job left running after its hold ended queues like any other', async (t) => {
  const { tree } = await openTestTree(tempHoard(t));
  let leftover!: Promise<unknown>;
  let release!: () => void;
  await tree.exclusive(async () => {
    leftover = new Promise<void>((resolve) => { release = resolve; }).then(() => tree.put('late.html', Buffer.from('l'), NEW));
  });
  let otherDone = false;
  const other = tree.exclusive(async () => { release(); await later(); otherDone = true; });
  const result = await leftover;
  assert.equal(otherDone, true, 'the late write waited for the second hold');
  await other;
  assert.ok(result);
});

test('version names what the tree holds for a path, and null for one it does not', async (t) => {
  const { tree } = await openTestTree(tempHoard(t));
  assert.equal(tree.version('a.html'), null);
  const a = await tree.put('a.html', Buffer.from('a'), NEW);
  assert.equal(tree.version('a.html'), a.version);
  await tree.remove('a.html', a.version);
  assert.equal(tree.version('a.html'), null);
});
