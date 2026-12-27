// The files a page becomes. Every page is made up, and every expected byte is written here by hand.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missingWords } from '../../src/hoard/book/check.ts';
import { draftBook } from '../../src/hoard/book/draft.ts';
import { PageError, readPage, rowsAt, type Page } from '../../src/hoard/book/page.ts';

const note = (body: string, head = '<title>Tin Harbour</title>') => `<!doctype html>\n<meta charset="utf-8">\n${head}\n<body>\n${body}\n</body>\n`;
const read = (body: string) => readPage(note(body), 'file name');

const counter = () => {
  const made: Record<string, number> = {};
  return (prefix: string) => `${prefix}${(made[prefix] = (made[prefix] ?? 0) + 1)}`;
};
const every = (page: Page, level: number | null) => rowsAt(page, level).map((r) => r.id);
const draft = (page: Page, level: number | null, picked = every(page, level)) =>
  draftBook(page, level, picked, { madeFrom: 'writing/tin.html', newId: counter() });
/** The one chapter of a page with nothing to split on. */
const whole = (body: string) => draft(read(body), null).chapters['ch-1'];
/** Each chapter's body, in order. */
const bodies = (body: string, level = 2) => {
  const out = draft(read(body), level);
  return out.meta.chapterOrder.map((id) => out.chapters[id]);
};

const flag = (n: number) => `<span class="ph-mark" data-sid="s-${n}" contenteditable="false">\u2691</span>`;
const fn = (text: string) => `<span class="fn" contenteditable="false" data-note="${text}">\u200B</span>`;
const BREAK = '<p class="scene-break">***</p>';

test('a br starts a new paragraph, with the inline tags closed before it and opened again after', () => {
  assert.equal(whole('<p><b>one <i>two<br>three</i> four</b> five<br><br>six</p>'), '<p><b>one <i>two</i></b></p><p><b><i>three</i> four</b> five</p><p>six</p>');
});

test('white space folds to one space, none at either end, a no-break space is kept, and no empty paragraph is written', () => {
  assert.equal(whole('<p>\n  Dr.&nbsp;Vane\n   walked \t far \n</p><p>   </p><p></p><p><em> </em>x<em> </em></p>'), '<p>Dr.&nbsp;Vane walked far</p><p>x</p>');
});

test('emphasis becomes i, b, u, s, sub and sup with no attributes, and every other inline element leaves its words', () => {
  assert.equal(
    whole('<p><em class="x">a</em> <i>b</i> <strong style="color:red">c</strong> <b>d</b> <u>e</u> <s>f</s> <strike>g</strike> <del cite="y">h</del> <sub>i</sub> <sup>j</sup></p>'
      + '<p><a href="k.html">k</a> <code>l &lt; m</code> <span class="n">n</span> <mark>o</mark> <small>p</small> &amp; &eacute; 🌊</p>'),
    '<p><i>a</i> <i>b</i> <b>c</b> <b>d</b> <u>e</u> <s>f</s> <s>g</s> <s>h</s> <sub>i</sub> <sup>j</sup></p><p>k l &lt; m n o p &amp; &eacute; 🌊</p>',
  );
});

test('badly nested and unclosed tags come out well formed', () => {
  assert.equal(whole('<p><b>one <i>two</b> three</i> four</p><p><u>five</p><p>six</u> seven</p><p><sup>eight</p><p>nine</p></em>'),
    '<p><b>one <i>two</i></b><i> three</i> four</p><p><u>five</u></p><p><u>six</u> seven</p><p><sup>eight</sup></p><p>nine</p>');
});

test('a typed link leaves its name, or its words where it has them; one in code is left as typed', () => {
  assert.equal(whole('<p>[[Vane]] saw [[Ilsa Ro|<em>her</em>]] at [[Quay#North|the quay]] and <a href="t.html">the tower</a><a href="u.html"></a>. <code>[[kept]]</code> ![[chart.png]]</p>'),
    '<p>Vane saw <i>her</i> at the quay and the tower. [[kept]] ![[chart.png]]</p>');
  assert.equal(whole('<p><code>[[a</code> then [[b]] and <code>]]</code></p>'), '<p>[[a then b and ]]</p>');
});

