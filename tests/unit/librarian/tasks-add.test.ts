// Rule: `tasks add` puts one line under New, dated the day it is in New Zealand, with an ID
// no other task holds, and never a second open task of the same words.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BOX, TICKED, backlog, doneNote, li, tasksVault } from './tasks-support.ts';

/** The lines of `after` that `before` has not, both ways. */
function diff(before: string, after: string) {
  const [a, b] = [before.split('\n'), after.split('\n')];
  const gone = [...a];
  const made = b.filter((line) => {
    const i = gone.indexOf(line);
    if (i === -1) return true;
    gone.splice(i, 1);
    return false;
  });
  return { made, gone };
}

test('a task is one new line at the end of New, and its ID is printed', (t) => {
  const was = backlog({ New: [li('Oil the gate', 'added:2027-01-02 qq3zt')], Hands: [li('Dig the drain', 'zz9pa')] });
  const v = tasksVault(t, was);
  const got = v.run('add', 'Buy twine');
  assert.equal(got.code, 0, got.err);
  assert.match(got.out, /^[a-z0-9]{5}\n$/);
  const id = got.out.trim();
  assert.deepEqual(diff(was, v.tasks()), { made: [`<li>${BOX} Buy twine <code>added:2027-03-05 ${id}</code></li>`], gone: [] });
  assert.match(v.tasks(), new RegExp(`qq3zt</code></li>\\n<li>.*Buy twine.*</li>\\n</ul>\\n<h2>Creating</h2>`));
  assert.equal(v.done(), doneNote());
});

test('the tail holds what was given, in the order of the format', (t) => {
  const v = tasksVault(t);
  const got = v.run('add', 'Book', 'the', 'hall', '--due', '2027-04-01', '--role', 'family', '--planned', '2027-03-09',
    '--tag', 'yard/shed', '--role', 'maker', '--tag', '#fete', '--from', 'duet', '--on', '2027-03-01');
  assert.match(v.tasks(), new RegExp(`> Book the hall <code>family maker #yard/shed #fete added:2027-03-01 from:duet planned:2027-03-09 due:2027-04-01 ${got.out.trim()}</code>`));
});

test('a role or a from that the vault\'s gate could not read in a tail is refused', (t) => {
  const v = tasksVault(t);
  const was = v.tasks();
  for (const [option, value] of [
    ['--role', '2fast'], ['--role', '_own'], ['--role', 'étude'],
    ['--from', 'Duet'], ['--from', 'shed_jobs'], ['--from', 'café'], ['--from', 'shed/jobs'],
  ] as const) {
    const got = v.run('add', 'Buy twine', option, value);
    assert.deepEqual([got.code, v.tasks()], [2, was], `${option} ${value}: ${got.out}`);
    assert.match(got.err, new RegExp(option));
  }
  assert.equal(v.run('add', 'Buy twine', '--role', 'dz_2-a', '--from', 'shed-jobs-2').code, 0);
  assert.match(v.tasks(), /<code>dz_2-a added:2027-03-05 from:shed-jobs-2 [a-z0-9]{5}<\/code>/);
});

test('words are written so that they are read back as typed', (t) => {
  const v = tasksVault(t);
  assert.equal(v.run('add', 'Sand & <varnish>\nthe  "sill"').code, 0);
  assert.match(v.tasks(), /> Sand &amp; &lt;varnish&gt; the "sill" <code>/);
});

test('the same words, whatever their case and spaces, are not added twice', (t) => {
  const v = tasksVault(t, backlog({ Hands: [li('Dig the drain', 'zz9pa'), li('Buy twine', 'k4k4k', TICKED)] }), doneNote({ Done: [li('Oil the gate', 'done:2027-01-01 qq3zt', TICKED)] }));
  const was = v.tasks();
  const got = v.run('add', '  dig THE   drain ');
  assert.deepEqual([got.code, got.out, v.tasks()], [0, 'zz9pa already open, not added\n', was]);
  // a task that is done, filed or not, is no open one
  for (const words of ['Buy twine', 'Oil the gate']) assert.match(v.run('add', words).out, /^[a-z0-9]{5}\n$/, words);
});

