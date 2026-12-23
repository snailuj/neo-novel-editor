// Rules for the suggestions typed in an ordinary HTML note as CriticMarkup
// (librarian/typed-marks.ts), on made-up notes:
// - Read-As-The-Grammar-Reads: every form is found whichever way its signs are written
//   (`>` raw or escaped), and none in code, a tag, a comment or the head;
// - Only-The-Mark-Changes: settling one changes no byte outside it, but for a block that
//   is the mark's own and one blank line beside it;
// - Tags-Stay-Even: a settled note's tags still pair up, or the mark is refused as it was;
// - Stale-Is-Refused: a mark that is no longer where it was read settles nothing;
// - Pieces-Cover-The-Mark: what is drawn is placed by the words each line shows.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markup, noteBlocks, textOf } from '../../../src/librarian/html-note.ts';
import { settleTyped, typedMarks, typedPieces, typedWords, type Settled, type TypedMark, type Verdict } from '../../../src/librarian/typed-marks.ts';

const note = (body: string, head = '') => `<!doctype html>\n<meta charset="utf-8">\n<title>Harbour</title>\n${head}<body>\n<h1>Harbour</h1>\n\n${body}\n</body>\n`;
const BY = 'author="Quill" date="2026-11-02T08:15:00Z" ripple="rp_1"';

const only = (html: string): TypedMark => {
  const found = typedMarks(html);
  assert.equal(found.length, 1, html);
  return found[0]!;
};
/** The note's body with its one mark settled, or why it was not. */
function settled(body: string, verdict: Verdict): string {
  const html = note(body);
  const done = settleTyped(html, only(html), verdict);
  if ('why' in done) return `refused: ${done.why}`;
  const [from, to] = [note('|').indexOf('|'), done.html.length - '\n</body>\n'.length];
  assert.equal(done.html.slice(0, from), html.slice(0, from), 'the bytes before the body');
  assert.ok(done.html.endsWith('\n</body>\n'), done.html);
  return done.html.slice(from, to);
}
const both = (body: string) => [settled(body, 'accept'), settled(body, 'decline')];
const htmlOf = (done: Settled) => {
  assert.ok('html' in done, JSON.stringify(done));
  return done.html;
};

// ---- reading ------------------------------------------------------------------------------

test('each form reads the same with its signs raw and escaped, with who made it, when and what it says', () => {
  const forms: [raw: string, escaped: string, kind: string, was: string, now: string, note: string][] = [
    [`{${BY}++tar++}`, `{${BY}++tar++}`, 'insertion', '', 'tar', ''],
    [`{${BY}=+tar+=}`, `{${BY}=+tar+=}`, 'insertion', '', 'tar', ''],
    [`{${BY}--rope--}`, `{${BY}--rope--}`, 'deletion', 'rope', '', ''],
    [`{${BY}~~rope~>tar~~}`, `{${BY}~~rope~&gt;tar~~}`, 'substitution', 'rope', 'tar', ''],
    [`{${BY}==rope==}`, `{${BY}==rope==}`, 'highlight', 'rope', '', ''],
    [`{${BY}>>Whose?&lt;<}`, `{${BY}&gt;&gt;Whose?&lt;&lt;}`, 'comment', '', '', 'Whose?'],
  ];
  for (const [raw, escaped, kind, was, now, comment] of forms) {
    for (const signs of [raw, escaped]) {
      const html = note(`<p>Old ${signs} lies here.</p>`);
      const mark = only(html);
      const text = (span: readonly [number, number] | null) => (span ? textOf(html.slice(...span)) : '');
      assert.deepEqual([mark.kind, mark.author, mark.date, text(mark.was), text(mark.now), text(mark.note)],
        [kind, 'Quill', '2026-11-02T08:15:00Z', was, now, comment], signs);
      assert.equal(mark.raw, signs);
      assert.equal(html.slice(mark.start, mark.end), signs);
    }
  }
});

test('a mark with no attributes, or only some, still reads', () => {
  const [bare, dated] = typedMarks(note('<p>{++a++} b {date="2026-11-02"--c--}</p>'));
  assert.deepEqual([bare!.author, bare!.date, dated!.author, dated!.date], ['', '', '', '2026-11-02']);
});

