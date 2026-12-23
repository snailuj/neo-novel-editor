// Rules of link repair over ordinary HTML notes, carried over from hoard's test_relink.py
// where hoard had the rule. Every note is made up, and every expected file is written by hand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noteProperties } from '../../../src/librarian/html-note.ts';
import {
  type HtmlOptions, applyRewrites, assertSameWords, pageFinder, rewriteHtml,
} from '../../../src/librarian/relink-html.ts';
import { type Owner, type Target } from '../../../src/librarian/relink.ts';
import type { Note } from '../../../src/librarian/vault.ts';

const NOTES: Note[] = [
  ['lore/Harbour.html', '---\naliases: [The Quay]\n---\n'],
  ['lore/Storm Gate.html', ''],
  ['lore/Salt & Sea.html', ''],
  ["lore/Gull's Stair.html", ''],
  ['lore/Kirāṇeḥ.html', ''],
  ['lore/tides/Spring.html', ''],
  ['lore/neaps/Spring.html', ''],
  ['sources/Tide Table.html', '---\naliases: [Almanac]\n---\n'],
  ['_deprecated/Breakwater.md', ''],
  ['_deprecated/2026-mole.md', '---\naliases: [Mole]\n---\n'],
  ['_tasks/rota.md', '---\naliases: [Duty Rota]\n---\n'],
  ['lore/A.html', '---\naliases: [Slip]\n---\n'],
  ['lore/B.html', '---\naliases: [Slip]\n---\n'],
];
const ATTACHMENTS = ['sources/chart.png'];
const FILES = new Set([...NOTES.map(([rel]) => rel), ...ATTACHMENTS]);

const FIND = pageFinder(NOTES, ATTACHMENTS);

const run = (relpath: string, html: string, more: Partial<HtmlOptions> = {}) =>
  rewriteHtml(relpath, html, { mapping: new Map(), find: FIND, exists: (rel) => FILES.has(rel), ...more });

const page = (body: string, head = '') => `<!doctype html>\n<meta charset="utf-8">\n<title>[[Harbour]]</title>\n${head}<body>\n${body}\n</body>\n`;

/** The body after the run, and the notes left, over a page in lore/. */
function body(words: string, more: Partial<HtmlOptions> = {}, relpath = 'lore/X.html') {
  const got = run(relpath, page(words), more);
  assert.equal(got.text.startsWith(page('').split('<body>')[0]!), true, 'the head is as it was');
  return { text: got.text.slice(page('').indexOf('<body>') + 7, -'\n</body>\n'.length), notes: got.notes, rewrites: got.rewrites };
}

const mapped = (entries: Record<string, Target>) => ({ mapping: new Map(Object.entries(entries)) });
const swap = (name: string, display?: string): Target => (display === undefined ? { name, pipe: false } : { name, pipe: false, display });

// --- typed links ------------------------------------------------------------------------

test('a typed link whose name has a page becomes a link to it that reads as before', () => {
  const cases: [typed: string, link: string][] = [
    ['[[Storm Gate]]', '<a href="Storm%20Gate.html">Storm Gate</a>'],
    ['[[storm gate]]', '<a href="Storm%20Gate.html">storm gate</a>'],
    ['[[ Storm Gate ]]', '<a href="Storm%20Gate.html">Storm Gate</a>'],
    ['[[Storm Gate#Iron Hinge]]', '<a href="Storm%20Gate.html#Iron%20Hinge">Storm Gate#Iron Hinge</a>'],
    ['[[Storm Gate|the <em>old</em> gate]]', '<a href="Storm%20Gate.html">the <em>old</em> gate</a>'],
    ['[[Storm Gate| the gate ]]', '<a href="Storm%20Gate.html"> the gate </a>'],
    ['[[Storm Gate|]]', '<a href="Storm%20Gate.html">Storm Gate</a>'],
    ['[[Storm Gate\\|the gate]]', '<a href="Storm%20Gate.html">the gate</a>'],
    ['[[Storm Gate|see <code>x[[y]]</code>]]', '<a href="Storm%20Gate.html">see <code>x[[y]]</code></a>'],
    ['[[Storm Gate|two<br>lines]]', '<a href="Storm%20Gate.html">two<br>lines</a>'],
    ['[[lore/Storm Gate]]', '<a href="Storm%20Gate.html">lore/Storm Gate</a>'],
    ['[[Salt &amp; Sea]]', '<a href="Salt%20%26%20Sea.html">Salt &amp; Sea</a>'],
    ['[[Gull&#39;s Stair]]', "<a href=\"Gull's%20Stair.html\">Gull&#39;s Stair</a>"],
    [`[[${'Kirāṇeḥ'.normalize('NFD')}]]`, `<a href="Kir%C4%81%E1%B9%87e%E1%B8%A5.html">${'Kirāṇeḥ'.normalize('NFD')}</a>`],
    ['[[The Quay]]', '<a href="Harbour.html">The Quay</a>'],
    ['[[The Quay|the quay]]', '<a href="Harbour.html">the quay</a>'],
    ['[[Tide Table]]', '<a href="../sources/Tide%20Table.html">Tide Table</a>'],
    ['[[tides/Spring]]', '<a href="tides/Spring.html">tides/Spring</a>'],
    ['[[chart.png]]', '<a href="../sources/chart.png">chart.png</a>'],
  ];
  for (const [typed, link] of cases) {
    const got = body(`<p>By ${typed}, then.</p>`);
    assert.equal(got.text, `<p>By ${link}, then.</p>`, typed);
    assert.deepEqual(got.notes, [], typed);
  }
});

