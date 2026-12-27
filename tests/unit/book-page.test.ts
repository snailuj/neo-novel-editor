// Reading a page before it is made into a book: what the window lists. Every page is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PageError, readPage, rowsAt, type Row } from '../../src/hoard/book/page.ts';

const note = (body: string, head = '<title>Tin Harbour</title>') => `<!doctype html>\n<meta charset="utf-8">\n${head}\n<body>\n${body}\n</body>\n`;
const read = (body: string, head?: string) => readPage(note(body, head), 'file name');
const rows = (body: string, level: number | null) => rowsAt(read(body), level);
/** Each row as "kind title words". */
const brief = (list: Row[]) => list.map((r) => `${r.kind} ${r.title ?? '-'} ${r.words}`);

test('only a whole HTML note is read: anything else throws a typed error', () => {
  for (const text of ['<p>a chapter of a book</p>', '# Markdown\n\nwords', '']) {
    assert.throws(() => readPage(text, 'x'), (err) => err instanceof PageError && err.code === 'not_a_note', text);
  }
  assert.equal(read('<p>words</p>').title, 'Tin Harbour');
});

test('the title is the words of the title element, and the fallback where there are none', () => {
  assert.equal(read('<p>a</p>', '<title>\n  Salt &amp; Rope\n</title>').title, 'Salt & Rope');
  assert.equal(read('<p>a</p>', '<title>  </title>').title, 'file name');
  assert.equal(read('<p>a</p>', '').title, 'file name');
  assert.equal(read('<svg><title>drawing</title></svg>', '').title, 'file name');
});

test('the word goal is the wg-word-goal property only when it is a positive whole number', () => {
  const goal = (value: string) => read('<p>a</p>', `<meta name="wg-word-goal" content="${value}">`).wordGoal;
  assert.equal(goal('80000'), 80000);
  for (const bad of ['0', '-5', '2.5', 'lots', '']) assert.equal(goal(bad), null, bad);
  assert.equal(read('<p>a</p>').wordGoal, null);
});

test("the page's own heading is the opening h1 that is the only h1 or has no words under it, and it counts in no level", () => {
  const only = read('<h1>Tin Harbour</h1>\n<p>before</p>\n<h2>One</h2>\n<p>a</p>\n<h2>Two</h2>\n<p>b</p>');
  assert.equal(only.ownHeading, 'Tin Harbour');
  assert.deepEqual(only.levels, [{ level: 2, count: 2 }]);
  const empty = read('<h1>Tin Harbour</h1>\n<hr>\n<h2>One</h2>\n<p>a</p>\n<h1>Old drafts</h1>\n<p>b</p>');
  assert.equal(empty.ownHeading, 'Tin Harbour');
  assert.deepEqual(empty.levels, [{ level: 1, count: 1 }, { level: 2, count: 1 }]);
  const chapters = read('<h1>One</h1>\n<p>words under it</p>\n<h1>Two</h1>\n<p>b</p>');
  assert.equal(chapters.ownHeading, null);
  assert.deepEqual(chapters.levels, [{ level: 1, count: 2 }]);
  const later = read('<h2>One</h2>\n<p>a</p>\n<h1>Two</h1>\n<p>b</p>');
  assert.equal(later.ownHeading, null);
});

const long = (n: number) => `<p>${'tide '.repeat(n)}</p>`;

test('the guess is the highest level with two headings and no section over 10,000 words', () => {
  // Act one holds its scene's one-word label and the words under it
  const acts = (words: number) => `<h2>Act one</h2><h3>a</h3>${long(words)}<h2>Act two</h2><h3>c</h3>${long(10)}<h3>d</h3>`;
  assert.equal(read(acts(9999)).guess, 2, '10,000 words in a section is not over');
  assert.equal(read(acts(10000)).guess, 3);
  assert.equal(read(`<h1>T</h1><h2>lone</h2>${long(3)}<h3>a</h3><h3>b</h3>`).guess, 3, 'one heading is no level to split on');
});

test('when every level is too long, the guess is the level with the most headings; with no heading it is null', () => {
  const page = read(`<h2>a</h2>${long(10001)}<h2>b</h2><h3>c</h3>${long(10001)}<h3>d</h3>${long(10001)}<h3>e</h3>`);
  assert.equal(page.guess, 3);
  assert.equal(read('<p>no heading at all</p>').guess, null);
  assert.equal(read('<h1>Tin Harbour</h1><p>words</p>').guess, null, "the page's own heading is nothing to split on");
});

test('a heading inside a quotation or a list item starts nothing: its words stay in the block', () => {
  const body = '<h2>One</h2><blockquote><h2>quoted head</h2></blockquote><ul><li><h2>listed head</h2></li></ul><h2>Two</h2><p>z</p>';
  assert.deepEqual(read(body).levels, [{ level: 2, count: 2 }]);
  assert.deepEqual(brief(rows(body, 2)), ['chapter One 4', 'chapter Two 1']);
});

