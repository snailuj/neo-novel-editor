// Rule: `tasks file` moves to Done, newest first, each ticked task of the backlog that hangs
// under no other and has nothing open under it, and gives every ticked task its day.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TICKED, backlog, doneNote, li, parent, tasksVault } from './tasks-support.ts';

const TASKS = backlog({
  New: [li('Oil the gate', 'done:2027-03-01 aaaa1', TICKED), li('Still open', 'aaaa2'), li('Ticked by hand', 'aaaa3', TICKED), li('Same day', 'done:2027-03-01 aaaa4', TICKED)],
  Creating: parent('Half made', 'cccc1', [li('Not yet', 'cccc2')], TICKED),
  Hands: [
    ...parent('Build the shed', 'done:2027-03-03 bbbb1', [li('Pour the slab', 'bbbb2', TICKED), '<li>Timber is at the yard</li>'], TICKED),
    ...parent('Clear the yard', 'dddd1', [li('Skip ordered', 'done:2027-02-01 dddd2', TICKED)]),
  ],
});
const DONE = doneNote({ Done: [li('Newer', 'done:2027-03-04 eeee1', TICKED), li('Older', 'done:2027-03-02 eeee2', TICKED)] });

const LEFT = backlog({
  New: [li('Still open', 'aaaa2')],
  Creating: parent('Half made', 'done:2027-03-05 cccc1', [li('Not yet', 'cccc2')], TICKED),
  Hands: parent('Clear the yard', 'dddd1', [li('Skip ordered', 'done:2027-02-01 dddd2', TICKED)]),
});
const FILED = doneNote({
  Done: [
    li('Ticked by hand', 'done:2027-03-05 aaaa3', TICKED),
    li('Newer', 'done:2027-03-04 eeee1', TICKED),
    ...parent('Build the shed', 'done:2027-03-03 bbbb1', [li('Pour the slab', 'done:2027-03-05 bbbb2', TICKED), '<li>Timber is at the yard</li>'], TICKED),
    li('Older', 'done:2027-03-02 eeee2', TICKED),
    li('Oil the gate', 'done:2027-03-01 aaaa1', TICKED),
    li('Same day', 'done:2027-03-01 aaaa4', TICKED),
  ],
});

test('finished main tasks move to Done by their day, and a second run changes nothing', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const got = v.run('file');
  assert.equal(got.code, 0, got.out + got.err);
  assert.equal(got.out, 'aaaa1 filed: Oil the gate\naaaa3 filed: Ticked by hand\naaaa4 filed: Same day\nbbbb1 filed: Build the shed\n');
  assert.equal(v.tasks(), LEFT);
  assert.equal(v.done(), FILED);
  v.at('2027-04-01T00:00:00Z');
  assert.deepEqual(v.run('file'), { code: 0, out: '', err: '' });
  assert.deepEqual([v.tasks(), v.done()], [LEFT, FILED]);
});

test('a finished task whose line cannot be read stops the filing, and nothing is written', (t) => {
  const was = backlog({ New: [li('Fine', 'aaaa1', TICKED), `${li('One', 'bbbb1', TICKED)}${li('Two', 'bbbb2', TICKED)}`] });
  const v = tasksVault(t, was, DONE);
  const got = v.run('file');
  assert.equal(got.code, 1);
  assert.match(got.out, /"One".*cannot be read/);
  assert.deepEqual([v.tasks(), v.done()], [was, DONE]);
});