test('a repeated call prints the ID the first one made', (t) => {
  const v = tasksVault(t);
  const first = v.run('add', 'Buy twine').out.trim();
  const once = v.tasks();
  v.at('2027-03-09T00:00:00Z');
  assert.equal(v.run('add', 'Buy twine').out, `${first} already open, not added\n`);
  assert.equal(v.tasks(), once);
});

test('--json says the ID and whether the task was added', (t) => {
  const v = tasksVault(t);
  const made = JSON.parse(v.run('add', 'Buy twine', '--json').out);
  assert.deepEqual([made.ok, made.results[0].what, made.results[0].words], [true, 'added', 'Buy twine']);
  const again = JSON.parse(v.run('add', 'buy twine', '--json').out);
  assert.deepEqual([again.id, again.results[0].what], [made.id, 'already open']);
});

test('the note keeps its line ends, its last line and an empty list on one line', (t) => {
  const was = '<!doctype html>\r\n<body>\r\n<h2>New</h2>\r\n<ul></ul>\r\n</body>';
  const v = tasksVault(t, was);
  const id = v.run('add', 'Buy twine').out.trim();
  assert.equal(v.tasks(), `<!doctype html>\r\n<body>\r\n<h2>New</h2>\r\n<ul>\r\n<li>${BOX} Buy twine <code>added:2027-03-05 ${id}</code></li>\r\n</ul>\r\n</body>`);
});

test('a section with no list gets one, under its line of text', (t) => {
  const was = '<!doctype html>\n<body>\n<h2>New</h2>\n<p>Captured.</p>\n<p></p>\n<h2>Hands</h2>\n</body>\n';
  const v = tasksVault(t, was);
  const id = v.run('add', 'Buy twine').out.trim();
  assert.equal(v.tasks(), was.replace('<p>Captured.</p>\n', `<p>Captured.</p>\n<ul>\n<li>${BOX} Buy twine <code>added:2027-03-05 ${id}</code></li>\n</ul>\n`));
});

test('nothing is written where the words, a value or the New heading will not do', (t) => {
  const v = tasksVault(t, backlog().replace('<h2>New</h2>', '<h2>Fresh</h2>'));
  const was = v.tasks();
  for (const [argv, code, why] of [
    [['Buy twine'], 1, /no heading "New"/],
    [['  '], 2, /no words/],
    [['Buy twine', '--due', '2027-02-30'], 2, /--due: not a date/],
    [['Buy twine', '--on', 'soon'], 2, /--on: not a date/],
    [['Buy twine', '--role', 'two words'], 2, /--role/],
    [['Buy twine', '--from', 'a b'], 2, /--from/],
    [['Buy twine', '--tag', 'a b'], 2, /--tag/],
  ] as const) {
    const got = v.run('add', ...argv);
    assert.equal(got.code, code, `${argv.join(' ')}: ${got.out}${got.err}`);
    assert.match(got.out + got.err, why);
  }
  assert.equal(v.tasks(), was);
});

test('a note that is missing or no web page stops the command', (t) => {
  for (const [tasks, done, why] of [
    [null, doneNote(), /Task Backlog\.html is missing/], [backlog(), null, /Tasks Done\.html is missing/],
    ['# Tasks\n\n- [ ] one\n', doneNote(), /Task Backlog\.html is no web page/], [backlog(), '\xff', /Tasks Done\.html/],
  ] as const) {
    const v = tasksVault(t, tasks, done);
    if (done === '\xff') v.write('projects/Tasks Done.html', Buffer.from([0x3c, 0xff, 0xfe]) as unknown as string);
    const got = v.run('add', 'Buy twine');
    assert.equal(got.code, 1, got.out + got.err);
    assert.match(got.out + got.err, why);
    if (tasks !== null) assert.equal(v.tasks(), tasks);
  }
});

test('--tasks and --tasks-done name other notes', (t) => {
  const v = tasksVault(t, null, null);
  v.write('Jobs.html', backlog());
  v.write('Jobs done.html', doneNote());
  assert.equal(v.run('add', 'Buy twine', '--tasks', 'Jobs.html', '--tasks-done', 'Jobs done.html').code, 0);
  assert.match(v.read('Jobs.html'), /Buy twine/);
  assert.equal(v.run('add', 'Buy rope', '--tasks', '../Jobs.html', '--tasks-done', 'Jobs done.html').code, 1);
});
