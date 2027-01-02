// Rule: `tasks list` prints the tasks that answer to every filter given, one a line,
// sub-tasks under their parent, and nothing when there is none.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TICKED, backlog, doneNote, li, parent, tasksVault } from './tasks-support.ts';

const TASKS = backlog({
  New: [li('Oil the gate', 'family added:2027-03-05 aaaa1'), li('Typed by hand')],
  Creating: [li('Draft the tide chapter', 'writer added:2027-01-10 planned:2027-03-01 due:2027-03-04 aaaa2'),
    li('Sketch the map', 'writer maker added:2027-01-10 due:2027-03-20 aaaa3'),
    li('Sent the tide story', 'added:2027-01-02 done:2027-03-02 aaaa4', TICKED)],
  Hands: [...parent('Build the shed', 'added:2027-02-01 bbbb1', [
    li('Pour the slab', 'maker added:2027-02-02 planned:2027-03-05 bbbb2'),
    '<li>Timber is at the yard</li>',
    li('Order the roof', 'added:2027-02-03 done:2027-03-04 bbbb3', TICKED),
  ])],
});
const DONE = doneNote({
  Done: [li('Paint the fence', 'added:2026-12-01 done:2027-03-03 cccc1', TICKED), li('Fix the tap', 'done:2027-02-01 cccc2', TICKED)],
  Retired: [li('Learn the oboe', 'added:2026-01-01 retired:2027-03-03 dddd1')],
});

/** The words each line of a listing is about, with its indent. */
const listed = (out: string) => out.split('\n').filter(Boolean).map((line) => {
  const [, indent, words] = /^( *)\S+ (.*?)(?: \[[^\]]*\])?(?: \(parent\))?$/.exec(line)!;
  return indent + words;
});

const view = (t: Parameters<typeof tasksVault>[0]) => {
  const v = tasksVault(t, TASKS, DONE);
  const list = (...argv: string[]) => {
    const got = v.run('list', ...argv);
    assert.equal(got.code, 0, got.out + got.err);
    return listed(got.out);
  };
  return { v, list };
};

test('the open tasks are listed, sub-tasks under their parent, and nothing is written', (t) => {
  const { v, list } = view(t);
  assert.deepEqual(list(), ['Oil the gate', 'Typed by hand', 'Draft the tide chapter', 'Sketch the map', 'Build the shed', '  Pour the slab']);
  assert.equal(v.tasks(), TASKS);
});

test('a line is the ID, the words and the tail, and a task typed with no ID has one already', (t) => {
  const { v } = view(t);
  const lines = v.run('list').out.split('\n');
  assert.equal(lines[2], 'aaaa2 Draft the tide chapter [writer added:2027-01-10 planned:2027-03-01 due:2027-03-04]');
  assert.match(lines[1]!, /^[a-z0-9]{5} Typed by hand$/);
  assert.equal(v.run('list').out, `${lines.join('\n')}`);
});

test('each filter keeps what answers to it, and they combine', (t) => {
  const { list } = view(t);
  for (const [argv, want] of [
    [['--added', '2027-01-10'], ['Draft the tide chapter', 'Sketch the map']],
    [['--added', 'today'], ['Oil the gate']],
    [['--due-by', '2027-03-19'], ['Draft the tide chapter']],
    [['--due-by', '2027-03-20'], ['Draft the tide chapter', 'Sketch the map']],
    [['--overdue'], ['Draft the tide chapter']],
    [['--planned-before', '2027-03-05'], ['Draft the tide chapter']],
    [['--planned-before', '2027-03-06'], ['Draft the tide chapter', 'Build the shed', '  Pour the slab']],
    [['--heading', 'hands'], ['Build the shed', '  Pour the slab']],
    [['--role', 'Maker'], ['Sketch the map', 'Build the shed', '  Pour the slab']],
    [['--role', 'maker', '--heading', 'Creating'], ['Sketch the map']],
    [['--role', 'maker', '--due-by', '2027-03-19'], []],
    [['--done-since', '2027-03-02'], ['Sent the tide story', 'Build the shed', '  Order the roof', 'Paint the fence']],
    [['--done-since', '2027-03-03', '--heading', 'Done'], ['Paint the fence']],
    [['--limit', '2'], ['Oil the gate', 'Typed by hand']],
    [['--oldest', '3'], ['Typed by hand', 'Draft the tide chapter', 'Sketch the map']],
    [['--oldest', '4', '--role', 'maker'], ['Sketch the map', 'Build the shed', '  Pour the slab']],
  ] as const) assert.deepEqual(list(...argv), want, argv.join(' '));
});

test('a parent that does not answer itself is marked as the parent it is', (t) => {
  const { v } = view(t);
  assert.match(v.run('list', '--role', 'maker', '--heading', 'Hands').out, /^bbbb1 Build the shed \[added:2027-02-01\] \(parent\)\n {2}bbbb2 Pour the slab /);
  assert.doesNotMatch(v.run('list', '--heading', 'Hands').out, /\(parent\)/);
});

test('with nothing to list, nothing at all is printed', (t) => {
  const { v } = view(t);
  assert.deepEqual(v.run('list', '--added', '2020-01-01'), { code: 0, out: '', err: '' });
  assert.deepEqual(JSON.parse(v.run('list', '--added', '2020-01-01', '--json').out), { ok: true, tasks: [] });
  assert.equal(tasksVault(t).run('list').out, '');
});

test('--headings gives each heading with its open tasks counted', (t) => {
  const { v } = view(t);
  assert.equal(v.run('list', '--headings').out, 'New 2\nCreating 2\nHands 2\n');
  assert.deepEqual(JSON.parse(v.run('list', '--headings', '--json').out).headings[2], { heading: 'Hands', open: 2 });
});

test('--json gives each task with its parts', (t) => {
  const { v } = view(t);
  const { tasks } = JSON.parse(v.run('list', '--heading', 'Hands', '--json').out);
  assert.deepEqual(tasks[1], {
    id: 'bbbb2', words: 'Pour the slab', heading: 'Hands', note: 'tasks', ticked: false, depth: 1, context: false, parent: 'bbbb1',
    roles: ['maker'], tags: [], added: '2027-02-02', from: null, planned: '2027-03-05', due: null, done: null, retired: null,
  });
});

test('an unknown heading is refused with the headings there are, and a bad number with why', (t) => {
  const { v } = view(t);
  const got = v.run('list', '--heading', 'Handz');
  assert.equal(got.code, 1);
  assert.match(got.out, /no heading "Handz".*New, Creating, Hands/);
  for (const argv of [['--limit', 'two'], ['--oldest', '0'], ['--added', 'last week']]) assert.equal(v.run('list', ...argv).code, 2, argv.join(' '));
});