test('nothing is read in code, a tag, a comment, the title or the head, and what is beside it still is', () => {
  const html = note([
    '<p>Type <code>{++x++}</code> or <a title="{++x++}" href="A.html">this</a>.<!-- {++x++} --></p>',
    '<pre>{++x++}</pre>',
    '<p>{++read <code>++}</code> me++}</p>',
  ].join('\n'), '<meta name="summary" content="{++x++}">\n').replace('<title>Harbour', '<title>{++x++}');
  assert.equal(html.match(/\{\+\+x\+\+\}/g)!.length, 6);
  const mark = only(html);
  assert.equal(mark.raw, '{++read <code>++}</code> me++}');
});

test('nothing is read in a tag whose unquoted value holds a quote, nor in a declaration or an instruction', () => {
  for (const hidden of ['<a title=it\'s href="{++x++}">k</a>', '<a title=5" href="{++x++}">k</a>', '<![CDATA[{++x++}]]>', '<?php {++x++} ?>', '<!entity {++x++}>']) {
    for (const [before, after] of [['', ''], ["the tide's ", " isn't 5\" or 6\""]]) {
      assert.equal(only(note(`<p>${before}${hidden}${after} {++read++}</p>`)).raw, '{++read++}', hidden);
    }
  }
  // the words of such a link are still the note's
  assert.equal(only(note("<p><a title=it's href=A.html>{++x++}</a></p>")).raw, '{++x++}');
});

test('the first closer wins, a mark crosses items but not a paragraph or a blank line, and one sign cut by a tag is no sign', () => {
  assert.equal(only(note('<p>{++a {++b++} c++}</p>')).raw, '{++a {++b++}');
  for (const words of ['<p>{++a</p>\n<p>b++}</p>', '<li>{++a</li>\n\n<li>b++}</li>', '<p>{+<em>+a++}</em></p>', '<p>{~~a~~}</p>', '<td>{++a</td><td>b++}</td>']) {
    assert.deepEqual(typedMarks(note(words)), [], words);
  }
  assert.equal(only(note('<ul>\n<li>a{++</li>\n<li>b++}</li>\n</ul>')).raw, '{++</li>\n<li>b++}');
});

test('a mark says whether it adds or drops words, a paragraph or a list item', () => {
  const of = (body: string) => only(note(body)).of;
  assert.equal(of('<p>a {++b++}</p>'), 'words');
  assert.equal(of('<p>{++b++}</p>'), 'paragraph');
  assert.equal(of('<p>{--b--}</p>'), 'paragraph');
  assert.equal(of('<p>{++- b++}</p>'), 'item');
  assert.equal(of('<p>{++2. b++}</p>'), 'item');
  assert.equal(of('<p>{++-b, or not++}</p>'), 'paragraph');
  assert.equal(of('<p>{++1914 was wet++}</p>'), 'paragraph');
  assert.equal(of('<ul>\n<li>{++b++}</li>\n</ul>'), 'item');
  assert.equal(of('<ul>\n<li>a{++</li>\n<li>b++}</li>\n</ul>'), 'item');
  assert.equal(of('<h2>{++b++}</h2>'), 'heading');
});

// ---- settling -----------------------------------------------------------------------------

test('within a paragraph or an item, only the mark goes and the words chosen stay with their links', () => {
  const link = '<a href="Kelp.html">Kelp</a>';
  const cases: [inner: string, accept: string, decline: string][] = [
    [`x {${BY}~~old~&gt;new ${link}~~} y`, `x new ${link} y`, 'x old y'],
    [`x {${BY}~~old ${link}~>new~~} y`, 'x new y', `x old ${link} y`],
    [`x {${BY}++new &amp; ${link}++} y`, `x new &amp; ${link} y`, 'x  y'],
    [`x {${BY}--old <em>wet</em>--} y`, 'x  y', 'x old <em>wet</em> y'],
    [`{~~a~>b~~}`, 'b', 'a'],
    [`<strong>{++a++}</strong> y`, '<strong>a</strong> y', '<strong></strong> y'],
  ];
  for (const [inner, accept, decline] of cases) {
    assert.deepEqual(both(`<p>${inner}</p>`), [`<p>${accept}</p>`, `<p>${decline}</p>`], inner);
    const list = (words: string) => `<ul>\n<li>${words}</li>\n<li>last</li>\n</ul>`;
    assert.deepEqual(both(list(inner)), [list(accept), list(decline)], inner);
  }
});