test("an item's first line carries its bullet, its number or its box", () => {
  const body = '<ul><li>one<br>more<ul><li>deeper<ul><li>deepest</li></ul></li></ul></li><li><p>two</p><p>still two</p></li></ul>'
    + '<ol><li>first</li><li></li><li>third</li></ol>'
    + '<ul><li><input type="checkbox" disabled> open</li><li><input type="checkbox" checked> done</li></ul><ol><li><input type="checkbox" checked=""> numbered</li></ol>'
    + '<p><input type="checkbox"> loose</p>';
  assert.equal(whole(body), '<p>\u2022 one</p><p>more</p><p>\u25e6 deeper</p><p>\u25e6 deepest</p><p>\u2022 two</p><p>still two</p>'
    + '<p>1. first</p><p>3. third</p><p>\u2610 open</p><p>\u2611 done</p><p>1. \u2611 numbered</p><p>\u2610 loose</p>');
});

test('an item is numbered as a browser counts it: from start, on from a value, down where reversed, in letters or numerals', () => {
  const markers = (list: string) => [...whole(list)!.matchAll(/<p>(\S+) x/g)].map((m) => m[1]!).join(' ');
  const items = (n: number) => '<li>x</li>'.repeat(n);
  for (const [list, shown] of [
    ['<ol start="3"><li>x</li></ol>', '3.'],
    [`<ol start=" +7z">${items(2)}</ol>`, '7. 8.'],
    [`<ol start="-1">${items(3)}</ol>`, '-1. 0. 1.'],
    ...['', 'x', '3000000000'].map((start) => [`<ol start="${start}">${items(2)}</ol>`, '1. 2.']),
    ['<ol title="a start=9 reversed" start=\'2\'><li>x</li></ol>', '2.'],
    ['<ol><li>x</li><li value="9">x</li><li>x</li><li value="no">x</li></ol>', '1. 9. 10. 11.'],
    [`<ol reversed>${items(3)}</ol>`, '3. 2. 1.'],
    ['<ol reversed><li>x<ol><li>x</li><li>x</li></ol></li><li>x</li></ol>', '2. 1. 2. 1.'],
    ['<ol reversed start="9"><li>x</li><li value="4">x</li><li>x</li></ol>', '9. 4. 3.'],
    ['<ol type="a" start="26"><li>x</li><li>x</li></ol>', 'z. aa.'],
    ['<ol type="A" start="703"><li>x</li></ol>', 'AAA.'],
    ['<ol type="a" start="0"><li>x</li><li>x</li></ol>', '0. a.'],
    ['<ol type="i" start="4"><li>x</li><li value="1994">x</li><li value="4000">x</li></ol>', 'iv. mcmxciv. 4000.'],
    ['<ol type="I" start="9"><li>x</li><li type="1">x</li></ol>', 'IX. 10.'],
    ['<ol type="x"><li>x</li></ol>', '1.'],
    ['<ol start="5"><li>x<ol><li>x</li></ol></li><li>x<ul><li>x</li></ul></li><li>x</li></ol>', '5. 1. 6. \u25e6 7.'],
    ['<ol start="4"><li></li><li><p>x</p><p>more</p></li></ol>', '5.'],
  ] as [string, string][]) assert.equal(markers(list), shown, list);
  // the check counts them too
  const page = read('<ol start="3" type="a"><li>x</li><li value="9">x</li></ol>');
  assert.equal(missingWords(page, null, every(page, null), draft(page, null)), null);
  const wrong = draft(page, null);
  wrong.chapters['ch-1'] = wrong.chapters['ch-1']!.replace('c. ', 'a. ');
  assert.notEqual(missingWords(page, null, every(page, null), wrong), null);
});

test('a plain quotation is ordinary paragraphs, and each line of a pre is a paragraph', () => {
  assert.equal(whole('<blockquote><p>quoted</p><p>twice</p></blockquote><pre>\nfirst  line\n\n  second &amp; last\n</pre>'),
    '<p>quoted</p><p>twice</p><p>first line</p><p>second &amp; last</p>');
});

test("a scene break stands between paragraphs: one for a run of them, none at a chapter's start or end", () => {
  for (const mark of ['<hr>', '<p>***</p>', '<p> * * * </p>', '<pre>---</pre>', '<p><em>#</em></p>']) {
    assert.equal(whole(`${mark}<p>a</p>${mark}${mark}<p>b</p>${mark}`), `<p>a</p>${BREAK}<p>b</p>`, mark);
  }
  assert.equal(whole('<p>a</p><p>**</p><ul><li>#</li></ul><p># one</p><p>b</p>'), '<p>a</p><p>**</p><p>\u2022 #</p><p># one</p><p>b</p>');
  assert.deepEqual(bodies('<h2>One</h2><hr><hr>'), ['<p><br></p>']);
});

