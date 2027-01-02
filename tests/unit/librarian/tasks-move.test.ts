// Rule: a move between the two notes that stops part way loses no task, and the next command
// of any kind finishes it; a copy a person made is not taken for such a move.
import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { setTaskDeps } from '../../../src/librarian/cli-tasks.ts';
import { writeAtomic } from '../../../src/librarian/vault-fs.ts';
import { TICKED, backlog, doneNote, li, parent, tasksVault } from './tasks-support.ts';

const SHED = (tail: string, box?: string) => parent('Build the shed', tail, [li('Pour the slab', 'bbbb2'), '<li>Timber</li>'], box);
const TASKS = backlog({ New: [li('Oil the gate', 'done:2027-03-01 aaaa1', TICKED), li('Stay', 'aaaa2')], Hands: SHED('bbbb1') });
const DONE = doneNote({ Done: [li('Paint the fence', 'done:2027-03-03 cccc1', TICKED)], Retired: [li('Learn the oboe', 'retired:2027-03-03 dddd1')] });

/** Runs a command with its nth write failing. */
function cutShort(v: ReturnType<typeof tasksVault>, nth: number, ...argv: string[]) {
  let writes = 0;
  setTaskDeps({
    write: (root, rel, text) => {
      if (++writes === nth) throw new Error('disk full');
      writeAtomic(root, rel, text);
    },
  });
  const got = v.run(...argv);
  setTaskDeps({ write: writeAtomic });
  assert.equal(got.code, 3, got.out + got.err);
}

test('a note that ends in a task\'s ID is not moved, dated or changed in the task\'s place', (t) => {
  const note = '<li>Ask about this <code>k4k4k</code></li>';
  for (const [argv, task] of [
    [['retire', 'k4k4k'], li('Dig the drain', 'retired:2027-03-05 k4k4k')],
    [['set', 'k4k4k', '--heading', 'Creating'], li('Dig the drain', 'k4k4k')],
  ] as const) {
    const v = tasksVault(t, backlog({ New: [note], Hands: [li('Dig the drain', 'k4k4k')] }));
    assert.equal(v.run(...argv).code, 0);
    assert.ok((v.tasks() + v.done()).includes(task), `${argv.join(' ')}\n${v.tasks()}\n${v.done()}`);
    assert.ok(v.tasks().includes(`<h2>New</h2>\n<p>What New is for.</p>\n<ul>\n${note}\n</ul>`), v.tasks());
    assert.ok(!v.done().includes(note));
  }
});

test('a note that ends in a task\'s ID does not hide the task from finishing its move', (t) => {
  const v = tasksVault(t, backlog({ New: [li('Dig the drain', 'k4k4k'), '<li>Ask about this <code>k4k4k</code></li>'] }),
    doneNote({ Retired: [li('Dig the drain', 'retired:2027-03-05 k4k4k')] }));
  assert.equal(v.run('list').code, 0);
  assert.deepEqual([v.tasks().includes('Dig the drain'), v.tasks().includes('Ask about this'), v.done().includes('Dig the drain')], [false, true, true]);
});

const count = (v: ReturnType<typeof tasksVault>, words: string) => [v.tasks().split(words).length - 1, v.done().split(words).length - 1];

/** What the command leaves when nothing fails. */
function whole(t: TestContext, ...argv: string[]) {
  const v = tasksVault(t, TASKS, DONE);
  assert.equal(v.run(...argv).code, 0);
  return [v.tasks(), v.done()];
}

for (const [argv, words, mid, after] of [
  [['retire', 'bbbb1'], 'Pour the slab', [1, 1], [0, 1]],
  [['file'], 'Oil the gate', [1, 1], [0, 1]],
  [['undo', 'dddd1'], 'Learn the oboe', [1, 1], [1, 0]],
] as const) {
  // an undo writes the done note once where the task stands before it moves it
  const second = argv[0] === 'undo' ? 3 : 2;
  test(`${argv[0]} cut short between the notes leaves both copies, and any command finishes it`, (t) => {
    for (const next of [['list'], ['list', '--headings'], ['add', 'Buy rope'], ['done', 'zz9zz']]) {
      const v = tasksVault(t, TASKS, DONE);
      cutShort(v, second, ...argv);
      assert.deepEqual(count(v, words), mid, 'the destination is written first');
      v.run(...next);
      assert.deepEqual(count(v, words), after, next.join(' '));
      if (next[0] === 'list') assert.deepEqual([v.tasks(), v.done()], whole(t, ...argv));
      setTaskDeps({ write: writeAtomic });
    }
  });

  test(`${argv[0]} cut short at its first write has changed nothing`, (t) => {
    const v = tasksVault(t, TASKS, DONE);
    cutShort(v, 1, ...argv);
    assert.deepEqual([v.tasks(), v.done()], [TASKS, DONE]);
  });
}

test('an undo cut short after the first write has lost nothing, and asking again finishes it', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  cutShort(v, 2, 'undo', 'dddd1');
  assert.deepEqual(count(v, 'Learn the oboe'), [0, 1]);
  assert.equal(v.run('undo', 'dddd1').code, 0);
  assert.deepEqual([v.tasks(), v.done()], whole(t, 'undo', 'dddd1'));
});

test('a copy a person made of a filed or retired task stays where they put it', (t) => {
  for (const [copy, done] of [
    [li('Paint the fence', 'done:2027-03-03 cccc1'), DONE], // pasted, so not ticked
    [li('Paint the whole fence', 'done:2027-03-03 cccc1', TICKED), DONE], // reworded
    [li('Learn the oboe', 'retired:2027-03-03 dddd1'), DONE],
    [li('Learn the oboe', 'maker dddd1'), DONE],
    [li('Learn the oboe', 'dddd1', TICKED), DONE],
  ] as const) {
    const was = backlog({ New: [copy] });
    const v = tasksVault(t, was, done);
    assert.equal(v.run('list').code, 0);
    assert.deepEqual([v.tasks(), v.done()], [was, done], copy);
  }
});

test('a line under a retired task is part of it, and a copy of it in the backlog takes nothing from it', (t) => {
  const done = doneNote({ Retired: parent('Learn the oboe', 'retired:2027-03-03 dddd1', [li('Buy reeds', 'dddd2'), ...parent('Find a teacher', 'dddd3', [li('Ring round', 'dddd4')])]) });
  const was = backlog({ New: [li('Buy reeds', 'dddd2'), li('Ring round', 'dddd4')] });
  const v = tasksVault(t, was, done);
  assert.equal(v.run('file').code, 0);
  assert.deepEqual([count(v, 'Buy reeds'), count(v, 'Ring round')], [[1, 1], [1, 1]]);
});