test('typed links are rewritten in every kind of block, and the report names each line', () => {
  const words = '<h2>[[Harbour]]</h2>\n<ul>\n<li>[[Storm Gate]] and [[The Quay]]</li>\n</ul>\n<table>\n<tr><td>[[Harbour]]</td></tr>\n</table>';
  const got = body(words);
  assert.equal(got.text, '<h2><a href="Harbour.html">Harbour</a></h2>\n<ul>\n<li><a href="Storm%20Gate.html">Storm Gate</a> and <a href="Harbour.html">The Quay</a></li>\n</ul>\n<table>\n<tr><td><a href="Harbour.html">Harbour</a></td></tr>\n</table>');
  assert.deepEqual(got.rewrites.map((r) => [r.relpath, r.lineno, r.where, r.owner, r.old, r.new]).slice(1, 2), [
    ['lore/X.html', 7, 'body', 'librarian', '[[Storm Gate]]', '<a href="Storm%20Gate.html">Storm Gate</a>']]);
  assert.deepEqual(got.rewrites.map((r) => r.lineno), [5, 7, 7, 10]);
});

test('brackets in code, pre, a comment, an attribute, a script or another link are left alone', () => {
  const inert = [
    '<p><code>[[Harbour]]</code></p>',
    '<pre>\n[[Harbour]]\n</pre>',
    '<pre><code>[[Harbour]]</code></pre>',
    '<!-- [[Harbour]] -->',
    '<p title="[[Harbour]]">words</p>',
    '<script>x = "[[Harbour]]";</script>',
    '<p><a href="https://example.org">see [[Harbour]]</a></p>',
    '<p>[<!-- -->[Harbour]]</p>',
    '<p><code>[[</code>Harbour]]</p>',
  ];
  const got = body([...inert, '<p>[[Harbour]]</p>'].join('\n'));
  assert.equal(got.text, [...inert, '<p><a href="Harbour.html">Harbour</a></p>'].join('\n'));
  assert.equal(got.rewrites.length, 1);
  assert.deepEqual(got.notes, []);
});

test('a typed link that cannot be followed is left, and reported where someone must act', () => {
  const cases: [words: string, note: string | null][] = [
    ['[[Nowhere]]', null],
    ['![[chart.png]]', '![[chart.png]] is an embed, which no link stands for'],
    ['[[Spring]]', '[[Spring]] names more than one page'],
    ['[[Slip]]', '[[Slip]] names more than one page'],
    ['[[Breakwater]]', '[[Breakwater]] leads into _deprecated/'],
    ['[[Mole]]', '[[Mole]] leads into _deprecated/'],
    ['[[Duty Rota]]', "[[Duty Rota]] is an alias of a page outside the librarian's folders"],
    ['[<b>[Harbour]]</b>', '[<b>[Harbour]] has markup inside its brackets'],
    ['<em>[[Harbour|the</em> quay]]', '[[Harbour|the</em> quay]] has markup inside its brackets'],
    ['[[Harbour|<a href="https://example.org">x</a>]]', '[[Harbour|<a href="https://example.org">x</a>]] has a link inside it'],
  ];
  for (const [words, note] of cases) {
    const got = body(`<p>${words}</p>`);
    assert.equal(got.text, `<p>${words}</p>`, words);
    assert.deepEqual(got.notes, note === null ? [] : [`lore/X.html:5: not rewritten: ${note}`], words);
  }
});

// --- links by address -------------------------------------------------------------------

test('a link to a note that is not there is led to the page of its name, its words byte for byte', () => {
  const cases: [from: string, to: string][] = [
    ['<a href="old/Storm%20Gate.html">the <em>gate</em></a>', '<a href="Storm%20Gate.html">the <em>gate</em></a>'],
    ['<a href="Storm%20Gate.md#Iron%20Hinge">x &amp; y</a>', '<a href="Storm%20Gate.html#Iron%20Hinge">x &amp; y</a>'],
    ['<a class="far" href=\'../Storm%20Gate.html\' title="href=x">x</a>', '<a class="far" href=\'Storm%20Gate.html\' title="href=x">x</a>'],
    ['<a href=../Storm%20Gate.html>x</a>', '<a href="Storm%20Gate.html">x</a>'],
    ['<a href="Tide%20Table.html">x</a>', '<a href="../sources/Tide%20Table.html">x</a>'],
    ['<a href="Almanac.html#**LOW**">x</a>', '<a href="../sources/Tide%20Table.html#**LOW**">x</a>'],
    ["<a href=\"Gull&#39;s%20Stair.md\">x</a>", '<a href="Gull\'s%20Stair.html">x</a>'],
  ];
  for (const [from, to] of cases) {
    const got = body(`<p>By ${from}.</p>`);
    assert.equal(got.text, `<p>By ${to}.</p>`, from);
    assert.deepEqual(got.notes, [], from);
  }
});