test('a highlight keeps its words and a comment goes, whichever way it is dismissed', () => {
  for (const verdict of ['accept', 'decline'] as const) {
    assert.equal(settled('<p>x {==<em>a</em>==} y</p>', verdict), '<p>x <em>a</em> y</p>');
    assert.equal(settled('<p>x{&gt;&gt;Why?&lt;&lt;} y</p>', verdict), '<p>x y</p>');
  }
});

test('a paragraph of its own is kept whole, or goes with its line and one blank line', () => {
  const add = `<p>{${BY}++New <em>words</em>.++}</p>`;
  assert.deepEqual(both(`<p>a</p>\n\n${add}\n\n<h2>b</h2>`), ['<p>a</p>\n\n<p>New <em>words</em>.</p>\n\n<h2>b</h2>', '<p>a</p>\n\n<h2>b</h2>']);
  // last in the note: the blank line before it goes, so none is left hanging
  assert.deepEqual(both(`<p>a</p>\n\n${add}`), ['<p>a</p>\n\n<p>New <em>words</em>.</p>', '<p>a</p>']);
  assert.equal(settled(`<p>a</p>\n${add}\n<p>b</p>`, 'decline'), '<p>a</p>\n<p>b</p>');
  assert.equal(settled(`<p>a</p>${add}<p>b</p>`, 'decline'), '<p>a</p><p>b</p>');
  assert.equal(settled(`<p>a</p>\n\n  ${add}  \n  \n<p>b</p>`, 'decline'), '<p>a</p>\n\n<p>b</p>');
  // its words are the writer's: a deletion of the whole takes the paragraph when accepted
  assert.deepEqual(both('<p>a</p>\n\n<p>{--b--}</p>\n\n<p>c</p>'), ['<p>a</p>\n\n<p>c</p>', '<p>a</p>\n\n<p>b</p>\n\n<p>c</p>']);
  assert.equal(settled('<p>a</p>\n\n<p>{>>b<<}</p>\n\n<p>c</p>'.replace('<<', '&lt;&lt;'), 'accept'), '<p>a</p>\n\n<p>c</p>');
});

test('no empty element is left where a whole block was declined, and a table keeps its cells', () => {
  assert.equal(settled('<p>a</p>\n<ul>\n<li>{++b++}</li>\n</ul>\n<p>c</p>', 'decline'), '<p>a</p>\n<p>c</p>');
  assert.equal(settled('<ul>\n<li>a</li>\n<li>{++b++}</li>\n</ul>', 'decline'), '<ul>\n<li>a</li>\n</ul>');
  assert.equal(settled('<p>a</p>\n\n<blockquote><p><strong>{++b++}</strong></p></blockquote>\n\n<p>c</p>', 'decline'), '<p>a</p>\n\n<p>c</p>');
  assert.equal(settled('<table>\n<tr><td>a</td><td>{++b++}</td></tr>\n</table>', 'decline'), '<table>\n<tr><td>a</td><td></td></tr>\n</table>');
});

test('a paragraph that adds a list item joins the list right before it, or starts one', () => {
  const add = (words: string) => `<p>{${BY}++${words}++}</p>`;
  const list = (tag: string, ...items: string[]) => [`<${tag}>`, ...items.map((i) => `<li>${i}</li>`), `</${tag}>`].join('\n');
  const cases: [before: string, words: string, after: string][] = [
    [list('ul', 'a'), '- New <em>item</em>', list('ul', 'a', 'New <em>item</em>')],
    [list('ol', 'a'), '2. b', list('ol', 'a', 'b')],
    ['<ul><li>a</li></ul>', '* b', '<ul><li>a</li><li>b</li></ul>'],
    [`<ul>\n<li>a\n${list('ul', 'deep')}\n</li>\n</ul>`, '- b', `<ul>\n<li>a\n${list('ul', 'deep')}\n</li>\n<li>b</li>\n</ul>`],
  ];
  for (const [before, words, after] of cases) {
    for (const next of ['\n\n<h2>z</h2>', '\n\n<ul>\n<li>z</li>\n</ul>', '']) {
      assert.deepEqual(both(`${before}\n\n${add(words)}${next}`), [`${after}${next}`, `${before}${next}`], words);
    }
  }
  // no list right before it, or a list of the other sort
  assert.equal(settled(`<p>a</p>\n\n${add('- b')}\n\n<p>c</p>`, 'accept'), `<p>a</p>\n\n${list('ul', 'b')}\n\n<p>c</p>`);
  assert.equal(settled(`<p>a</p>\n\n${add('1. b')}\n\n<p>c</p>`, 'accept'), `<p>a</p>\n\n${list('ol', 'b')}\n\n<p>c</p>`);
  assert.equal(settled(`${list('ol', 'a')}\n\n${add('- b')}`, 'accept'), `${list('ol', 'a')}\n\n${list('ul', 'b')}`);
  // several lines, several items
  assert.equal(settled(`${list('ul', 'a')}\n\n${add('- b\n- c')}`, 'accept'), list('ul', 'a', 'b', 'c'));
});

