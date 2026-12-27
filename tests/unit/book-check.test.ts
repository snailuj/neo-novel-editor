// The check that reads a page again and compares it with a book made from it. It must say
// nothing of a faithful book and point at any other. Every page is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { missingWords } from '../../src/hoard/book/check.ts';
import { draftBook } from '../../src/hoard/book/draft.ts';
import { countWords, readPage, rowsAt, type Page } from '../../src/hoard/book/page.ts';
import { textOf } from '../../src/librarian/html-note.ts';
import type { BookDraft } from '../../src/store/types.ts';

const note = (body: string) => `<!doctype html>\n<meta charset="utf-8">\n<title>Tin Harbour</title>\n<body>\n${body}\n</body>\n`;
const counter = () => {
  const made: Record<string, number> = {};
  return (prefix: string) => `${prefix}${(made[prefix] = (made[prefix] ?? 0) + 1)}`;
};
const make = (page: Page, level: number | null, picked = rowsAt(page, level).map((r) => r.id)) =>
  draftBook(page, level, picked, { madeFrom: 'writing/tin.html', newId: counter() });

const rich = readPage(note([
  '<h1>Tin Harbour</h1>',
  '<p>Before <em>any</em> heading, [[Ilsa Ro|she]] waited.</p>',
  '<h2>Book one</h2>',
  '<h3>Low water</h3>',
  '<h4>the loft</h4>',
  '<p>The tide turned.<br>Nobody saw it<sup><a href="#n1">1</a></sup> happen &amp; 🌊 &eacute; &nbsp;still.</p>',
  '<hr>',
  '<ul><li>rope<ul><li><input type="checkbox" checked> tar</li></ul></li></ul><ol><li>salt</li></ol>',
  '<blockquote data-callout="note"><p class="callout-title">Check</p><p>Which <code>[[tide]]</code>?</p></blockquote>',
  '<p>***</p>',
  '<blockquote><p>Quoted [[Vane]].</p></blockquote><pre>one line\n# </pre><p>Last words.</p>',
  '<hr>',
  '<h3>High water</h3>',
  '<p>* * *</p>',
  '<p>It rose<sup><a href="#n2">2</a></sup> fast.</p>',
  '<h2>Notes</h2>',
  '<p id="n1"><sup>1</sup> Except the harbour clerk. <a href="#x">↩</a></p>',
  '<ol><li id="n2">[2] Twice a day.</li></ol>',
].join('\n')), 'x');

test('a faithful book passes, at every level and with any rows left out', () => {
  for (const level of [null, 1, 2, 3, 4]) {
    const ids = rowsAt(rich, level).map((r) => r.id);
    assert.equal(missingWords(rich, level, ids, make(rich, level)), null, `level ${level}`);
    for (const id of ids) assert.equal(missingWords(rich, level, [id], make(rich, level, [id])), null, `level ${level}, only ${id}`);
    const rest = ids.slice(1);
    assert.equal(missingWords(rich, level, rest, make(rich, level, rest)), null, `level ${level} without the first`);
  }
  // an entity the reader does not know, wherever words can go: a part, a chapter, a flag, a note
  const accented = readPage(note('<h2>Caf&eacute; one</h2>\n<h3>Caf&eacute; two</h3>\n<h4>Caf&eacute; three</h4>\n<p>Caf&eacute;<sup><a href="#n">1</a></sup></p>\n<p id="n">Caf&eacute;</p>'), 'x');
  assert.equal(missingWords(accented, 3, rowsAt(accented, 3).map((r) => r.id), make(accented, 3)), null);
});