test('a link that is there, or leads out of the notes, stays; one with no page to go to is reported', () => {
  const fine = ['<a href="Harbour.html">x</a>', '<a href="../_tasks/rota.md">x</a>', '<a href="https://example.org/Harbour.html">x</a>',
    '<a href="#Harbour">x</a>', '<a href="/abs/Harbour.html">x</a>', '<a href="Nowhere.pdf">x</a>', '<a name="top">x</a>',
    '<!-- <a href="old/Harbour.html">x</a> -->'];
  const got = body(`<p>${fine.join(' ')}</p>`);
  assert.equal(got.text, `<p>${fine.join(' ')}</p>`);
  assert.deepEqual(got.notes, []);
  const lost: [link: string, why: string][] = [
    ['<a href="Nowhere.html">', 'leads to no page'],
    ['<a href="old/Spring.html">', 'names more than one page'],
    ['<a href="old/Breakwater.html">', 'leads into _deprecated/'],
  ];
  for (const [open, why] of lost) {
    const left = body(`<p>${open}x</a></p>`);
    assert.equal(left.text, `<p>${open}x</a></p>`, open);
    assert.deepEqual(left.notes, [`lore/X.html:5: not rewritten: ${open} ${why}`], open);
  }
});

// An <a> ends where a browser ends it: at the next <a, and one never closed with its block.
test('no run of relink writes a word twice: one <a> never takes in another', () => {
  const lore = (name: string) => `../../lore/${name}.html`;
  const cases: [was: string, now: string, more?: Partial<HtmlOptions>][] = [
    ['<p><a href="../Harbour.html">one <a href="../Storm%20Gate.html">two</a> three</a></p>',
      `<p><a href="${lore('Harbour')}">one <a href="${lore('Storm%20Gate')}">two</a> three</a></p>`],
    ['<p><a href="../writing/Harbour.html">one</p>\n<p>mid [[Harbour]]</p>\n<p><a href="../writing/Storm%20Gate.html">two</a> end</p>',
      `<p><a href="${lore('Harbour')}">one</p>\n<p>mid <a href="${lore('Harbour')}">Harbour</a></p>\n<p><a href="${lore('Storm%20Gate')}">two</a> end</p>`],
    ['<p><a href="Gate.html">Gate</p>\n<p>the Gate stands</p>',
      `<p><a href="${lore('Storm%20Gate')}">Storm Gate</p>\n<p>the Gate stands</p>`, mapped({ Gate: swap('Storm Gate') })],
    ['<p><a href="Gate.html">Gate</p>\n<p>the Gate stands</p>',
      '<p>[[Sea Door]]</p>\n<p>the Gate stands</p>', mapped({ Gate: swap('Sea Door') })],
    ['<p><a href="Gate.html">Gate<a href="Gate.html">Gate</a></p>',
      '<p>[[Sea Door]][[Sea Door]]</p>', mapped({ Gate: swap('Sea Door') })],
  ];
  for (const [was, now, more] of cases) {
    const got = run('projects/w/Z.html', page(was), more);
    assert.equal(got.text, page(now), was);
    assert.deepEqual(got.notes, [], was);
  }
});

// It may be a working link to a file beside the library, and a page of the same name here is another page.
test('a link that climbs out of the library is never led to a page of its name', () => {
  const beside = new Set([...FILES, '../bsite/Harbour.html']);
  const there = { exists: (rel: string) => beside.has(rel), ...mapped({ Harbour: swap('Storm Gate') }) };
  const working = '<a href="../../bsite/Harbour.html">Harbour</a>';
  assert.deepEqual(body(`<p>${working}</p>`, there), { text: `<p>${working}</p>`, notes: [], rewrites: [] });
  const gone = ['<a href="../../bsite/Storm%20Gate.html">', '<a href="../../../lore/Harbour.html">'];
  for (const open of gone) {
    const got = body(`<p>${open}x</a></p>`, there);
    assert.equal(got.text, `<p>${open}x</a></p>`, open);
    assert.deepEqual(got.notes, [`lore/X.html:5: not rewritten: ${open} leads outside the library, to no file`], open);
  }
  const topic = '<link rel="topic" href="../../bsite/Harbour.html">\n<link rel="topic" href="../../old/Harbour.html">\n';
  const got = run('lore/X.html', page('<p>x</p>', topic), there);
  assert.equal(got.text, page('<p>x</p>', topic));
  assert.deepEqual(got.notes, ['lore/X.html:5: not rewritten: <link rel="topic" href="../../old/Harbour.html"> leads outside the library, to no file']);
});

