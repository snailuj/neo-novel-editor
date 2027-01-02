// Rule: a task note is read as format.md says, in every shape a hand or the note editor
// leaves: which lines are tasks, whose they are, their words and their tail.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseNote } from '../../../src/librarian/tasks/parse.ts';

const note = (...body: string[]) => `<!doctype html>\n<title>Task Backlog</title>\n<body>\n${body.join('\n')}\n</body>\n`;
const section = (heading: string, ...items: string[]) => [`<h2>${heading}</h2>`, '<p>What it is for.</p>', '<ul>', ...items, '</ul>'];
const box = '<input type="checkbox">';
const one = (line: string) => parseNote(note(...section('New', line))).items[0]!;

test('a task line gives its words and its tail in parts', () => {
  const got = one(`<li>${box} Mend the kite <code>family maker #yard/shed added:2027-01-02 from:duet planned:2027-01-03 due:2027-02-07 4kgk8</code></li>`);
  assert.equal(got.words, 'Mend the kite');
  assert.equal(got.task, true);
  assert.equal(got.ticked, false);
  assert.equal(got.heading, 'New');
  assert.deepEqual(got.tail, {
    id: '4kgk8', roles: ['family', 'maker'], tags: ['#yard/shed'],
    dates: { added: '2027-01-02', planned: '2027-01-03', due: '2027-02-07' }, from: 'duet', other: [],
  });
});

test('only the last code, at the end of the words and ending in an ID, is the tail', () => {
  for (const [line, words, id] of [
    ['Run <code>npm ci</code>', 'Run npm ci', null],
    ['Read <code>ab12c</code> twice', 'Read ab12c twice', null],
    ['Run <code>npm ci</code> <code>qq3zt</code>', 'Run npm ci', 'qq3zt'],
    ['Date it <code>due:2027-02-07</code>', 'Date it due:2027-02-07', null],
    ['Old one <code>family added:2026-01-01 K7</code>', 'Old one', 'K7'],
    ['Bold <em><code>qq3zt</code></em>', 'Bold', 'qq3zt'],
    ['Fish &amp; chips <a href="Tide.html">tonight</a>', 'Fish & chips tonight', null],
    ['Two<br>lines', 'Two lines', null],
  ] as const) {
    const got = one(`<li>${box} ${line}</li>`);
    assert.deepEqual([got.words, got.tail?.id ?? null], [words, id], line);
  }
});

test('an older ID of 6 characters is an ID with no date beside it, as the vault\'s gate reads it', () => {
  for (const [line, words, id] of [
    ['Mend the net <code>abc6de</code>', 'Mend the net', 'abc6de'],
    ['Mend the net <code>family #yard abc6de</code>', 'Mend the net', 'abc6de'],
    ['Mend the net <code>abc6def</code>', 'Mend the net abc6def', null],
    ['Mend the net <code>ab6d</code>', 'Mend the net ab6d', null],
  ] as const) {
    const got = one(`<li>${box} ${line}</li>`);
    assert.deepEqual([got.words, got.tail?.id ?? null], [words, id], line);
  }
});

test('a code with no date, #tag or from: is a tail only when its ID has a digit or is a listed old one', () => {
  for (const [line, words, id, old] of [
    ['Learn <code>git stash</code>', 'Learn git stash', null, []],
    ['Learn <code>npm start</code>', 'Learn npm start', null, []],
    ['Learn <code>stash</code>', 'Learn stash', null, []],
    ['Read <code>config</code>', 'Read config', null, []],
    ['Read <code>ab1def</code>', 'Read', 'ab1def', []],
    ['Buy <code>family ab1de</code>', 'Buy', 'ab1de', []],
    ['Buy <code>family abcde</code>', 'Buy family abcde', null, []],
    ['Buy <code>due:2027-01-02 abcde</code>', 'Buy', 'abcde', []],
    ['Buy <code>#yard abcde</code>', 'Buy', 'abcde', []],
    ['Buy <code>from:duet abcde</code>', 'Buy', 'abcde', []],
    ['Buy <code>abcde</code>', 'Buy', 'abcde', ['abcde']],
    ['Buy <code>family abcde</code>', 'Buy', 'abcde', ['abcde']],
    ['Learn <code>stash</code>', 'Learn stash', null, ['abcde']],
  ] as const) {
    const got = parseNote(note(...section('New', `<li>${box} ${line}</li>`)), new Set<string>(old)).items[0]!;
    assert.deepEqual([got.words, got.tail?.id ?? null], [words, id], `${line} ${old.join()}`);
  }
});