test('a smaller heading or a callout is a flag at the start of the next paragraph of words, its words the note', () => {
  const out = draft(read('<h2>One</h2><h3>the <em>loft</em></h3><blockquote data-callout="check"><p class="callout-title">Check</p><p>Was the<br>tide in?</p><ul><li>ask [[Vane]]</li></ul></blockquote><hr><p><i>She</i> slept.</p><h4>later</h4>'), 2);
  assert.equal(out.chapters['ch-1'], `<p>${flag(1)}${flag(2)}<i>She</i> slept.${flag(3)}</p>`);
  assert.deepEqual(out.stickies, [
    { id: 's-1', chapterId: 'ch-1', text: 'the loft', resolved: false },
    { id: 's-2', chapterId: 'ch-1', text: 'Check\nWas the\ntide in?\nask Vane', resolved: false },
    { id: 's-3', chapterId: 'ch-1', text: 'later', resolved: false },
  ]);
});

test('a flag with no paragraph after it stands at the end of the last one, and with none at all in one of its own', () => {
  assert.deepEqual(bodies('<h2>One</h2><p>a</p><p>b</p><hr><h3>end</h3><h2>Two</h2><h3>only</h3><hr><h4>more</h4>'),
    [`<p>a</p><p>b${flag(1)}</p>`, `<p>${flag(2)}${flag(3)}</p>`]);
});

test('a picked chapter with a title and no words is one empty paragraph', () => {
  const out = draft(read('<h2>Blank</h2>'), 2);
  assert.deepEqual(out.chapters, { 'ch-1': '<p><br></p>' });
  assert.deepEqual(out.meta.chapterTitles, { 'ch-1': 'Blank' });
});

const footnoted = read([
  '<h2>One</h2><p>The scale<sup id="fnref1"><a href="#fn1">1</a></sup> lies<sup><a href="#gone">2</a></sup>.</p>',
  '<h2>Notes</h2><p id="fn1"><sup>1</sup> Clerks said "weight &amp; <em>measure</em>" &lt;so&gt;&nbsp;then. <a href="#fnref1">↩</a></p><p>Kept.</p>',
].join(''));

test('a footnote takes its words into the marker, and its block leaves the chapter it stood in', () => {
  const out = draft(footnoted, 2);
  assert.deepEqual(out.meta.chapterOrder.map((id) => out.chapters[id]), [
    `<p>The scale${fn('Clerks said &quot;weight &amp; measure&quot; &lt;so&gt;&nbsp;then.')} lies<sup>2</sup>.</p>`,
    '<p>Kept.</p>',
  ]);
});

test('a note that no picked chapter refers to stays as words where it is', () => {
  const out = draft(footnoted, 2, [every(footnoted, 2)[1]!]);
  assert.deepEqual(Object.values(out.chapters), ['<p><sup>1</sup> Clerks said "weight &amp; <i>measure</i>" &lt;so&gt;&nbsp;then. ↩</p><p>Kept.</p>']);
});

test("a note's marked number and its arrow back are not part of it, and no word of it is taken off", () => {
  const taken = (block: string, number = '1') => whole(`<p>a<sup id="r"><a href="#n">${number}</a></sup></p>${block}`);
  const cases: [string, string, string?][] = [
    ['<p id="n">1. a year passed</p>', 'a year passed'],
    ['<p id="n">1) a year passed</p>', 'a year passed'],
    ['<ol><li id="n">[1] a year passed <a href="#a">\u21a9\ufe0e</a></li></ol>', 'a year passed'],
    ['<p id="n"><sup>1</sup>a year passed</p>', 'a year passed'],
    ['<p id="n"><sup>1.</sup> a year passed</p>', 'a year passed'],
    ['<p id="n"><sup><a href="#r">1</a></sup> a year passed</p>', 'a year passed'],
    ['<p id="n"><b>1</b>. a year passed</p>', 'a year passed'],
    ['<p id="n">* starred</p>', 'starred', '*'],
    // the number is one of the note's words
    ['<p id="n">1 rope a day</p>', '1 rope a day'],
    ['<p id="n">1984. a year passed</p>', '1984. a year passed'],
    ['<p id="n"><sup>12</sup> a year passed</p>', '12 a year passed'],
    ['<p id="n">1.5 miles</p>', '1.5 miles'],
    // a link that says something is no way back, wherever it leads
    ['<div id="n"><p>first</p><p>[[Ro|second]] <a href="t.html">third</a> <a href="#r">see there</a></p></div>', 'first second third see there'],
    ['<p id="n">see<a href="#r"> </a>there</p>', 'see there'],
    ['<p id="n">see<a href="#r"><b>\u21a9</b>\ufe0e</a>there<a href="#r">^</a></p>', 'see there'],
    ['<p id="n">see <a href="#r"><b>\u21a9</b> there</a></p>', 'see \u21a9 there'],
    ['<p id="n">see <a href="t.html">\u2191</a></p>', 'see \u2191'],
    ['<div id="n"><p>before</p><p>#</p><p>after</p></div>', 'before # after'],
  ];
  for (const [block, words, number] of cases) assert.equal(taken(block, number), `<p>a${fn(words)}</p>`, block);
});