// --- topics -----------------------------------------------------------------------------

const topics = (head: string, more: Partial<HtmlOptions> = {}) => {
  const got = run('lore/X.html', page('<p>x</p>', head), more);
  return { head: got.text.slice(got.text.indexOf('</title>\n') + 9, got.text.indexOf('<body>')), ...got };
};

test('a topic whose page exists is a link to it, and one whose page is missing stays a name', () => {
  const got = topics('<meta name="topics" content="[[storm gate]]">\n<meta name="topics" content="[[Nowhere]]">\n<meta name="topics" content="[[The Quay]]">\n<meta name="topics" content="tides">\n');
  assert.equal(got.head, '<link rel="topic" href="Storm%20Gate.html">\n<meta name="topics" content="[[Nowhere]]">\n<link rel="topic" href="Harbour.html">\n<meta name="topics" content="tides">\n');
  assert.deepEqual(got.rewrites.map((r) => [r.lineno, r.where, r.owner]), [[4, 'topics', 'librarian'], [6, 'topics', 'librarian']]);
  assert.deepEqual(got.notes, []);
  const moved = topics('<link rel="topic" href="old/Storm%20Gate.html">\n<link rel="topic" href="Harbour.html">\n');
  assert.equal(moved.head, '<link rel="topic" href="Storm%20Gate.html">\n<link rel="topic" href="Harbour.html">\n');
  assert.equal(moved.rewrites.length, 1);
  const stuck = topics('<meta name="topics" content="[[Harbour|the quay]]">\n<meta name="topics" content="[[Spring]]">\n<link rel="topic" href="Nowhere.html">\n');
  assert.deepEqual(stuck.rewrites, []);
  assert.deepEqual(stuck.notes, [
    'lore/X.html:4: not rewritten: topic [[Harbour|the quay]] is more than a name; edit it by hand',
    'lore/X.html:5: not rewritten: [[Spring]] names more than one page',
    'lore/X.html:6: not rewritten: <link rel="topic" href="Nowhere.html"> leads to no page',
  ]);
});

test('no topic is lost to a rewrite: only a note is linked, so every topic still reads back', () => {
  const read = (html: string) => noteProperties(html)['topics'];
  const named = '<meta name="topics" content="[[chart.png]]">\n<meta name="topics" content="[[chart.png|the chart]]">\n';
  const kept = run('lore/X.html', page('<p>[[chart.png]]</p>', named));
  assert.equal(kept.text, page('<p><a href="../sources/chart.png">chart.png</a></p>', named));
  assert.deepEqual(kept.notes, []);
  assert.deepEqual(read(kept.text), ['[[chart.png]]', '[[chart.png|the chart]]']);
  // a Markdown note is a note, and its link reads back
  const markdown = topics('<meta name="topics" content="[[rota]]">\n');
  assert.equal(markdown.head, '<link rel="topic" href="../_tasks/rota.md">\n');
  assert.deepEqual(read(markdown.text), ['[[rota]]']);
  const onto = mapped({ Gate: swap('chart.png'), Quay: swap('chart.png') });
  const moved = topics('<meta name="topics" content="[[Gate]]">\n<link rel="topic" href="Quay.html">\n', onto);
  assert.equal(moved.head, '<meta name="topics" content="[[chart.png]]">\n<meta name="topics" content="[[chart.png]]">\n');
  assert.deepEqual(read(moved.text), ['[[chart.png]]', '[[chart.png]]']);
  const stale = '<link rel="topic" href="old/chart.png.html">\n';
  const left = run('lore/X.html', page('<p>x</p>', stale));
  assert.equal(left.text, page('<p>x</p>', stale));
  assert.deepEqual(left.notes, ['lore/X.html:4: not rewritten: <link rel="topic" href="old/chart.png.html"> leads to no page']);
});

// --- maps -------------------------------------------------------------------------------