test('a task is read in the shapes a person\'s editing leaves', () => {
  for (const [line, ticked] of [
    ['<li><input checked type="checkbox"> Oil the gate <code>qq3zt</code></li>', true],
    ['<li><input type="checkbox" checked=""> Oil the gate <code>qq3zt</code></li>', true],
    ['<li><input type=checkbox CHECKED/> Oil the gate <code>qq3zt</code></li>', true],
    ['<li><input type="checkbox" data-checked="no">Oil the gate <code>qq3zt</code></li>', false],
    ['<li><p><input type="checkbox"> Oil the gate <code>qq3zt</code></p></li>', false],
    ['<li class="x">  <input  type="checkbox" >   Oil   the&nbsp;gate   <code>qq3zt</code>  </li>', false],
  ] as const) {
    const got = one(line);
    assert.deepEqual([got.task, got.words, got.tail?.id, got.ticked, got.unclear], [true, 'Oil the gate', 'qq3zt', ticked, false], line);
  }
});

test('sub-tasks and notes hang under their parent, to any depth', () => {
  const doc = parseNote(note(...section('Hands',
    `<li>${box} Build the shed <code>aaaa1</code>`, '<ul>', '<li>Timber is at the yard</li>',
    `<li>${box} Pour the slab <code>aaaa2</code>`, '<ul>', `<li>${box} Hire the mixer <code>aaaa3</code></li>`, '</ul></li>', '</ul></li>',
    `<li>${box} Sweep <code>aaaa4</code></li>`)));
  assert.deepEqual(doc.items.map((i) => i.words), ['Build the shed', 'Sweep']);
  const [shed] = doc.items;
  assert.deepEqual(shed!.children.map((i) => [i.words, i.task]), [['Timber is at the yard', false], ['Pour the slab', true]]);
  assert.equal(shed!.children[1]!.children[0]!.words, 'Hire the mixer');
  assert.deepEqual(doc.sections.map((s) => s.heading), ['Hands']);
  assert.equal(doc.unread, 0);
});

test('what cannot be understood is marked, and counted', () => {
  const unclear = (...items: string[]) => parseNote(note(...section('New', ...items)));
  for (const [lines, name] of [
    [[`<li>${box} never closed`], 'no end tag'],
    [[`<li>${box} one</li><li>${box} two</li>`], 'two on a line'],
    [[`<li>${box} one ${box} two</li>`], 'two boxes'],
    [[`<li>${box} open <code>qq3zt</li>`], 'unclosed inline'],
    [[`<li>${box} words`, '<ul>', '<li>note</li>', '</ul> more words</li>'], 'words after the list'],
    [[`<li>words ${box}</li>`], 'box after words'],
  ] as const) {
    const doc = unclear(...lines);
    assert.equal(doc.items[0]!.unclear, true, name);
    assert.ok(doc.unread > 0, name);
  }
  assert.equal(parseNote(note(...section('New', `<li>${box} fine</li>`), '<p>A stray paragraph.</p>', '<p></p>')).unread, 1);
});

test('a task in a comment is no task', () => {
  const doc = parseNote(note(...section('New', `<!-- <li>${box} old</li> -->`, `<li>${box} new</li>`)));
  assert.deepEqual(doc.items.map((i) => i.words), ['new']);
  assert.equal(doc.unread, 0);
});