test("a footnote's number is found whatever its tags' attributes hold", () => {
  for (const ref of ['<sup title="x>y"><a title="a>b" href="#n">1</a></sup>', "<sup><a href='#n' title='>'>1</a ></sup >"]) {
    assert.equal(whole(`<p>a${ref}</p><p id="n">1. noted</p>`), `<p>a${fn('noted')}</p>`, ref);
  }
});

test('a no-break space is no white space to fold or trim, and a paragraph of nothing else is empty', () => {
  assert.equal(whole('<p>a</p><p>\u00a0</p><p> &nbsp; </p><p>\u00a0<em>x</em>&nbsp;</p>'), '<p>a</p><p>&nbsp;<i>x</i>&nbsp;</p>');
  assert.deepEqual(bodies('<h2>One</h2><p>a</p><h2>\u00a0</h2><blockquote data-callout="n"><p>&nbsp;</p></blockquote><p>b</p>'), ['<p>a</p><p>b</p>']);
});

test('a br in a heading parts its words', () => {
  const out = draft(read('<h2>Low<br>water</h2><h3>the<br>loft</h3>'), 2);
  assert.deepEqual([out.meta.chapterTitles['ch-1'], out.stickies[0]!.text], ['Low water', 'the loft']);
});

test('a number that leads to a heading, to nothing with words, or round to itself stays a number', () => {
  const kept = (block: string) => whole(`<p>a<sup><a href="#n">1</a></sup></p>${block}`)!.startsWith('<p>a<sup>1</sup>');
  assert.equal(kept('<h3 id="n">head</h3>'), true);
  assert.equal(kept('<h3 id="n">head</h3><p id="n">the same id again, further on</p>'), true);
  assert.equal(kept('<p id="n"></p>'), true);
  assert.equal(kept('<div id="n"><h3>head</h3><p>words</p></div>'), true);
  assert.equal(kept('<p>no block</p><a id="n">anchor</a>'), true);
  assert.equal(whole('<p id="n">a<sup><a href="#n">1</a></sup></p>'), '<p>a<sup>1</sup></p>');
});

test('parts and untitled chapters are marked as such, and the book takes its title, goal, count and source', () => {
  const page = readPage(note('<p>before the first</p><h2>Book one</h2><p>under it</p><h3>Low water</h3><p>two words <sup><a href="#n">1</a></sup></p><h3 >Ebb</h3><ul><li>x</li></ul><p id="n">noted</p>',
    '<title>Tin Harbour</title><meta name="wg-word-goal" content="5000">'), 'Tin Harbour');
  const out = draft(page, 3);
  assert.deepEqual(out.meta, {
    title: 'Tin Harbour', wordGoal: 5000, madeFrom: 'writing/tin.html',
    chapterOrder: ['ch-1', 'ch-2', 'ch-3', 'ch-4', 'ch-5'],
    chapterTitles: { 'ch-4': 'Low water', 'ch-5': 'Ebb' },
    chapterKinds: { 'ch-1': 'unnumbered', 'ch-2': 'part', 'ch-3': 'unnumbered' },
    // the parts' titles and the footnote's words are not counted; "•" is no word
    wordCount: 8,
  });
  assert.equal(out.chapters['ch-2'], '<p>Book one</p>');
  assert.equal(draftBook(page, 3, every(page, 3), { madeFrom: 'writing/tin.html', title: 'Another', newId: counter() }).meta.title, 'Another');
  assert.equal(draftBook(page, 3, every(page, 3), { madeFrom: 'writing/tin.html', hub: 'projects/tin.html' }).meta.hub, 'projects/tin.html');
  assert.equal('wordGoal' in draft(read('<p>a</p>'), null).meta, false);
});