test('an insertion that crosses list items leaves both items, or the first as it stood', () => {
  const list = (words: string) => `<ul>\n<li>${words}</li>\n<li>z</li>\n</ul>`;
  assert.deepEqual(both(list(`a{${BY}++</li>\n<li>b++}`)), [list('a</li>\n<li>b'), list('a')]);
  assert.deepEqual(both(list(`a{${BY}++, more</li>\n<li>b</li>\n<li>c++}`)), [list('a, more</li>\n<li>b</li>\n<li>c'), list('a')]);
});

test('a mark that cuts through formatting or a list so the tags would not pair up is refused, and the other way still settles', () => {
  const cut = `<p><strong>No {${BY}~~rope.</strong>~&gt;tar.** It ~~} dries.</p>`;
  assert.deepEqual(both(cut), ['refused: formatting', '<p><strong>No rope.</strong> dries.</p>']);
  assert.deepEqual(both('<p>a {++<em>b++} c</em></p>'), ['<p>a <em>b c</em></p>', 'refused: formatting']);
  assert.deepEqual(both('<p>a {++<em>b++} c</p>'), ['refused: formatting', '<p>a  c</p>'], 'never paired, so it cannot be kept');
  assert.deepEqual(both('<p>a {++<b><i>b</b></i>++} c</p>'), ['refused: formatting', '<p>a  c</p>'], 'crossed tags are not pairs');
  assert.deepEqual(both('<ul>\n<li>a{++\n<ul>\n<li>b++}</li>\n</ul>\n</li>\n</ul>')[1], 'refused: list');
  assert.equal(settled('<p>{++- <em>b\n- c</em>++}</p>', 'accept'), 'refused: formatting', 'formatting that runs over two items');
  assert.deepEqual(both('<p>a {++<br>b <img src="k.png">++} c</p>'), ['<p>a <br>b <img src="k.png"> c</p>', '<p>a  c</p>'], 'a tag with no end is even');
});

/** Whether every tag that needs an end has it, in order. */
function balanced(html: string): boolean {
  const open: string[] = [];
  for (const m of markup(html)) {
    if (!m.tag || m.silent || ['meta', 'br'].includes(m.tag)) continue;
    if (!m.closes) open.push(m.tag);
    else if (open.pop() !== m.tag) return false;
  }
  return !open.length;
}

/** Made-up bodies of paragraphs, lists and quotes with marks in them, some run over list items or cut through tags; the same on every run. */
function* bodies(count: number): Generator<string> {
  let seed = 5;
  const under = (n: number) => { seed = (seed * 48271) % 0x7fffffff; return (seed >> 3) % n; };
  const pick = <T>(from: readonly T[]): T => from[under(from.length)]!;
  const word = () => pick(['tar', 'rope', '&amp;', '<em>wet</em>', '<a href="A.html">kelp</a>', '<strong>', '</strong>', '<br>', 'a &lt; b']);
  const words = () => Array.from({ length: 1 + under(3) }, word).join(' ');
  const across = () => pick(['', '', '</li>\n<li>', '</li><li>', '\n<ul>\n<li>', '</li>\n</ul>\n', '\n- ', '</li>\n</ul>\n</li>\n<li>']);
  const mark = () => {
    const [open, close] = pick([['++', '++'], ['--', '--'], ['==', '=='], ['&gt;&gt;', '&lt;&lt;'], ['>>', '&lt;&lt;'], ['~~', '~~']] as const);
    const run = () => `${words()}${across()}${words()}`;
    return `{${pick(['', 'author="Quill" '])}${open}${pick(['', '- ', '1. '])}${run()}${open === '~~' ? `~&gt;${run()}` : ''}${close}}`;
  };
  const line = () => pick([mark, words, () => `${words()} ${mark()}`, () => `${mark()} ${words()}`])();
  const block = (): string => pick([
    () => `<p>${line()}</p>`, () => `<blockquote><p>${line()}</p></blockquote>`, () => `<ul>\n<li>${line()}</li>\n<li>${line()}</li>\n</ul>`,
    () => `<ul>\n<li>${line()}\n<ul>\n<li>${line()}</li>\n</ul>\n</li>\n<li>${line()}</li>\n</ul>`,
  ])();
  for (let i = 0; i < count; i++) yield Array.from({ length: 1 + under(3) }, block).join('\n\n');
}