test('the check and the book read a note, its number and its way back alike', () => {
  const notes = ['1 rope a day', '1. rope', '1) rope', '[1] rope', '<sup>1</sup>rope', '<sup>1.</sup> rope', '<sup>1 rope</sup>', '<sup>1 <b>rope</b></sup>', '<sup>1</sup><sup>st</sup> rope', '<sup><a href="#r">1</a></sup><sup>st</sup>', '<sup>12</sup> rope', '<sup><a href="#r">1</a></sup>rope', '<a href="#r">1</a>. rope',
    'rope<a href="#r">\u21a9</a>tar', 'rope <a href="#r">back</a>', 'rope<a href="#r"> </a>tar', 'rope <a href="#r"><b>\u21a9</b>\ufe0e</a>', '<a href="#r">\u21a9</a> 1. rope', '\u00a0', '\u00a0<b>rope</b>', '<a href="#r">***</a>', '<a href="#r"></a>'];
  for (const inner of notes) {
    for (const ref of ['<sup id="r"><a href="#n">1</a></sup>', '<sup id="r"><a title="a>b" href="#n">1</a></sup>']) {
      const page = readPage(note(`<p>a${ref} b</p><p>\u00a0</p><p id="n">${inner}</p><p>c</p>`), 'x');
      assert.equal(missingWords(page, null, ['lead-0'], make(page, null)), null, inner);
    }
  }
});

test('a footnote number in code leads to its note, and brackets there are still no link', () => {
  for (const [tag, end] of [['<p><code>', '</code></p>'], ['<pre>', '</pre>']]) {
    for (const n of ['[1]', '1', '[*]']) {
      const page = readPage(note(`${tag}[[x]]<sup><a href="#n1">${n}</a></sup> y[0]${end}<p id="n1">${n} t</p>${tag}z<sup><a href="#none">[2]</a></sup>${end}`), 'x');
      const draft = make(page, null);
      assert.equal(missingWords(page, null, ['lead-0'], draft), null, `${tag} ${n}`);
      assert.match(draft.chapters['ch-1']!, /^<p>\[\[x\]\]<span class="fn"/);
      draft.chapters['ch-1'] = draft.chapters['ch-1']!.replace('[2]', '2');
      assert.notEqual(missingWords(page, null, ['lead-0'], draft), null, `${tag} ${n}: the brackets of a number that stays`);
    }
  }
});

test('a note that opens with a rule still loses its number', () => {
  const page = readPage(note('<p>a<sup><a href="#n">1</a></sup></p><div id="n"><hr><p>1. noted</p></div>'), 'x');
  assert.equal(missingWords(page, null, ['lead-0'], make(page, null)), null);
});

test('a number that leads into a callout stays a number, in the book and to the check', () => {
  const page = readPage(note('<p>a<sup><a href="#n">1</a></sup></p><blockquote data-callout="n"><p id="n">1. noted</p><p>more</p></blockquote>'), 'x');
  const draft = make(page, null);
  assert.match(draft.chapters['ch-1']!, /^<p>a<sup>1<\/sup>/);
  assert.equal(missingWords(page, null, ['lead-0'], draft), null);
});

test('an element no book can hold leaves the chapters round it comparable', () => {
  for (const tag of ['header', 'main', 'details', 'dl', 'figure', 'form']) {
    const page = readPage(note(`<h2>One</h2><p>a</p><h2>Two</h2><${tag}><h2>within</h2></${tag}><h2>Three</h2><p>b</p>`), 'x');
    const ids = rowsAt(page, 2).filter((r) => !r.refused).map((r) => r.id);
    assert.equal(ids.length, 2, tag);
    assert.equal(missingWords(page, 2, ids, make(page, 2, ids)), null, tag);
  }
});

const picked = rowsAt(rich, 3).map((r) => r.id);
const faithful = make(rich, 3);
/** The chapter whose body holds these words. */
const holding = (draft: BookDraft, words: string) => draft.meta.chapterOrder.find((id) => draft.chapters[id]!.includes(words))!;
const edit = (words: string, to: string) => (draft: BookDraft) => {
  const id = holding(draft, words);
  draft.chapters[id] = draft.chapters[id]!.replace(words, to);
};