test('a rename swaps the target, and the words too where they were just the old name', () => {
  const rename = mapped({ Gate: swap('Storm Gate') });
  const cases: [from: string, to: string][] = [
    ['[[Gate]]', '<a href="Storm%20Gate.html">Storm Gate</a>'],
    ['[[Gate|Gate]]', '<a href="Storm%20Gate.html">Storm Gate</a>'],
    ['[[Gate|<em>Gate</em>]]', '<a href="Storm%20Gate.html"><em>Storm Gate</em></a>'],
    ['[[Gate|the Gate]]', '<a href="Storm%20Gate.html">the Gate</a>'],
    ['[[Gate#Hinge]]', '<a href="Storm%20Gate.html#Hinge">Storm Gate#Hinge</a>'],
    ['<a href="Gate.html">Gate</a>', '<a href="Storm%20Gate.html">Storm Gate</a>'],
    ['<a href="old/Gate.md"> <b>Gate</b> </a>', '<a href="Storm%20Gate.html"> <b>Storm Gate</b> </a>'],
    ['<a href="Gate.html#Hinge">Gate#Hinge</a>', '<a href="Storm%20Gate.html#Hinge">Storm Gate#Hinge</a>'],
    ['<a href="Gate.html">the gate</a>', '<a href="Storm%20Gate.html">the gate</a>'],
    ['<a href="Gate.html">gate</a>', '<a href="Storm%20Gate.html">gate</a>'],
    ['![[Gate]]', '![[Storm Gate]]'],
    ['![[Gate|300]]', '![[Storm Gate|300]]'],
    ['[[<em>Gate</em>]]', '<a href="Storm%20Gate.html"><em>Storm Gate</em></a>'],
  ];
  for (const [from, to] of cases) assert.equal(body(`<p>${from}</p>`, rename).text, `<p>${to}</p>`, from);
  const split = body('<p><a href="Gate.html"><em>Ga</em>te</a></p>', rename);
  assert.equal(split.text, '<p><a href="Storm%20Gate.html"><em>Ga</em>te</a></p>');
  assert.deepEqual(split.notes, ['lore/X.html:5: the words <em>Ga</em>te keep the old name: markup splits it']);
  // a space written as an entity is the writer's: the words stay rather than lose it
  const padded = body('<p><a href="Gate.html">Gate&nbsp;</a>then</p>', rename);
  assert.equal(padded.text, '<p><a href="Storm%20Gate.html">Gate&nbsp;</a>then</p>');
  assert.deepEqual(padded.notes, ['lore/X.html:5: the words Gate&nbsp; keep the old name: markup splits it']);
});

test('a merge keeps the words shown, and a short name replaces them only where they were the old name', () => {
  const merge = mapped({ Gate: { name: 'Storm Gate', pipe: true } });
  assert.equal(body('<p>[[Gate]] <a href="Gate.html">Gate</a></p>', merge).text,
    '<p><a href="Storm%20Gate.html">Gate</a> <a href="Storm%20Gate.html">Gate</a></p>');
  const short = mapped({ Gate: swap('Storm Gate', 'the Gate') });
  assert.equal(body('<p>[[Gate]] <a href="Gate.html">Gate</a> [[Gate|a door]] <a href="Gate.html">a door</a></p>', short).text,
    '<p><a href="Storm%20Gate.html">the Gate</a> <a href="Storm%20Gate.html">the Gate</a> <a href="Storm%20Gate.html">a door</a> <a href="Storm%20Gate.html">a door</a></p>');
});

test('a rename to a name with no page leaves a typed link, and turns a link by address into one', () => {
  const rename = mapped({ Gate: swap('Sea Door'), Quay: { name: 'Jetty', pipe: true }, 'Old Stair': swap('New Stair', 'the Stair') });
  const cases: [from: string, to: string][] = [
    ['[[Gate]]', '[[Sea Door]]'],
    ['[[Gate|the <em>gate</em>]]', '[[Sea Door|the <em>gate</em>]]'],
    ['[[Gate#Hinge]]', '[[Sea Door#Hinge]]'],
    ['[[Quay]]', '[[Jetty|Quay]]'],
    ['[[Old Stair]]', '[[New Stair|the Stair]]'],
    ['<a href="old/Gate.html">Gate</a>', '[[Sea Door]]'],
    ['<a href="old/Gate.html#Hinge">Gate#Hinge</a>', '[[Sea Door#Hinge]]'],
    ['<a href="old/Gate.html">that <b>door</b></a>', '[[Sea Door|that <b>door</b>]]'],
  ];
  for (const [from, to] of cases) assert.equal(body(`<p>${from}</p>`, rename).text, `<p>${to}</p>`, from);
  const stuck = body('<p><a href="Gate.html">[x]</a> <code><a href="Gate.html">y</a></code></p>', rename);
  assert.equal(stuck.text, '<p><a href="Gate.html">[x]</a> <code><a href="Gate.html">y</a></code></p>');
  assert.deepEqual(stuck.notes, ['<a href="Gate.html">', '<a href="Gate.html">'].map((open) =>
    `lore/X.html:5: not rewritten: ${open} cannot be written as a typed link; edit it by hand`));
  const nested = body('<p>[[Harbour|<a href="Gate.html">y</a>]]</p>', rename);
  assert.equal(nested.text, '<p>[[Harbour|<a href="Gate.html">y</a>]]</p>');
  assert.deepEqual(nested.rewrites, []);
});

test('a link whose words no typed link can hold is reported, and the run goes on', () => {
  const rename = mapped({ Gate: swap('Sea Door') });
  const held = [
    '<p><a href="Gate.html"><em>the gate</p>', // a tag left open where the <a> ends with its block
    '<div><a href="Gate.html"><div>the gate</div></a></div>',
    '<div><a href="Gate.html">the<p>gate</p></a></div>',
    '<p><a href="Gate.html"></a></p>', // no words: a typed link would show its name
    '<p><a href="Gate.html">the]] gate</a></p>', // the typed link would end at the words' own ]]
  ];
  for (const words of held) {
    const got = body(`${words}\n<p>[[Gate]]</p>`, rename);
    assert.equal(got.text, `${words}\n<p>[[Sea Door]]</p>`, words);
    assert.deepEqual(got.notes, ['lore/X.html:5: not rewritten: <a href="Gate.html"> cannot be written as a typed link; edit it by hand'], words);
  }
});

