// Rule: in the two task notes the tasks and their notes are the writer's own words, so no
// rule of prose style judges them; the headings and opening prose of those notes, and the
// same words on any other page, are judged as before.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteMarkdown } from '../../../src/librarian/html-note.ts';
import { checkNote } from '../../../src/librarian/lint.ts';
import { BACKLOG, BOX, DONE } from './tasks-support.ts';

const DASH = '\u2014';

const page = (lines: string[]) => [
  '<!doctype html>', '<meta charset="utf-8">', '<meta name="type" content="project">', '<title>T</title>', '<body>',
  ...lines, '</body>', '',
].join('\n');

/** The file lines each prose rule names, on the page at that path. */
function found(relpath: string, lines: string[]) {
  const findings = checkNote(relpath, noteMarkdown(page(lines)));
  const of = (rule: string) => findings.filter((f) => f.includes(`: ${rule} `)).map((f) => f.split(':')[1]);
  return { dash: of('BD2'), wrapped: of('BD3') };
}

/** The file line of the first of the lines holding `words`. */
const lineOf = (lines: string[], words: string) => String(page(lines).split('\n').findIndex((l) => l.includes(words)) + 1);

const WRITTEN = [
  `<h1>Backlog ${DASH} mine</h1>`,
  `<p>Opening ${DASH} prose.</p>`,
  '<ul>', `<li>Read first ${DASH} then add.</li>`, '</ul>',
  `<h2>New ${DASH} today</h2>`,
  '<ul>',
  `<li>${BOX} Fix the pipe ${DASH} soon <code>aaaa1</code></li>`,
  `<li><p>${BOX} Typed in the editor ${DASH} so</p></li>`,
  `<li>${BOX} Build ${DASH} the shed <code>bbbb1</code>`,
  '<ul>', `<li>a note ${DASH} under it</li>`, '<li>one line of it</li>', '<li><p>and a paragraph</p>', `<p>then another ${DASH} one</p>`, '</li>', '</ul></li>',
  '</ul>',
  `<h2>Later ${DASH} on</h2>`,
  '<ul>', `<li>${BOX} Last one <code>cccc1</code></li></ul>`, '<p>Said under the list.</p>',
];

test('no prose rule judges a task or its note in either task note', () => {
  for (const relpath of [BACKLOG, DONE]) {
    const got = found(relpath, WRITTEN);
    assert.deepEqual(got.dash, ['Backlog', 'Opening', 'Read first', 'New', 'Later'].map((w) => lineOf(WRITTEN, `${w} `)), relpath);
    assert.deepEqual(got.wrapped, [], relpath);
  }
});

test('the same lines on another page are judged', () => {
  for (const relpath of ['projects/Garden.html', 'projects/Old Task Backlog.html']) {
    const got = found(relpath, WRITTEN);
    assert.ok(got.dash.includes(lineOf(WRITTEN, 'a note ')), relpath);
    assert.ok(got.dash.includes(lineOf(WRITTEN, 'Typed in')), relpath);
    assert.deepEqual(got.wrapped, [lineOf(WRITTEN, 'Last one')], relpath);
  }
});

test('opening prose of a task note wrapped over two paragraph lines is still found', () => {
  const lines = ['<h1>T</h1>', '<h2>New</h2>', '<p>One line of it</p>', '<p>and the rest.</p>'];
  assert.deepEqual(found(BACKLOG, lines).wrapped, [lineOf(lines, 'One line')]);
});

test('a lone quote mark in a task does not hide the prose after it', () => {
  const lines = ['<h1>T</h1>', '<h2>New</h2>', '<ul>', `<li>${BOX} Cut the 6" pipe <code>aaaa1</code></li>`, '</ul>', `<h2>Later ${DASH} on</h2>`];
  assert.deepEqual(found(BACKLOG, lines).dash, [lineOf(lines, 'Later ')]);
});