const breaks: [string, (draft: BookDraft) => void][] = [
  ['a dropped word', edit('The tide turned', 'The turned')],
  ['a doubled word', edit('The tide', 'The tide tide')],
  ['two paragraphs swapped', (d) => {
    const id = holding(d, 'The tide turned');
    d.chapters[id] = d.chapters[id]!.replace(/(<p>(?:<span[^>]*>\u2691<\/span>)?The tide turned\.<\/p>)(<p>.*?<\/p>)/, '$2$1');
  }],
  ['one altered character', edit('Last words.', 'Last wards.')],
  ['two words joined', edit('Last words.', 'Lastwords.')],
  ['a word split', edit('Last words.', 'Last wo rds.')],
  ["a flag's words joined", (d) => { d.stickies.find((s) => s.text === 'the loft')!.text = 'theloft'; }],
  ["a footnote's words joined", edit('the harbour clerk', 'the harbourclerk')],
  ["a chapter title's words joined", (d) => { (d.meta.chapterTitles[holding(d, 'The tide')] = 'Lowwater'); }],
  ["a bullet joined to its item", edit('\u2022 rope', '\u2022rope')],
  ['a dropped full stop', edit('Last words.', 'Last words')],
  ['a dropped no-break space', edit('&nbsp;still', ' still')],
  ['a missing sticky', (d) => { d.stickies.shift(); }],
  ["a sticky's words changed", (d) => { (d.stickies[1]!.text = 'Check\nWhich tide?'); }],
  ['a flag taken out, its sticky left', (d) => {
    const id = d.stickies[0]!.chapterId;
    d.chapters[id] = d.chapters[id]!.replace(/<span class="ph-mark"[^>]*>\u2691<\/span>/, '');
  }],
  ['a sticky nothing flags', (d) => { d.stickies.push({ id: 's-9', chapterId: d.meta.chapterOrder[0]!, text: '', resolved: false }); }],
  ['a sticky filed under another chapter', (d) => { (d.stickies[0]!.chapterId = d.meta.chapterOrder[0]!); }],
  ["a footnote's text cut", edit('data-note="Except the harbour clerk."', 'data-note="Except the harbour."')],
  ['a footnote marker moved', (d) => {
    const id = holding(d, 'class="fn"');
    d.chapters[id] = d.chapters[id]!.replace(/(<span class="fn"[^>]*>\u200B<\/span>)( happen)/, '$2$1');
  }],
  ['a number where a marker was', (d) => {
    const id = holding(d, 'class="fn"');
    d.chapters[id] = d.chapters[id]!.replace(/<span class="fn"[^>]*>\u200B<\/span>/, '<sup>1</sup>');
  }],
  ['a scene break lost', edit('<p class="scene-break">***</p>', '')],
  ['a scene break added', edit('<p>Last words.</p>', '<p class="scene-break">***</p><p>Last words.</p>')],
  ['a scene break at the end', edit('<p>Last words.</p>', '<p>Last words.</p><p class="scene-break">***</p>')],
  ['another bullet', edit('\u2022 rope', '\u25e6 rope')],
  ['a box unticked', edit('\u2611', '\u2610')],
  ['words outside a paragraph', edit('<p>Last words.</p>', 'Last words.')],
  ['words added between paragraphs', edit('<p>Last words.</p>', '<p>Last words.</p>stray')],
  ['an entity escaped a second time', edit('&eacute;', '&amp;eacute;')],
  ["a chapter's title changed", (d) => { (d.meta.chapterTitles[holding(d, 'The tide')] = 'Low tide'); }],
  ["a part's title changed", edit('<p>Book one</p>', '<p>Book on</p>')],
  ['a part marked as a chapter', (d) => { delete d.meta.chapterKinds[holding(d, '<p>Book one</p>')]; }],
  ['a chapter left out', (d) => { d.meta.chapterOrder.pop(); }],
  ['two chapters swapped', (d) => { d.meta.chapterOrder.reverse(); }],
  ['a chapter that is not listed', (d) => { (d.chapters['ch-99'] = '<p>stray</p>'); }],
];

test('every kind of break is caught', () => {
  assert.equal(missingWords(rich, 3, picked, faithful), null);
  for (const [name, spoil] of breaks) {
    const draft = structuredClone(faithful);
    spoil(draft);
    assert.notDeepEqual(draft, faithful, `${name}: the break changed nothing`);
    assert.notEqual(missingWords(rich, 3, picked, draft), null, name);
  }
});

test('a break is reported where it first shows', () => {
  const draft = structuredClone(faithful);
  edit('Last words.', 'Last wards.')(draft);
  const found = missingWords(rich, 3, picked, draft)!;
  assert.equal(found.chapterId, holding(faithful, 'Last words.'));
  assert.equal(found.row, rowsAt(rich, 3).find((r) => r.title === 'Low water')!.id);
  assert.match(found.expected, /^ords\./);
  assert.match(found.got, /^ards\./);
});

// ---- many pages ---------------------------------------------------------------------------