// In its place a typed link must read as itself: what was typed beside it would otherwise take it in.
test('a link that brackets typed beside it would take in is reported, and the run goes on', () => {
  const rename = mapped({ Gate: swap('Sea Door') });
  for (const before of ['[[', '[[ a stray ', '[', '!']) {
    const words = `<p>${before}<a href="Gate.html">Gate</a></p>`;
    const got = body(`${words}\n<p>[[Gate]]</p>`, rename);
    assert.equal(got.text, `${words}\n<p>[[Sea Door]]</p>`, before);
    assert.deepEqual(got.notes, ['lore/X.html:5: not rewritten: <a href="Gate.html"> cannot be written as a typed link; edit it by hand'], before);
  }
  // one that closes nothing and opens nothing around it is no hindrance
  assert.equal(body('<p>]] <a href="Gate.html">Gate</a> [[</p>', rename).text, '<p>]] [[Sea Door]] [[</p>');
  assert.equal(body('<p>[[Tide]] <a href="Gate.html">Gate</a></p>', rename).text, '<p>[[Tide]] [[Sea Door]]</p>');
  // nor is one typed in the paragraph before
  assert.equal(body('<p>[[</p>\n<p><a href="Gate.html">Gate</a></p>', rename).text, '<p>[[</p>\n<p>[[Sea Door]]</p>');
});

test('a rename reaches the topics, as a link or as a name', () => {
  const rename = mapped({ Gate: swap('Storm Gate', 'the Gate'), Quay: { name: 'Jetty', pipe: true } });
  const got = topics('<meta name="topics" content="[[Gate]]">\n<meta name="topics" content="[[Quay]]">\n<link rel="topic" href="Gate.html">\n<link rel="topic" href="Quay.html">\n', rename);
  assert.equal(got.head, '<link rel="topic" href="Storm%20Gate.html">\n<meta name="topics" content="[[Jetty]]">\n<link rel="topic" href="Storm%20Gate.html">\n<meta name="topics" content="[[Jetty]]">\n');
});

test('a map never leads into _deprecated/, and notes a name that differs by case alone', () => {
  const into = mapped({ Gate: swap('Breakwater') });
  const words = '<p>[[Gate]] <a href="Gate.html">Gate</a> [[gate]]</p>';
  const got = body(words, into);
  assert.equal(got.text, words);
  assert.deepEqual(got.notes, [
    'lore/X.html:5: not rewritten: [[Gate]] leads into _deprecated/',
    "map: [[gate]] matches 'Gate' by case only -- not swapped (lore/X.html:5)",
    'lore/X.html:5: not rewritten: <a href="Gate.html"> leads into _deprecated/',
  ]);
});

test('mapOnly touches mapped names alone', () => {
  const words = '<p>[[Gate]] [[Harbour]] <a href="old/Harbour.html">h</a></p>';
  const got = run('lore/X.html', page(words, '<meta name="topics" content="[[Harbour]]">\n'), { ...mapped({ Gate: swap('Storm Gate') }), mapOnly: true });
  assert.equal(got.text, page('<p><a href="Storm%20Gate.html">Storm Gate</a> [[Harbour]] <a href="old/Harbour.html">h</a></p>', '<meta name="topics" content="[[Harbour]]">\n'));
  assert.deepEqual(got.notes, []);
});

// --- owners, bytes ----------------------------------------------------------------------

test('a rewrite is the author\'s in writing/, sources/ and a human callout, else the librarian\'s', () => {
  const far = '<a href="old/Harbour.html">h</a>';
  const words = `<p>${far}</p>\n<blockquote data-callout="Human">\n<p>${far}</p>\n<blockquote data-callout="note">${far}</blockquote>\n</blockquote>\n<blockquote data-callout="librarian">${far}</blockquote>`;
  const owners = (relpath: string) => run(relpath, page(words, '<meta name="topics" content="[[Harbour]]">\n')).rewrites.map((r) => r.owner);
  assert.deepEqual(owners('lore/X.html'), ['librarian', 'librarian', 'human-span', 'human-span', 'librarian']);
  assert.deepEqual(owners('writing/x.html'), ['librarian', 'author-body', 'author-body', 'author-body', 'author-body']);
  assert.deepEqual(owners('sources/x.html')[1], 'author-body');
  const only = (wanted: Owner[]) => run('lore/X.html', page(words), { owners: new Set(wanted) });
  const near = '<a href="Harbour.html">h</a>';
  assert.equal(only(['human-span']).text, page(words.replace(`<p>${far}</p>\n<blockquote data-callout="note">${far}`, `<p>${near}</p>\n<blockquote data-callout="note">${near}`)));
  assert.deepEqual(only(['librarian']).rewrites.map((r) => r.lineno), [5, 10]);
});