test('headings above the level are parts, headings at it chapters, and words before the first chapter a chapter with no title', () => {
  const list = rows([
    // the opening h1 has nothing under it before the next one, so it stays on the page
    '<p>a b</p>', '<h1>Tin Harbour</h1>',
    '<h1>Book one</h1>', '<p>c</p>',
    '<h2>Low water</h2>', '<p>d e f</p>',
    '<h3>Dawn</h3>', '<p>g h i j</p>',
    '<h3>Noon</h3>',
    '<h4>a scene</h4>', '<p>k</p>',
    '<h2>High water</h2>',
    '<h3>Dusk</h3>', '<p>l m</p>',
    '<h1>Old drafts</h1>',
  ].join('\n'), 3);
  assert.deepEqual(brief(list), [
    'chapter - 2',
    'part Book one 0',
    'chapter - 1',
    'part Low water 0',
    'chapter - 3',
    'chapter Dawn 4',
    'chapter Noon 1',
    'part High water 0',
    'chapter Dusk 2',
    'part Old drafts 0',
  ]);
  const [preamble, book, loose, low, early, dawn, noon, high, dusk, old] = list;
  assert.deepEqual(list.map((r) => r.under), [null, null, book!.id, book!.id, low!.id, low!.id, low!.id, book!.id, high!.id, null]);
  assert.equal(new Set(list.map((r) => r.id)).size, list.length);
  assert.deepEqual([preamble, book, loose, early, dawn, noon, dusk, old].map((r) => r!.startsTicked), [true, true, true, true, true, true, true, false]);
});

test('a chapter with a title and no words starts unticked, and words-free stretches make no chapter', () => {
  const list = rows('<h2>Empty</h2>\n<hr>\n<h2>Full</h2><p>a</p>', 2);
  assert.deepEqual(list.map((r) => [r.title, r.words, r.startsTicked]), [['Empty', 0, false], ['Full', 1, true]]);
  assert.deepEqual(brief(rows('<hr><h2>One</h2><p>a</p>', 2)), ['chapter One 1']);
  assert.deepEqual(brief(rows('<h2></h2><p>a</p><h3> </h3><p>b</p>', 2)), ['chapter - 2'], 'a heading with no words is no heading');
});

test("a row's words are those that print in its chapter: no title, flag, footnote or marker", () => {
  const page = read([
    '<h2>One two</h2><h3>a flag here</h3><blockquote data-callout="n"><p>and here</p></blockquote>',
    '<h2>Three</h2><p>b c<sup><a href="#n">1</a></sup> d</p><h3>more</h3><ul><li>e</li></ul>',
    '<h2>Notes</h2><p id="n">1. f g h</p>',
  ].join(''));
  const all = rowsAt(page, 2);
  assert.deepEqual(all.map((r) => [r.title, r.words, r.startsTicked, r.changes.flags]), [['One two', 0, false, 2], ['Three', 4, true, 1], ['Notes', 0, false, 0]]);
  // a note no picked chapter refers to is words where it stands
  assert.deepEqual(rowsAt(page, 2, new Set([all[2]!.id])).map((r) => r.words), [0, 4, 4]);
});

test('a part starts ticked when a row under it does, at any depth, and a refused row never does', () => {
  const list = rows('<h1>T</h1><h1>A</h1><h2>B</h2><h3>c</h3><p>x</p><h2>D</h2><h3>e</h3><h1>F</h1><h3>g</h3><p>x <img src="y"></p><h1>H <img src="z"></h1><h3>i</h3><p>x</p>', 3);
  assert.deepEqual(list.filter((r) => r.startsTicked).map((r) => r.title), ['A', 'B', 'c', 'i']);
  assert.deepEqual(list.map((r) => r.title), ['A', 'B', 'c', 'D', 'e', 'F', 'g', 'H', 'i']);
});

test('a paragraph that is only a scene break is no words: it makes no chapter and does not keep a heading as a heading', () => {
  for (const mark of ['<p>***</p>', '<p> * * * </p>', '<pre>---</pre>', '<p>#</p>']) {
    assert.deepEqual(brief(rows(`<h2>Part</h2>${mark}<h3>One</h3><p>a</p>`, 3)), ['part Part 0', 'chapter One 1'], mark);
    assert.equal(read(`<h1>Tin</h1>${mark}<h1>Old</h1><p>a</p>`).ownHeading, 'Tin', mark);
  }
});

test('with no level to split on, the whole page is one chapter with no title', () => {
  assert.deepEqual(brief(rows('<p>one two</p><p>three</p>', null)), ['chapter - 3']);
  assert.deepEqual(brief(rows('<h3>a scene</h3><p>one</p>', null)), ['chapter - 1']);
  assert.deepEqual(brief(rows('<h2>a scene</h2><p>one</p><h2>more</h2>', null)), ['chapter - 1']);
});