test('only picked rows go in, a part only when picked itself, and a refused or unknown row cannot be', () => {
  const page = read('<h2>Part</h2><h3>One</h3><p>a</p><h3>Two</h3><p><img src="x"></p>');
  const [part, one, two] = every(page, 3);
  assert.deepEqual(draft(page, 3, [one!]).chapters, { 'ch-1': '<p>a</p>' });
  assert.deepEqual(draft(page, 3, [one!, part!]).meta.chapterOrder.length, 2);
  assert.deepEqual(draft(page, 3, [one!, part!]).chapters['ch-1'], '<p>Part</p>', "in the page's order, not the picking's");
  assert.throws(() => draft(page, 3, [two!]), (err) => err instanceof PageError && err.code === 'refused');
  assert.throws(() => draft(page, 3, ['row-99']), (err) => err instanceof PageError && err.code === 'unknown_row');
});

test("the default ids are the app's shape and never repeat within a draft, even at one instant", (t) => {
  t.mock.method(Date, 'now', () => 1_700_000_000_000);
  let calls = 0;
  // each value comes four times in a row, so one kind of id is offered it twice
  t.mock.method(Math, 'random', () => 0.1 + Math.floor(calls++ / 4) / 1000);
  const page = read('<h2>a</h2><h3>x</h3><p>one</p><h2>b</h2><h3>y</h3><p>two</p><h2>c</h2><p>three</p>');
  const out = draftBook(page, 2, every(page, 2), { madeFrom: 'writing/tin.html' });
  assert.equal(new Set(out.meta.chapterOrder).size, 3);
  assert.equal(new Set(out.stickies.map((s) => s.id)).size, 2);
  for (const id of out.meta.chapterOrder) assert.match(id, /^ch-loyw3v28-[0-9a-z]{4}$/);
  for (const s of out.stickies) assert.match(s.id, /^s-loyw3v28-[0-9a-z]{4}$/);
});

const lines = Array.from({ length: 20 }, (_, i) => `Sack ${i + 1} weighed light.`);
const longDraft = note(`<h1>The Salt Ledger</h1>
<h2>Act the First</h2>
<h3>The Weighing House</h3>
<h4>dawn, the quay</h4>
<p>${lines.join('<br>')}</p>
<pre>***</pre>
<h5>the loft</h5>
<p>She slept.</p>
<blockquote data-callout="note">
<p class="callout-title">Check</p>
<p>Was the tide in?</p>
</blockquote>
<h3>Low Water</h3>
<p>Nobody came.</p>
<h2>Act the Second</h2>
<h3>Ledgers</h3>
<p>The ink was still wet.</p>
<h1>Old drafts</h1>
<p>An earlier opening.</p>`, '<title>The Salt Ledger</title>\n<meta name="wg-word-goal" content="90000">');

test('a long draft with acts, chapters, scene labels and old drafts becomes exactly these files', () => {
  const page = readPage(longDraft, 'The Salt Ledger');
  assert.equal(page.ownHeading, 'The Salt Ledger');
  assert.deepEqual(draft(page, 3), {
    meta: {
      title: 'The Salt Ledger', wordGoal: 90000, madeFrom: 'writing/tin.html',
      chapterOrder: ['ch-1', 'ch-2', 'ch-3', 'ch-4', 'ch-5', 'ch-6', 'ch-7'],
      chapterTitles: { 'ch-2': 'The Weighing House', 'ch-3': 'Low Water', 'ch-5': 'Ledgers' },
      chapterKinds: { 'ch-1': 'part', 'ch-4': 'part', 'ch-6': 'part', 'ch-7': 'unnumbered' },
      wordCount: 92,
    },
    chapters: {
      'ch-1': '<p>Act the First</p>',
      'ch-2': `<p>${flag(1)}Sack 1 weighed light.</p>${lines.slice(1).map((l) => `<p>${l}</p>`).join('')}${BREAK}<p>${flag(2)}She slept.${flag(3)}</p>`,
      'ch-3': '<p>Nobody came.</p>',
      'ch-4': '<p>Act the Second</p>',
      'ch-5': '<p>The ink was still wet.</p>',
      'ch-6': '<p>Old drafts</p>',
      'ch-7': '<p>An earlier opening.</p>',
    },
    stickies: [
      { id: 's-1', chapterId: 'ch-2', text: 'dawn, the quay', resolved: false },
      { id: 's-2', chapterId: 'ch-2', text: 'the loft', resolved: false },
      { id: 's-3', chapterId: 'ch-2', text: 'Check\nWas the tide in?', resolved: false },
    ],
  });
});