// The commit gate takes two changes to a line of the writer's: where an address leads, and the name a typed link targets.
const THEIRS: [relpath: string, wrap: (words: string) => string][] = [
  ['writing/x.html', (words) => `<p>${words}</p>`],
  ['sources/x.html', (words) => `<p>${words}</p>`],
  ['lore/X.html', (words) => `<blockquote data-callout="human">\n<p>${words}</p>\n</blockquote>`],
];

test('no run of relink turns a typed link in the writer\'s line into an <a>: it stays, and is said', () => {
  const cases: [typed: string, said: string][] = [
    ['[[Harbour]]', "[[Harbour]] is in the writer's line, so it stays typed; NEO's wiki pane shows it as a link as it is"],
    ['[[lore/Storm Gate|the gate]]', "[[lore/Storm Gate|the gate]] is in the writer's line, so it stays typed; NEO's wiki pane shows it as a link as it is"],
    ['[[The Quay]]', "[[The Quay]] is in the writer's line, so it stays typed; NEO does not show it as a link, since lore/Harbour.html has that name only as another: to link it, write [[Harbour|The Quay]] there by hand"],
    ['[[chart.png]]', "[[chart.png]] is in the writer's line, so it stays typed; NEO does not show it as a link, since sources/chart.png is no HTML note"],
  ];
  for (const [relpath, wrap] of THEIRS) {
    for (const [typed, said] of cases) {
      for (const owners of [null, new Set<Owner>(['author-body', 'human-span'])]) {
        const was = page(wrap(`By ${typed}, then.`));
        const got = run(relpath, was, { owners });
        assert.equal(got.text, was, `${relpath} ${typed}`);
        assert.deepEqual(got.notes, [`${relpath}:${relpath.startsWith('lore') ? 6 : 5}: not rewritten: ${said}`], `${relpath} ${typed}`);
      }
    }
  }
});

test('a rename in the writer\'s line changes a typed link\'s target or an address, and no word of theirs beside', () => {
  const rename = mapped({ Gate: swap('Storm Gate', 'the Gate'), Quay: { name: 'Jetty', pipe: true }, Stair: swap('Sea Door') });
  const cases: [from: string, to: string][] = [
    ['[[Gate]]', '[[Storm Gate]]'],
    ['[[Gate|Gate]]', '[[Storm Gate|Gate]]'],
    ['[[ Gate |the <em>gate</em>]]', '[[ Storm Gate |the <em>gate</em>]]'],
    ['[[Gate#Hinge]]', '[[Storm Gate#Hinge]]'],
    ['[[Gate|]]', '[[Storm Gate|]]'],
    ['![[Gate|300]]', '![[Storm Gate|300]]'],
    ['[[Stair]]', '[[Sea Door]]'],
    ['[[Quay]]', '[[Jetty|Quay]]'],
    ['[[Quay#Hinge]]', '[[Jetty#Hinge|Hinge]]'],
    ['<a href="Gate.html">Gate</a>', '<a href="../lore/Storm%20Gate.html">Gate</a>'],
    ['<a href="Harbour.md">h</a>', '<a href="../lore/Harbour.html">h</a>'],
  ];
  for (const [relpath, wrap] of THEIRS.slice(0, 2)) {
    for (const [from, to] of cases) assert.equal(run(relpath, page(wrap(from)), rename).text, page(wrap(to)), `${relpath} ${from}`);
  }
  const span = '<blockquote data-callout="human">\n<p>[[Gate]] <a href="Gate.html">Gate</a></p>\n</blockquote>\n<p>[[Gate]]</p>';
  assert.equal(body(span, rename).text,
    '<blockquote data-callout="human">\n<p>[[Storm Gate]] <a href="Storm%20Gate.html">Gate</a></p>\n</blockquote>\n<p><a href="Storm%20Gate.html">the Gate</a></p>');
  const kept = run('writing/x.html', page('<p><a href="Gate.html">Gate</a></p>\n<p><a href="Stair.html">door</a></p>'), rename);
  assert.equal(kept.text, page('<p><a href="../lore/Storm%20Gate.html">Gate</a></p>\n<p><a href="Stair.html">door</a></p>'));
  assert.deepEqual(kept.notes, [
    "writing/x.html:5: the words Gate keep the old name: they are in the writer's line",
    'writing/x.html:6: not rewritten: <a href="Stair.html"> leads to a page nobody has made, and a typed link in its place would change the writer\'s line; edit it by hand',
  ]);
});

test('every other byte stays, and a second run finds nothing', () => {
  const html = '\ufeff<!doctype html>\r\n<meta name="topics" content="[[Harbour]]">\r\n<body>\r\n<p>[[Harbour]]\t&nbsp;&mdash; <a href="old/Harbour.html">there</a>  </p>\r\n<p>no end';
  const got = run('lore/X.html', html);
  assert.equal(got.text, '\ufeff<!doctype html>\r\n<link rel="topic" href="Harbour.html">\r\n<body>\r\n<p><a href="Harbour.html">Harbour</a>\t&nbsp;&mdash; <a href="Harbour.html">there</a>  </p>\r\n<p>no end');
  assert.deepEqual(got.rewrites.map((r) => r.lineno), [2, 4, 4]);
  const again = run('lore/X.html', got.text);
  assert.equal(again.text, got.text);
  assert.deepEqual(again.rewrites, []);
});