test('the same page and level give the same row ids', () => {
  const html = note('<h2>One</h2><p>a</p><h2>Two</h2>');
  assert.deepEqual(rowsAt(readPage(html, 'x'), 2).map((r) => r.id), rowsAt(readPage(html, 'x'), 2).map((r) => r.id));
});

const refusal = (inner: string) => rows(`<h2>One</h2>\n${inner}\n<h2>Two</h2>\n<p>clean</p>`, 2).map((r) => r.refused);

test('a chapter holding a table, a picture, a typed mark or an unknown element is refused, and its neighbour is not', () => {
  const cases: [string, string, string][] = [
    ['<table><tr><td>cell</td></tr></table>', 'table', 'table'],
    ['<p>a <img src="x.png" alt=""></p>', 'picture', 'img'],
    ['<picture><source srcset="x"></picture>', 'picture', 'picture'],
    ['<svg viewBox="0 0 1 1"><path d="M0"/></svg>', 'picture', 'svg'],
    ['<video src="v"></video>', 'picture', 'video'],
    ['<audio src="a"></audio>', 'picture', 'audio'],
    ['<iframe src="f"></iframe>', 'picture', 'iframe'],
    ['<object data="o"></object>', 'picture', 'object'],
    ['<canvas></canvas>', 'picture', 'canvas'],
    ['<p>{++new words++}</p>', 'mark', 'insertion'],
    ['<p>{--old words--}</p>', 'mark', 'deletion'],
    ['<p>{~~old~&gt;new~~}</p>', 'mark', 'substitution'],
    ['<p>{==lit==}</p>', 'mark', 'highlight'],
    ['<p>{&gt;&gt;a comment&lt;&lt;}</p>', 'mark', 'comment'],
    ['<p>{=+from a machine+=}</p>', 'mark', 'insertion'],
    ['<p>a <kbd>key</kbd></p>', 'unknown', 'kbd'],
    ['<figure><figcaption>c</figcaption></figure>', 'unknown', 'figure'],
    ['<script>alert(1)</script>', 'unknown', 'script'],
    ['<title>drawing</title>', 'unknown', 'title'],
    ['<style>p {}</style>', 'unknown', 'style'],
    ['<template><p>x</p></template>', 'unknown', 'template'],
    ['<noscript>x</noscript>', 'unknown', 'noscript'],
    ['<p><input type="text"></p>', 'unknown', 'input'],
    ['<h3>a <img src="x"> scene</h3>', 'picture', 'img'],
  ];
  for (const [inner, why, what] of cases) assert.deepEqual(refusal(inner), [{ why, what }, null], inner);
});

test('every element the converter knows is let through, and a comment is not read', () => {
  const known = '<div><section><article><p><a href="a.html">a</a> <em>b</em> <i>c</i> <strong>d</strong> <b>e</b> <u>f</u> <s>g</s> <strike>h</strike> <del>i</del> <sub>j</sub> <sup>k</sup> <span>l</span> <mark>m</mark> <small>n</small> <code>o</code><br>p</p></article></section></div>'
    + '<h4>q</h4><h5>r</h5><h6>s</h6><ul><li><input type="checkbox"> t</li></ul><ol><li>u</li></ol><blockquote>v</blockquote><hr><pre>w</pre><!-- <table> {++no++} -->';
  assert.deepEqual(refusal(known), [null, null]);
});

test("a part is refused for what its own heading holds, not for what a chapter under it holds", () => {
  const list = rows('<h2>Part <img src="x"></h2><h3>a</h3><p>b</p><h2>Other</h2><h3>c</h3><table><tr><td>d</td></tr></table>', 3);
  assert.deepEqual(list.map((r) => [r.kind, r.refused?.why ?? null]), [['part', 'picture'], ['chapter', null], ['part', null], ['chapter', 'table']]);
});

test('each row says what the book will change: flags, links, lists and footnotes', () => {
  const list = rows([
    '<h2>One [[Here]]</h2>',
    '<h3>scene</h3>',
    '<p><a href="a.html">here</a> and [[There]] and [[Far|away]] <a id="anchor"></a></p>',
    '<blockquote data-callout="note"><p>aside</p></blockquote>',
    '<ul><li>a<ul><li>b</li></ul></li></ul><ol><li>c</li></ol>',
    '<p>walked<sup><a href="#n1">1</a></sup> on<sup><a href="#nowhere">2</a></sup></p>',
    '<h2>Two</h2>',
    '<p id="n1">1. a note</p>',
  ].join('\n'), 2);
  assert.deepEqual(list.map((r) => r.changes), [
    { flags: 2, links: 4, lists: 2, footnotes: 1 },
    { flags: 0, links: 0, lists: 0, footnotes: 0 },
  ]);
});

test('a chapter whose footnote holds something a book cannot is refused too', () => {
  const list = rows('<h2>One</h2><p>a<sup><a href="#n">1</a></sup></p><h2>Two</h2><div id="n">see <img src="x"></div>', 2);
  assert.deepEqual(list.map((r) => r.refused?.why ?? null), ['picture', 'picture']);
});
