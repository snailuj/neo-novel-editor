// Rule: a task of the done note with an unticked box and no retired date, on it or above it,
// is open: a listing shows it under New, and the next command that writes puts it there.
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { setTaskDeps } from '../../../src/librarian/cli-tasks.ts';
import { writeAtomic } from '../../../src/librarian/vault-fs.ts';
import { TICKED, backlog, doneNote, li, parent, tasksVault } from './tasks-support.ts';

const SLAB = li('Pour the slab', 'done:2027-03-02 bbbb2', TICKED);
const OIL = li('Oil the gate', 'done:2027-03-01 gggg1', TICKED);
const OBOE = parent('Learn the oboe', 'retired:2027-03-03 dddd1', [li('Buy reeds', 'dddd2')]);
const TASKS = backlog({ New: [li('Stay', 'aaaa2')] });
const DONE = doneNote({
  // unticked by hand, one with a finished task under it
  Done: [li('Paint the fence', 'family done:2027-03-03 cccc1'), ...parent('Build the shed', 'done:2027-03-02 bbbb1', [SLAB]), OIL],
  Retired: OBOE,
});

const FENCE_BACK = li('Paint the fence', 'family cccc1');
const BACK = backlog({ New: [li('Stay', 'aaaa2'), FENCE_BACK, ...parent('Build the shed', 'bbbb1', [SLAB])] });
const LEFT = doneNote({ Done: [OIL], Retired: OBOE });

test('a listing shows an unticked task of the done note as open under New, and writes nothing', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const got = v.run('list');
  assert.equal(got.out, 'aaaa2 Stay\ncccc1 Paint the fence [family]\nbbbb1 Build the shed\n');
  assert.equal(v.run('list', '--headings').out, 'New 3\nCreating 0\nHands 0\n');
  assert.deepEqual([v.tasks(), v.done()], [TASKS, DONE]);
});

test('the next command that writes puts it back under New, without its day done', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  assert.equal(v.run('file').code, 0);
  assert.deepEqual([v.tasks(), v.done()], [BACK, LEFT]);
});

test('every writing command does so, one that then refuses too', (t) => {
  for (const argv of [['add', 'Buy rope'], ['done', 'zz9zz'], ['set', 'aaaa2', '--due', '2027-04-01'], ['retire', 'aaaa2'], ['undo', 'gggg1']]) {
    const v = tasksVault(t, TASKS, DONE);
    v.run(...argv);
    assert.ok(v.tasks().includes(FENCE_BACK), argv.join(' '));
    assert.ok(!v.done().includes('Paint the fence') && !v.done().includes('Build the shed'), argv.join(' '));
    assert.ok(v.done().includes(OBOE.join('\n')), argv.join(' '));
  }
  const refused = tasksVault(t, TASKS, DONE);
  assert.equal(refused.run('done', 'zz9zz').code, 1);
  assert.deepEqual([refused.tasks(), refused.done()], [BACK, LEFT]);
});

test('a task brought back is the one the command then acts on', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  assert.equal(v.run('done', 'paint the fence').out, 'cccc1 done: Paint the fence\n');
  assert.equal(tasksVault(t, TASKS, DONE).run('add', 'paint the fence').out, 'cccc1 already open, not added\n');
});

test('an unticked task under a filed one comes back alone, and the emptied list goes', (t) => {
  const done = doneNote({ Done: parent('Build the shed', 'done:2027-03-02 bbbb1', [li('Pour the slab', 'bbbb2')], TICKED) });
  const v = tasksVault(t, TASKS, done);
  assert.equal(v.run('file').code, 0);
  assert.equal(v.tasks(), backlog({ New: [li('Stay', 'aaaa2'), li('Pour the slab', 'bbbb2')] }));
  assert.equal(v.done(), doneNote({ Done: [li('Build the shed', 'done:2027-03-02 bbbb1', TICKED)] }));
});

test('a backlog with no New heading leaves it where it is, and the command still runs', (t) => {
  const was = TASKS.replace('<h2>New</h2>', '<h2>Inbox</h2>');
  const v = tasksVault(t, was, DONE);
  assert.equal(v.run('set', 'aaaa2', '--due', '2027-04-01').code, 0);
  assert.equal(v.done(), DONE);
});

/** Runs a command with its nth write failing; false when it made fewer writes. */
function cutShort(v: ReturnType<typeof tasksVault>, nth: number, ...argv: string[]): boolean {
  let writes = 0;
  setTaskDeps({
    write: (root, rel, text) => {
      if (++writes === nth) throw new Error('disk full');
      writeAtomic(root, rel, text);
    },
  });
  const got = v.run(...argv);
  setTaskDeps({ write: writeAtomic });
  return got.code === 3;
}

const times = (text: string, words: string) => text.split(words).length - 1;

const bare = (t: TestContext) => tasksVault(t, TASKS, doneNote({ Done: [li('Post the letter'), OIL] }));

test('bringing one back, cut short at any write, ends with one copy under New', (t) => {
  const whole = bare(t);
  whole.run('file');
  for (const nth of [1, 2, 3]) {
    const typed = bare(t);
    assert.ok(cutShort(typed, nth, 'file'), `write ${nth}`);
    typed.run('file');
    assert.deepEqual([typed.tasks(), typed.done()], [whole.tasks(), whole.done()], `write ${nth}`);

    const dated = tasksVault(t, TASKS, DONE);
    assert.ok(cutShort(dated, nth, 'file'), `write ${nth}`);
    dated.run('file');
    assert.deepEqual([dated.tasks(), dated.done()], [BACK, LEFT], `write ${nth}`);
  }
  assert.equal(times(whole.tasks(), 'Post the letter'), 1);
  assert.equal(times(whole.done(), 'Post the letter'), 0);
});

test('an undo cut short after its first write is listed as open, and finished by the next write', (t) => {
  const done = doneNote({ Retired: [li('Learn the oboe', 'retired:2027-03-03 dddd1')] });
  const v = tasksVault(t, TASKS, done);
  assert.ok(cutShort(v, 2, 'undo', 'dddd1'));
  assert.equal(v.run('list').out, 'aaaa2 Stay\ndddd1 Learn the oboe\n');
  assert.equal(v.run('file').code, 0);
  assert.equal(v.tasks(), backlog({ New: [li('Stay', 'aaaa2'), li('Learn the oboe', 'dddd1')] }));
  assert.equal(v.done(), doneNote());
});

test('a line of the done note that cannot be read is left where it is, and the command still runs', (t) => {
  const done = doneNote({ Done: [`${li('Half a line', 'cccc1')} and more`] });
  const v = tasksVault(t, TASKS, done);
  assert.equal(v.run('set', 'aaaa2', '--due', '2027-04-01').code, 0);
  assert.equal(v.done(), done);
});