test('a rewrite that changes what a reader sees is thrown, not kept', () => {
  const before = page('<p>By [[Harbour]] then.</p>');
  const at = before.indexOf('[[Harbour]] then');
  const edit = (next: string) => [{ at, end: at + '[[Harbour]]'.length, next }];
  assert.doesNotThrow(() => assertSameWords(before, edit('<a href="Harbour.html">Harbour</a>'), 'lore/X.html'));
  assert.doesNotThrow(() => assertSameWords(before, edit('[[Sea Door|Harbour]]'), 'lore/X.html'));
  for (const wrong of ['<a href="Harbour.html">Harbou</a>', '<a href="Harbour.html">Harbour</a>!', '<a href="Harbour.html">Harbour</a><!--', '']) {
    assert.throws(() => assertSameWords(before, edit(wrong), 'lore/X.html'), /changed the words of lore\/X\.html/, wrong);
  }
});

// A link inside a link is not HTML, and no typed link written there shows as one.
test('a run whose rewrites would change the words of a note stops, and hands back no text', () => {
  const nested = page('<p><a href="Harbour.html">see <a href="Gate.html">Gate</a></p>');
  assert.throws(() => run('lore/X.html', nested, mapped({ Gate: swap('Sea Door') })), /changed the words of lore\/X\.html \(at lines 5\)/);
});

test('a refusal over changed words names the file, the lines and what to do', () => {
  const before = page('<p>one</p>\n<p>two</p>');
  const edits = ['one', 'two'].map((word) => ({ at: before.indexOf(word), end: before.indexOf(word) + 3, next: 'six' }));
  assert.throws(() => assertSameWords(before, edits, 'lore/X.html'),
    { message: 'relink: the rewrite changed the words of lore/X.html (at lines 5, 6); nothing written -- mend those links by hand' });
});

test('the words are judged against the note as it was: an edit may change only the name a map renames', () => {
  const before = page('<p>By [[Harbour]] then.</p>');
  const at = before.indexOf('[[Harbour]] then'); // the body's, not the <title>'s
  const edit = (next: string, length: number, renames?: [string, string]) => [{ at, end: at + length, next, renames }];
  const link = '[[Harbour]]'.length;
  assert.doesNotThrow(() => assertSameWords(before, edit('[[Sea Door]]', link, ['Harbour', 'Sea Door']), 'lore/X.html'));
  const wrong: [next: string, length: number, renames?: [string, string]][] = [
    ['[[Sea Door]]', link], // a new name nobody declared
    ['[[Sea Door]]!', link, ['Harbour', 'Sea Door']], // more than the rename
    ['[[Sea Door]]', link + 5, ['Harbour', 'Sea Door']], // the range took in " then"
    ['[[Sea Door]]', link, ['Quay', 'Sea Door']], // the old name is not what was there
  ];
  for (const [next, length, renames] of wrong) {
    assert.throws(() => assertSameWords(before, edit(next, length, renames), 'lore/X.html'), /changed the words of lore\/X\.html/, `${next} ${length}`);
  }
});

test('two rewrites of the same bytes are refused, with the file and the line', () => {
  const before = page('<p>one two three</p>');
  const at = before.indexOf('one two three');
  // each edit's words are right on their own: only their overlap would write "two" twice
  const edits = [{ at, end: at + 7, next: 'one two' }, { at: at + 4, end: at + 7, next: 'two' }];
  assert.throws(() => assertSameWords(before, edits, 'lore/X.html'), /overlap at lore\/X\.html:5; nothing written/);
});

// --- apply ------------------------------------------------------------------------------

// A sync may land an edit between the plan and the write.
test('apply reads each file again and refuses one whose rewrites are no longer the planned number', () => {
  const files: Record<string, string> = { 'lore/X.html': page('<p>[[Harbour]]</p>'), 'lore/Y.html': page('<p>[[Harbour]]</p>') };
  const planned = Object.entries(files).flatMap(([rel, text]) => run(rel, text).rewrites);
  files['lore/X.html'] = page('<p>[[Harbour]] [[Harbour]]</p>');
  const written: string[] = [];
  const got = applyRewrites(planned, {
    read: (rel) => files[rel]!, rewrite: (rel, html) => run(rel, html), write: (rel, text) => written.push(`${rel} ${text}`),
  });
  assert.deepEqual(written, [`lore/Y.html ${page('<p><a href="Harbour.html">Harbour</a></p>')}`]);
  assert.deepEqual(got.applied.map((r) => r.relpath), ['lore/Y.html']);
  assert.deepEqual(got.findings, ['lore/X.html: changed while this run was working on it (1 rewrite(s) planned, 2 now); nothing written -- rerun once it has settled']);
});