test('whatever a mark holds and wherever it stands, a note whose tags pair up still does once it is settled, or it is refused', () => {
  const seen: Record<string, number> = {};
  for (const body of bodies(100_000)) {
    const html = note(body).replace('<body>', '<div>').replace('</body>', '</div>');
    if (!balanced(html)) continue;
    for (const mark of typedMarks(html)) {
      for (const verdict of ['accept', 'decline'] as const) {
        const done = settleTyped(html, mark, verdict);
        const what = `${mark.kind} ${'why' in done ? done.why : 'settled'}`;
        seen[what] = (seen[what] ?? 0) + 1;
        if ('html' in done) assert.ok(balanced(done.html), `${verdict} ${mark.raw}\nin ${html}\ngives ${done.html}`);
      }
    }
  }
  for (const kind of ['insertion', 'deletion', 'substitution', 'comment']) {
    for (const end of ['settled', 'list', 'formatting']) assert.ok((seen[`${kind} ${end}`] ?? 0) > 5, `${kind} ${end}: ${JSON.stringify(seen)}`);
  }
  assert.ok(seen['highlight settled']! > 100 && !seen['highlight list'], JSON.stringify(seen));
});

test('a comment that starts in one list and ends in another is refused, and one that runs over two items is not', () => {
  assert.deepEqual(both('<ul><li>x{>>a<ul><li>b&lt;&lt;} y</li></ul></li></ul>'), ['refused: list', 'refused: list']);
  assert.deepEqual(both('<ul><li>x{>>a</li><li>b&lt;&lt;} y</li></ul>'), ['<ul><li>x y</li></ul>', '<ul><li>x y</li></ul>']);
});

test('a tag that opens in the words that would go and ends in a later item is not left without its start', () => {
  assert.equal(settled('<ul><li>{~~a <strong>b~&gt;x~~}<ul><li>c</li></ul>d</strong></li></ul>', 'accept'), 'refused: formatting');
});

test('two marks in one paragraph, and a highlight with its comments, settle one at a time in any order', () => {
  const html = note(`<p>{${BY}==a==}{${BY}&gt;&gt;q&lt;&lt;}{&gt;&gt;r&lt;&lt;} and {++b++}{~~c~&gt;d~~}</p>`);
  assert.deepEqual(typedMarks(html).map((m) => m.kind), ['highlight', 'comment', 'comment', 'insertion', 'substitution']);
  const settleAll = (pick: (marks: TypedMark[]) => TypedMark) => {
    let now = html;
    for (let left = typedMarks(now); left.length; left = typedMarks(now)) now = htmlOf(settleTyped(now, pick(left), 'accept'));
    return now;
  };
  const want = note('<p>a and bd</p>');
  assert.equal(settleAll((m) => m[0]!), want);
  assert.equal(settleAll((m) => m.at(-1)!), want);
});

test('a mark that is not where it was read is refused as stale, a copy of it elsewhere included', () => {
  const html = note('<p>x {++a++} y</p>');
  const mark = only(html);
  const done = htmlOf(settleTyped(html, mark, 'accept'));
  for (const now of [done, html.replace('x ', 'xx '), html.replace('++a++', '++b++'), html.replace('{++a++}', '<code>{++a++}</code>'), '']) {
    assert.deepEqual(settleTyped(now, mark, 'accept'), { why: 'stale' }, now);
  }
  // a change after it leaves it where it was
  assert.equal(htmlOf(settleTyped(html.replace(' y', ' z'), mark, 'accept')), note('<p>x a z</p>'));
});