/** A seeded generator, so a failure can be run again. */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  const one = <T>(list: readonly T[]) => list[below(list.length)]!;
  const some = <T>(max: number, of: () => T) => Array.from({ length: below(max + 1) }, of);
  return { next, below, one, some };
}

function page(seed: number): string {
  const r = random(seed);
  const WORDS = ['\u00a0', '&nbsp;<i>x</i>', 'tide', 'rope', 'Vane', 'salt', '1.', 'a', '&amp;', '&lt;b&gt;', '&nbsp;', '&eacute;', '🌊', '"so"', '***', '#', '•', '…', '&#233;'];
  let notes = 0;
  const word = () => r.one(WORDS);
  const piece = (depth: number): string => {
    const kind = r.below(depth > 2 ? 3 : 14);
    if (kind === 3) return '<br>';
    if (kind === 4) return `[[${word()}]] [[far|${words(depth)}]]`;
    if (kind === 5) return `<a href="x.html">${words(depth)}</a><a href="y.html"></a>`;
    if (kind === 6) return `<sup><a href="#n${++notes}">${notes}</a></sup>`;
    if (kind === 7) return `<sup id="r${notes}"><a href="#n${1 + r.below(notes + 1)}">${1 + r.below(3)}</a></sup>`;
    if (kind === 8) return `<${r.one(['em', 'b', 'u', 's', 'strong', 'i', 'del', 'sub', 'span', 'mark', 'code', 'small'])}>`;
    if (kind === 9) return `</${r.one(['em', 'b', 'u', 's', 'strong', 'i', 'del', 'sub', 'span', 'code'])}>`;
    if (kind === 10) return `<${r.one(['i', 'b'])}>${words(depth)}</${r.one(['i', 'b'])}>`;
    if (kind === 11) return '\n  ';
    return word();
  };
  const words = (depth: number): string => r.some(5, () => piece(depth + 1)).join(' ');
  const list = (depth: number): string => {
    const tag = r.one(['ul', 'ol']);
    const items = r.some(3, () => `<li${r.one(['', '', '', ' value="12"'])}>${r.next() < 0.3 ? `<input type="checkbox"${r.next() < 0.5 ? ' checked' : ''}> ` : ''}${words(0)}${depth < 2 && r.next() < 0.3 ? list(depth + 1) : ''}</li>`);
    return `<${tag}${r.one(['', '', ' start="4"', ' type="i" reversed'])}>${items.join('')}</${tag}>`;
  };
  const heading = () => `<h${1 + r.below(5)}>${words(0)}</h${1 + r.below(5)}>`;
  const paragraph = () => `<p>${words(0)}</p>`;
  const quote = () => `<blockquote><p>${words(0)}</p>${r.next() < 0.3 ? `<h2>${words(0)}</h2>` : ''}</blockquote>`;
  const callout = () => `<blockquote data-callout="n"><p class="callout-title">${words(0)}</p>${r.next() < 0.5 ? list(1) : ''}<p>${words(0)}</p></blockquote>`;
  const noted = () => `<blockquote data-callout="n" id="n${++notes}"><p>${words(0)}</p></blockquote><p><sup><a href="#n${notes}">${notes}</a></sup></p>`;
  const block = (): string => r.one(blocks)();
  // one entry a kind of block, so a page is drawn from all of them
  const blocks: (() => string)[] = [
    heading,
    () => `<h${2 + r.below(2)}>${word()} ${words(0)}</h2>`,
    () => list(0),
    quote,
    callout,
    () => `<pre>${r.some(3, () => r.one(['***', '', '  indented [[x]]', 'plain'])).join('\n')}</pre>`,
    () => r.one(['<hr>', '<p>***</p>', '<p>* * *</p>', '<p>---</p>', '<p>#</p>', '<!-- a comment <h2> -->']),
    paragraph, paragraph, paragraph, paragraph, paragraph,
    () => `<div>${block()}${block()}</div>`,
    () => `<ul><li><h3>${words(0)}</h3>${block()}</li></ul>`,
    () => r.one(['<p><img src="x.png"></p>', '<table><tr><td>cell</td></tr></table>', '<p>{++typed++}</p>', '<h2></h2>', '<h3> </h3>']),
    () => `<h${1 + r.below(4)} id="n${1 + r.below(notes + 2)}">${words(0)}</h${1 + r.below(4)}>`,
    noted,
    () => `<ol><li>${words(0)}<blockquote data-callout="n">${words(0)}</blockquote>${words(0)}<pre>a\n***\nb</pre></li></ol>`,
    () => `<section><h${1 + r.below(3)}>${words(0)}<br>${words(0)}</h2></section>`,
  ];
  const body = r.some(25, block);
  const own = r.next() < 0.5 ? '<h1>Own</h1>' : '';
  // the notes the numbers lead to, some missing, set anywhere in the page
  for (let n = 1; n <= notes; n++) {
    if (r.next() < 0.2) continue;
    const text = r.one([`<p id="n${n}"><sup>${n}</sup> ${words(1)} <a href="#r${n}">back</a></p>`, `<ol><li id="n${n}">${words(1)}<a href="#z">${r.one(['↩', ' ^ ', '', ' '])}</a>${words(1)}</li></ol>`, `<p id="n${n}">${n}${r.one(['', '.', ')', ' '])} ${words(1)}</p>`, `<div id="n${n}"><p>[${n}] ${words(1)}</p><p>${words(1)}</p></div>`]);
    body.splice(r.below(body.length + 1), 0, text);
  }
  return note(own + body.join('\n'));
}

