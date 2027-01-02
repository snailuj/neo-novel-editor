// Rule: `tasks set` changes the tail or the heading of the tasks named, and `tasks retire`
// moves them to Retired; each takes everything under the task with it and no other line.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TICKED, backlog, doneNote, li, parent, tasksVault } from './tasks-support.ts';

const SHED = parent('Build the shed', 'bbbb1', [
  ...parent('Pour the slab', 'added:2027-02-02 bbbb2', [li('Hire the mixer', 'bbbb3'), '<li>Ring Monday</li>']),
]);
const VET = li('Call the vet', 'family added:2027-03-01 planned:2027-03-02 due:2027-03-09 aaaa1');
const TASKS = backlog({ New: [VET, li('Oil the gate', 'aaaa2')], Hands: SHED });
const DONE = doneNote({
  Done: [li('Paint the fence', 'done:2027-03-03 cccc1', TICKED)],
  Retired: [li('Learn the oboe', 'retired:2027-03-08 dddd1'), li('Learn the tuba', 'retired:2027-01-03 dddd2')],
});

test('set writes the dates and role given, and takes off those said to be none', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const got = v.run('set', 'aaaa1', '--due', '2027-04-01', '--planned', 'none', '--role', 'maker');
  assert.deepEqual([got.code, got.out], [0, 'aaaa1 set: Call the vet\n'], got.err);
  assert.equal(v.tasks(), TASKS.replace(VET, li('Call the vet', 'maker added:2027-03-01 due:2027-04-01 aaaa1')));
  assert.equal(v.run('set', 'aaaa1', 'aaaa2', '--role', 'none', '--planned', 'today').code, 0);
  assert.match(v.tasks(), /<code>added:2027-03-01 planned:2027-03-05 due:2027-04-01 aaaa1<\/code>[\s\S]*<code>planned:2027-03-05 aaaa2<\/code>/);
  assert.equal(v.done(), DONE);
});

test('set --heading moves a task, with all under it, to the end of that heading', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  assert.equal(v.run('set', 'bbbb2', '--heading', 'creating').code, 0);
  const slab = parent('Pour the slab', 'added:2027-02-02 bbbb2', [li('Hire the mixer', 'bbbb3'), '<li>Ring Monday</li>']);
  assert.equal(v.tasks(), backlog({ New: [VET, li('Oil the gate', 'aaaa2')], Creating: slab, Hands: [li('Build the shed', 'bbbb1')] }));
  assert.equal(v.run('set', 'aaaa1', '--heading', 'Creating').code, 0);
  assert.equal(v.tasks(), backlog({ New: [li('Oil the gate', 'aaaa2')], Creating: [...slab, VET], Hands: [li('Build the shed', 'bbbb1')] }));
  const once = v.tasks();
  // the first of the two under it, which would show a move to the end
  assert.equal(v.run('set', 'bbbb2', '--heading', 'Creating').code, 0);
  assert.equal(v.tasks(), once);
});

test('set refuses an unknown heading, a filed task and nothing to set, and writes nothing', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  for (const [argv, code, why] of [
    [['aaaa1', '--heading', 'Hnads'], 1, /no heading "Hnads".*New, Creating, Hands/],
    [['aaaa1', 'cccc1', '--due', 'today'], 1, /cccc1 is filed.*tasks undo cccc1/],
    [['aaaa1', 'zz9zz', '--due', 'today'], 1, /No task has the ID zz9zz/],
    [['aaaa1'], 2, /nothing to set/],
    [['aaaa1', '--due', 'friday'], 2, /--due: not a date/],
  ] as const) {
    const got = v.run('set', ...argv);
    assert.equal(got.code, code, argv.join(' '));
    assert.match(got.out + got.err, why);
  }
  assert.deepEqual([v.tasks(), v.done()], [TASKS, DONE]);
});