// ---- drawing ------------------------------------------------------------------------------

test('the pieces of a mark cover it, line by line, at the words each line shows', () => {
  const html = note([
    `<p>One &amp; {${BY}~~<em>two</em>~&gt;tw<a href="A.html">o &lt;b</a>~~}.</p>`,
    '<ul>\n<li>a{++</li>\n<li>b++}</li>\n</ul>',
    '<p>{++- c++}</p>',
  ].join('\n\n'));
  const lines = noteBlocks(html).map((b) => b.text);
  const shown = typedPieces(html, typedMarks(html)).map((p) => [p.mark, p.line, p.part, lines[p.line]!.slice(p.off, p.off + p.len)]);
  assert.deepEqual(shown, [
    [0, 1, 'sign', `{${BY}~~`], [0, 1, 'was', 'two'], [0, 1, 'sign', '~>'], [0, 1, 'now', 'two <b'], [0, 1, 'sign', '~~}'],
    [1, 2, 'sign', '{++'], [1, 3, 'now', 'b'], [1, 3, 'sign', '++}'],
    [2, 4, 'sign', '{++- '], [2, 4, 'now', 'c'], [2, 4, 'sign', '++}'],
  ]);
});

test('the pieces of thousands of marks are read in one pass over the note, in one paragraph and in many', () => {
  const COUNT = 4000;
  for (const body of ['<p>one {++two++}</p>\n'.repeat(COUNT), `<p>${'one {++two++} '.repeat(COUNT)}</p>`]) {
    const html = note(body);
    const marks = typedMarks(html);
    let read = 0;
    const pieces = typedPieces(html, marks, (part) => { read += part.length; return textOf(part); });
    assert.equal(pieces.length, COUNT * 3);
    assert.ok(read <= html.length, `${read} characters read of ${html.length}`);
  }
});

test('the pieces are placed by the text as the reader given reads it, a raw closer before a later tag included', () => {
  // as a browser reads them: `<<}` is text, and caf&eacute; is four letters
  const browser = (html: string) => html.replace(/<\/?[a-z][^>]*>/g, '').replaceAll('&eacute;', '\u00e9');
  const shown = (body: string) => {
    const html = note(body);
    return typedPieces(html, typedMarks(html), browser).map((p) => [p.part, p.off, p.text]);
  };
  assert.deepEqual(shown('<p>x {>>q<<} and <em>b</em></p>'), [['sign', 2, '{>>'], ['note', 5, 'q'], ['sign', 6, '<<}']]);
  assert.deepEqual(shown('<p>caf&eacute; {++b&eacute;++}</p>'), [['sign', 5, '{++'], ['now', 8, 'b\u00e9'], ['sign', 10, '++}']]);
});

test('a highlight and a comment are drawn as such', () => {
  const html = note('<p>{==a==}{&gt;&gt;q&lt;&lt;}</p>');
  assert.deepEqual(typedPieces(html, typedMarks(html)).map((p) => [p.part, p.off, p.len]), [
    ['sign', 0, 3], ['mark', 3, 1], ['sign', 4, 3], ['sign', 7, 3], ['note', 10, 1], ['sign', 11, 3],
  ]);
});

test('the words of a mark read as they would on the page, a new item without its dash', () => {
  const words = (body: string) => { const html = note(body); return typedWords(html, only(html)); };
  assert.deepEqual(words('<p>a {~~old &amp; <em>wet</em>~&gt; new ~~}</p>'), { was: 'old & wet', now: 'new', note: '' });
  assert.deepEqual(words('<p>{++- <a href="A.html">b</a>++}</p>'), { was: '', now: 'b', note: '' });
  assert.deepEqual(words('<ul>\n<li>a{++</li>\n<li>b++}</li>\n</ul>'), { was: '', now: 'b', note: '' });
  assert.deepEqual(words('<p>{==a==}</p>'), { was: 'a', now: '', note: '' });
  assert.deepEqual(words('<p>{&gt;&gt;q&lt;&lt;}</p>'), { was: '', now: '', note: 'q' });
  const html = note('<p>{==a==}</p>');
  assert.equal(typedWords(html, only(html), (part) => `${part}!`).was, 'a!', 'as the reader given reads them');
});