/** Every tag closes the one opened last, <br> aside. */
function balanced(html: string): boolean {
  const open: string[] = [];
  for (const [, closes, tag] of html.matchAll(/<(\/?)([a-z]+)[^<>]*>/g)) {
    if (tag === 'br') continue;
    if (!closes) open.push(tag!);
    else if (open.pop() !== tag) return false;
  }
  return !open.length;
}

/** The words NEO counts in the chapters' own bytes: no title, flag, marker or scene break. */
const printed = (draft: BookDraft) => draft.meta.chapterOrder.filter((id) => draft.meta.chapterKinds[id] !== 'part')
  .flatMap((id) => draft.chapters[id]!.split('</p>'))
  .reduce((n, p) => n + countWords(textOf(p.replace(/<span class="fn"[^>]*>\u200B<\/span>|\u2691/g, ''))), 0);

test('any page, at any level and with any rows picked, passes its own check and is a run of well-formed paragraphs', () => {
  const seen = { flags: 0, footnotes: 0, breaks: 0, parts: 0, pages: 0, markers: 0 };
  for (let seed = 1; seed <= 1500; seed++) {
    const r = random(seed * 7919);
    const read = readPage(page(seed), 'x');
    for (const level of [null, 1, 2, 3, 4, 5]) {
      const picks = rowsAt(read, level).filter((row) => !row.refused && r.next() < 0.75).map((row) => row.id);
      if (!picks.length) continue;
      const draft = make(read, level, picks);
      const where = `seed ${seed}, level ${level}`;
      assert.equal(missingWords(read, level, picks, draft), null, `${where}\n${read.html}`);
      const picked = new Set(picks);
      const rowWords = rowsAt(read, level, picked).filter((row) => picked.has(row.id)).reduce((n, row) => n + row.words, 0);
      assert.equal(rowWords, draft.meta.wordCount, where);
      assert.equal(printed(draft), draft.meta.wordCount, `${where}\n${read.html}`);
      for (const html of Object.values(draft.chapters)) {
        assert.match(html, /^(?:<p(?: class="scene-break")?>(?:(?!<\/?p\b).)*<\/p>)+$/s, where);
        assert.ok(balanced(html), `${where}: ${html}`);
        assert.doesNotMatch(html, /^<p class="scene-break">|<p class="scene-break">\*\*\*<\/p>$|(<p class="scene-break">\*\*\*<\/p>){2}/, where);
        seen.footnotes += html.split('class="fn"').length - 1;
        seen.breaks += html.split('scene-break').length - 1;
        seen.markers += html.split('\u2022').length - 1;
      }
      seen.flags += draft.stickies.length;
      seen.parts += Object.values(draft.meta.chapterKinds).filter((k) => k === 'part').length;
      seen.pages++;
    }
  }
  // the pages must reach what they are meant to try
  for (const [name, n] of Object.entries(seen)) assert.ok(n > 100, `${name}: ${n}`);
});