test('retire dates a task and moves it, with all under it, to Retired by date, newest first', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  const got = v.run('retire', 'bbbb2', 'aaaa1', '--on', '2027-03-05');
  assert.deepEqual([got.code, got.out], [0, 'bbbb2 retired: Pour the slab\naaaa1 retired: Call the vet\n'], got.err);
  assert.equal(v.tasks(), backlog({ New: [li('Oil the gate', 'aaaa2')], Hands: [li('Build the shed', 'bbbb1')] }));
  assert.equal(v.done(), doneNote({
    Done: [li('Paint the fence', 'done:2027-03-03 cccc1', TICKED)],
    Retired: [
      li('Learn the oboe', 'retired:2027-03-08 dddd1'),
      ...parent('Pour the slab', 'added:2027-02-02 retired:2027-03-05 bbbb2', [li('Hire the mixer', 'bbbb3'), '<li>Ring Monday</li>']),
      li('Call the vet', 'family added:2027-03-01 planned:2027-03-02 due:2027-03-09 retired:2027-03-05 aaaa1'),
      li('Learn the tuba', 'retired:2027-01-03 dddd2'),
    ],
  }));
});

test('retiring again, or a task done and filed, says so and changes nothing', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  assert.deepEqual([v.run('retire', 'dddd1', 'cccc1').out, v.tasks(), v.done()], ['dddd1 already retired: Learn the oboe\ncccc1 already done: Paint the fence\n', TASKS, DONE]);
});

test('a task named with one above it goes along with that one', (t) => {
  const v = tasksVault(t, TASKS, DONE);
  assert.equal(v.run('retire', 'bbbb3', 'bbbb1').out, 'bbbb3 retired: Hire the mixer\nbbbb1 retired: Build the shed\n');
  assert.match(v.done(), /retired:2027-03-05 bbbb1<\/code>\n<ul>\n<li>.*Pour the slab.*\n<ul>\n<li>.*Hire the mixer <code>bbbb3<\/code>/);
});

test('each note keeps its own line ends when lines cross to it', (t) => {
  const v = tasksVault(t, TASKS.replaceAll('\n', '\r\n'), DONE);
  assert.equal(v.run('retire', 'bbbb2').code, 0);
  const above = `${li('Learn the oboe', 'retired:2027-03-08 dddd1')}\n`;
  const slab = parent('Pour the slab', 'added:2027-02-02 retired:2027-03-05 bbbb2', [li('Hire the mixer', 'bbbb3'), '<li>Ring Monday</li>']);
  assert.equal(v.done(), DONE.replace(above, `${above}${slab.join('\n')}\n`));
  assert.equal(v.tasks(), backlog({ New: [VET, li('Oil the gate', 'aaaa2')], Hands: [li('Build the shed', 'bbbb1')] }).replaceAll('\n', '\r\n'));
});

test('retire with no Retired heading writes nothing', (t) => {
  const done = DONE.replace('<h2>Retired</h2>', '<h2>Gone</h2>');
  const v = tasksVault(t, TASKS, done);
  const got = v.run('retire', 'aaaa1');
  assert.equal(got.code, 1);
  assert.match(got.out, /no heading "Retired"/);
  assert.deepEqual([v.tasks(), v.done()], [TASKS, done]);
});

test('an old ID with no digit that the scheme lists stays the task\'s ID through every command', (t) => {
  const v = tasksVault(t, backlog({ New: [li('Mend the net', 'abcde')] }));
  v.write('scheme.json', '{"oldTaskIds": ["abcde"]}');
  for (const argv of [
    ['set', 'abcde', '--due', '2027-04-01'], ['set', 'abcde', '--due', 'none'], ['set', 'abcde', '--heading', 'Creating'],
    ['retire', 'abcde'], ['undo', 'abcde'], ['set', 'abcde', '--heading', 'Hands'], ['done', 'abcde'], ['file'], ['undo', 'abcde'],
  ]) {
    const got = v.run(...argv, '--scheme', 'scheme.json');
    assert.equal(got.code, 0, `${argv.join(' ')}: ${got.out}${got.err}`);
    assert.equal(`${v.tasks()}${v.done()}`.match(/<code>/g)?.length, 1, argv.join(' '));
  }
  assert.ok(v.tasks().includes(li('Mend the net', 'abcde')), v.tasks());
});
