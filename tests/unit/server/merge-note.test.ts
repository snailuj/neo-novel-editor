// Rules for the merge of an ordinary HTML note (a whole document: properties, headings, lists,
// quotations and tables), by example and on random notes of short, repetitive prose:
// - Page-Or-Card: every paragraph, item and heading the device wrote is on the page or on a
//   card, or the merge is refused and the device keeps its file;
// - Server-Stands: every one the server has is on the page, unless the device took it out;
// - Still-A-Note: the page is nested as it was: no item outside a list, no list left open;
// - Card-Fits: a card finds its place in the file, and accepting it swaps those words, keeps
//   the page nested and moves no other line.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeHtml } from '../../../server/merge/html.ts';
import { blocks } from '../../../server/merge/page.ts';
import { lettersAndNotes, letters, paragraphHtml } from '../../../src/hoard/html.ts';
import { aim, pageLetters, swapIn } from '../../../src/hoard/marks/swap.ts';
import { edit, paragraph, random } from './prose.ts';

const HEAD = '<!doctype html>\n<meta charset="utf-8">\n<title>Tide</title>\n<meta name="tags" content="harbour">\n';
const note = (body: string, head = HEAD) => `${head}<body>\n${body}\n</body>\n`;
const run = (b: string, s: string, o: string) => mergeHtml(Buffer.from(b), Buffer.from(s), Buffer.from(o));
/** The merged note and each card as [block, what it would take out, what it would put in]; null when refused. */
const merge = (b: string, s: string, o: string) => {
  const r = run(b, s, o);
  return r === null ? null : [r.bytes.toString(), ...r.suggestions.map((x) => [x.pIdx, x.swap.page, x.swap.card])];
};

const BODY = `<h1>Tide</h1>

<p>The boat was
gone.</p>

<ul>
<li>Rope</li>
<li>Lamp
<ul>
<li>Oil</li>
</ul></li>
<li>Bell</li>
</ul>

<blockquote>
<p>Nobody spoke.</p>
</blockquote>

<table>
<tr><th>Day</th><th>Hour</th></tr>
<tr><td>Monday</td><td>Six</td></tr>
</table>

<pre><code>one

two</code></pre>

<p>The café was shut.</p>`;
const NOTE = note(BODY);
const with_ = (...swaps: [string, string][]) => swaps.reduce((html, [a, b]) => { assert.ok(html.includes(a), a); return html.replace(a, b); }, NOTE);

test('a note is cut by its lines, never inside a paragraph, a code block or a tag, and joins back to the same text', () => {
  const odd = note(`${BODY}\n<!-- a\nb -->\n<style>\n.a {}\n</style>\n<p class="a"\n id="b">Held.</p>\n<p>\nApart.\n</p>`);
  for (const html of [NOTE, odd, `\ufeff${odd}`, odd.replaceAll('\n', '\r\n'), odd.trimEnd()]) {
    const latin1 = Buffer.from(html).toString('latin1');
    const parts = blocks(latin1);
    assert.equal(parts.join(''), latin1);
    const has = (text: string) => assert.ok(parts.some((x) => x.trim() === text.replaceAll('\n', html.includes('\r') ? '\r\n' : '\n')), text);
    for (const line of ['<p>The boat was\ngone.</p>', '<ul>', '<li>Rope</li>', '<li>Oil</li>', '<tr><td>Monday</td><td>Six</td></tr>', '<pre><code>one\n\ntwo</code></pre>', '<title>Tide</title>']) has(line);
    if (html !== NOTE) for (const piece of ['<!-- a\nb -->', '<style>\n.a {}\n</style>', '<p class="a"\n id="b">Held.</p>', '<p>\nApart.\n</p>']) has(piece);
  }
});

test('changes to different paragraphs, items, rows, headings and properties of a note all go in', () => {
  assert.deepEqual(
    merge(NOTE, with_(['>Rope<', '>Wet rope<'], ['Nobody spoke', 'Nobody moved'], ['content="harbour"', 'content="sea"'], ['>Six<', '>Seven<']), with_(['was\ngone', 'had\ngone'], ['<li>Bell</li>', '<li>Bell</li>\n<li>Net</li>'], ['café', 'old café'], ['<h1>Tide', '<h1>High tide'])),
    [with_(['>Rope<', '>Wet rope<'], ['Nobody spoke', 'Nobody moved'], ['content="harbour"', 'content="sea"'], ['>Six<', '>Seven<'], ['was\ngone', 'had\ngone'], ['<li>Bell</li>', '<li>Bell</li>\n<li>Net</li>'], ['café', 'old café'], ['<h1>Tide', '<h1>High tide'])],
  );
});

test('a paragraph, an item or a heading of a note that both sides changed keeps the server\'s words, and the device\'s go on a card', () => {
  const cases: [string, string, string, number][] = [
    ['<p>The boat was\ngone.</p>', '<p>The boat was\nback.</p>', '<p>The <em>boat</em> had gone.</p>', 1],
    ['<li>Rope</li>', '<li>Wet rope</li>', '<li>Dry rope</li>', 2],
    ['<li>Oil</li>', '<li>Oil can</li>', '<li>Whale oil</li>', 4],
    ['<p>Nobody spoke.</p>', '<p>Nobody moved.</p>', '<p>He spoke.</p>', 6],
    ['<h1>Tide</h1>', '<h1>High tide</h1>', '<h1>Low tide</h1>', 0],
    ['<p>The café was shut.</p>', '<p>The café was open.</p>', '<p>The café had burnt.</p>', 12],
  ];
  for (const [was, theirs, mine, pIdx] of cases) {
    const r = run(NOTE, with_([was, theirs]), with_([was, mine]))!;
    assert.deepEqual([r.bytes.toString(), r.suggestions.map((x) => [x.kind, x.pIdx, x.swap])], [with_([was, theirs]), [['substitution', pIdx, { page: [theirs], card: [mine] }]]]);
    assert.equal(swapIn(r.bytes.toString(), r.suggestions[0]), with_([was, mine]), 'accepted, the note is as the device had it');
  }
});

test('a paragraph or an item the server took out of a note and the device changed is a card that puts it back', () => {
  const back = (gone: string, mine: [string, string]) => {
    const server = with_([gone, '']);
    const r = run(NOTE, server, with_(mine))!;
    assert.equal(r.bytes.toString(), server);
    assert.equal(r.suggestions.length, 1);
    return [r.suggestions[0].swap, swapIn(server, r.suggestions[0])];
  };
  assert.deepEqual(back('<li>Bell</li>\n', ['>Bell<', '>Brass bell<']), [{ page: [], card: ['<p>Brass bell</p>'], after: '<p>The boat was\ngone.</p>' }, with_(['<li>Bell</li>\n', ''], ['gone.</p>', 'gone.</p>\n<p>Brass bell</p>'])], 'with no item beside it, as a paragraph');
  const list = '<ul>\n<li>A</li>\n<li>B</li>\n<li>C</li>\n</ul>';
  const r = run(note(list), note(list.replace('<li>B</li>\n', '')), note(list.replace('B', 'Bee')))!;
  assert.deepEqual(r.suggestions.map((x) => x.swap), [{ page: [], card: ['<li>Bee</li>'], after: '<li>A</li>' }]);
  assert.equal(swapIn(r.bytes.toString(), r.suggestions[0]), note(list.replace('B', 'Bee')));
});

test('a clash in a note that no card can carry refuses the merge', () => {
  for (const [was, theirs, mine] of [
    ['<td>Six</td>', '<td>Seven</td>', '<td>Eight</td>'],
    ['content="harbour"', 'content="sea"', 'content="shore"'],
    ['<title>Tide', '<title>High tide', '<title>Low tide'],
    ['one\n\ntwo', 'one', 'two'],
    ['<li>Rope</li>', '<li>Wet rope</li>', '<li>Rope <table><tr><td>x</td></tr></table></li>'],
  ]) assert.equal(run(NOTE, with_([was, theirs]), with_([was, mine])), null, was);
  assert.equal(run(NOTE, with_(['Rope', 'Wet rope']), '<p>Rope.</p>'), null, 'a note against a page of NEO\'s own');
});

test('a merge that would leave a list or a table open, or a property twice, is refused', () => {
  const list = '<ul>\n<li>A</li>\n</ul>';
  const both = note(`<p>One.</p>\n${list}\n<p>Two.</p>`);
  assert.equal(run(both, both.replace(`${list}\n`, ''), both.replace('<li>A</li>', '<li>A</li>\n<li>B</li>')), null, 'an item for a list that is gone');
  const status = (v: string) => with_(['<body>', `<meta name="draft_status" content="${v}">\n<body>`]);
  assert.equal(run(NOTE, status('revised'), status('updraft')), null);
  assert.equal(merge(NOTE, status('revised'), with_(['<body>', '<meta name="tags" content="sea">\n<body>']))?.length, 1, 'two properties both go in');
});

test('lists put in on both sides at one place are both there, and the same one once', () => {
  const list = (...items: string[]) => `<ul>\n${items.map((t) => `<li>${t}</li>\n`).join('')}</ul>`;
  const at = (...lists: string[]) => note(['<p>One.</p>', ...lists, '<p>Two.</p>'].join('\n'));
  assert.deepEqual(merge(at(), at(list('A')), at(list('B'))), [at(list('A'), list('B'))]);
  assert.deepEqual(merge(at(), at(list('A')), at(list('A'))), [at(list('A'))]);
  assert.deepEqual(merge(at(), at(list('A', 'B')), at(list('A'))), [at(list('A', 'B'))]);
});

// Rule: what one side adds that is no paragraph -- a comment, a rule, a callout, a script -- is on the page once, or the merge is refused.
test('a line with no words that the device puts in beside a paragraph both sides put in is on the page once', () => {
  const at = (...added: string[]) => note(['<p>One.</p>', ...added, '<p>Two.</p>'].join('\n'));
  const list = '<ul>\n<li>A</li>\n</ul>';
  for (const line of ['<!-- remember the ferry -->', '<!-- two\nlines -->', '<hr>', '<img src="a.png">', '<script src="a.js"></script>', '<div><video src="a.mp4"></video></div>']) {
    for (const same of ['<p>New.</p>', list]) {
      for (const mine of [[same, line], [line, same]]) assert.deepEqual(merge(at(), at(same), at(...mine)), [at(same, line)], mine.join('\n'));
      assert.deepEqual(merge(at(), at(same, line), at(same, line)), [at(same, line)], 'both put in both');
      assert.deepEqual(merge(at(), at(same, line), at(same)), [at(same, line)], 'the server\'s own');
    }
    assert.deepEqual(merge(at(), at(line, '<p>S.</p>'), at(line, '<p>D.</p>')), [at(line, '<p>S.</p>', '<p>D.</p>')], 'one line before two paragraphs');
    // the line is no other line of its kind that went from somewhere else
    assert.deepEqual(merge(at('<hr class="old">', '<p>Mid.</p>'), at('<hr class="old">', '<p>Mid.</p>'), at('<p>Mid.</p>', line)), [at('<p>Mid.</p>', line)], line);
  }
  assert.equal(run(at(), at('<p>New.</p>'), at('<blockquote data-callout="warning">\n<p>New.</p>\n</blockquote>')), null, 'the callout is on no card');
  assert.equal(run(note('<p>One.</p>', '<!doctype html>\n'), note('<p>One.</p>', '<!doctype html>\n<title>S</title>\n'), note('<p>One.</p>', '<!doctype html>\n<title>D</title>\n')), null, 'a note has one title');
});

test('a comment that both sides changed refuses the merge', () => {
  const at = (c: string) => note(`<p>One.</p>\n<!-- ${c} -->\n<p>Two.</p>`);
  assert.equal(run(at('a'), at('b'), at('c')), null);
  assert.deepEqual(merge(at('a'), at('b'), at('a').replace('Two', 'Too')), [at('b').replace('Two', 'Too')]);
});

// ---- random notes ------------------------------------------------------------------------

type Part = { k: 'p' | 'h2' | 'comment'; t: string } | { k: 'ul' | 'ol' | 'quote' | 'table'; items: string[] };
const row = (t: string) => { const [a, ...b] = t.split(' '); return `<tr><td>${a}</td><td>${b.join(' ')}</td></tr>`; };
/** Some have white space inside their tags, which no reader of a note counts. */
const spaced = (t: string) => (t.length % 7 === 0 ? `  ${t}\n` : t);
const htmlOf = (x: Part): string => {
  if (x.k === 'comment') return `<!-- ${x.t} -->`;
  if ('t' in x) return `<${x.k}>${spaced(x.t)}</${x.k}>`;
  if (x.k === 'quote') return `<blockquote>\n${x.items.map((t) => `<p>${spaced(t)}</p>\n`).join('')}</blockquote>`;
  if (x.k === 'table') return `<table>\n${x.items.map((t) => `${row(t)}\n`).join('')}</table>`;
  return `<${x.k}>\n${x.items.map((t) => `<li>${spaced(t)}</li>\n`).join('')}</${x.k}>`;
};
const render = (parts: readonly Part[]) => note(['<h1>Tide</h1>', ...parts.map(htmlOf)].join('\n\n'));
const words = (r: () => number) => paragraph(r).replaceAll('"', '');
const part = (r: () => number): Part => {
  const x = r();
  if (x < 0.46) return { k: 'p', t: words(r) };
  if (x < 0.5) return { k: 'comment', t: words(r) };
  if (x < 0.6) return { k: 'h2', t: words(r) };
  return { k: x < 0.8 ? 'ul' : x < 0.85 ? 'ol' : x < 0.95 ? 'quote' : 'table', items: Array.from({ length: 1 + Math.floor(r() * 4) }, () => words(r)) };
};
function changed(r: () => number, parts: readonly Part[], most: number): Part[] {
  const list = structuredClone(parts) as Part[];
  for (let n = 1 + Math.floor(r() * most); n > 0; n -= 1) {
    const i = Math.floor(r() * list.length);
    const x = r();
    if (list.length === 0 || x < 0.2) { list.splice(Math.floor(r() * (list.length + 1)), 0, part(r)); continue; }
    if (x < 0.26) { list.splice(i, 1); continue; }
    if (x < 0.3) { list.splice(Math.floor(r() * list.length), 0, ...list.splice(i, 1)); continue; }
    const it = list[i];
    if ('t' in it) { it.t = edit(r, it.t); continue; }
    const at = Math.floor(r() * it.items.length);
    if (x < 0.45) it.items.splice(Math.floor(r() * (it.items.length + 1)), 0, words(r));
    else if (x < 0.55 && it.items.length > 1) it.items.splice(at, 1);
    else it.items[at] = edit(r, it.items[at] ?? '');
  }
  return list;
}

const INSIDE: Record<string, RegExp> = { ul: /^li$/, ol: /^li$/, table: /^tr$/, tr: /^td$/, blockquote: /^p$/, body: /^(?:h1|h2|p|ul|ol|blockquote|table)$/ };
/** Fails unless each tag of the generated body closes, and holds only what it may. */
function assertNested(html: string, why: string): void {
  const stack: string[] = ['body'];
  for (const [, end, tag] of html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).matchAll(/<(\/?)(h1|h2|p|ul|ol|li|blockquote|table|tr|td)>/g)) {
    if (end) { assert.equal(stack.pop(), tag, why); continue; }
    assert.match(tag, INSIDE[stack.at(-1)!] ?? /^$/, why);
    stack.push(tag);
  }
  assert.deepEqual(stack, ['body'], why);
}
const count = (list: readonly string[]) => { const m = new Map<string, number>(); for (const x of list) m.set(x, (m.get(x) ?? 0) + 1); return (x: string) => m.get(x) ?? 0; };
/** What the merge moves as one: a paragraph, an item, a heading, a row or a comment. */
const texts = (html: string) => [...html.matchAll(/<(h1|h2|p|li|tr)>([\s\S]*?)<\/\1>|<!--.*?-->/g)].map((m) => (m[1] ? letters(m[2].trim()) : m[0]));
const NOTES = Number(process.env.MERGE_PAGES ?? 20000);

for (const edits of [1, 4]) {
  test(`on random notes, up to ${edits} edit(s) on each side`, () => {
    const seen = { clean: 0, carded: 0, items: 0, put: 0, refused: 0, left: 0 };
    for (let seed = 1; seed <= NOTES; seed += 1) {
      const r = random(seed * 7907 + edits);
      const base = Array.from({ length: 1 + Math.floor(r() * 6) }, () => part(r));
      const shared = r() < 0.2 ? changed(r, base, 1) : base;
      const [bh, sh, oh] = [base, changed(r, shared, edits), changed(r, shared, edits)].map(render);
      const m = run(bh, sh, oh);
      if (m === null) { seen.refused += 1; continue; }
      const html = m.bytes.toString();
      const all = `seed ${seed}\n${bh}\n==== server\n${sh}\n==== offline\n${oh}\n==== merged\n${html}\n${m.suggestions.map((x) => JSON.stringify([x.kind, x.pIdx, x.swap])).join('\n')}`;
      assertNested(html, all);
      seen[m.suggestions.length > 0 ? 'carded' : 'clean'] += 1;
      const cards = m.suggestions.flatMap((x) => x.swap.card.map(letters));
      const [B, S, O, M, C] = [...[bh, sh, oh, html].map(texts), cards].map(count);
      for (const t of new Set([bh, sh, oh].flatMap(texts))) {
        assert.ok(M(t) >= S(t) - Math.max(0, B(t) - O(t)), `${all}\n the server's "${t}" is not in the page`);
        assert.ok(M(t) + C(t) >= O(t) - Math.max(0, B(t) - S(t)), `${all}\n the device's "${t}" is lost`);
        assert.ok(M(t) <= Math.max(B(t), S(t), O(t), S(t) + O(t) - B(t)), `${all}\n "${t}" is doubled in the page`);
      }
      for (const order of [m.suggestions, m.suggestions.toReversed()]) {
        let now = html;
        for (const x of order) {
          const at = aim(pageLetters(paragraphHtml(now)), x);
          if (now === html) assert.ok(at !== null, `${all}\n a card has no place`);
          if (at?.how !== 'same') { seen.left += 1; continue; }
          const next = swapIn(now, x);
          assert.ok(next !== null, `${all}\n a card is not accepted: ${JSON.stringify(x.swap)}`);
          assertNested(next, `${all}\n==== accepted\n${next}`);
          const [was, is, out, put] = [paragraphHtml(now), paragraphHtml(next), x.swap.page, x.swap.card].map((l) => count(l.map(lettersAndNotes)));
          for (const t of new Set([now, next].flatMap((h) => paragraphHtml(h).map(lettersAndNotes)))) assert.equal(is(t), was(t) - out(t) + put(t), `${all}\n==== accepted\n${next}\n "${t}"`);
          seen[x.swap.page.length === 0 ? 'put' : /^<li/.test(x.swap.page[0]) ? 'items' : 'carded'] += 1;
          now = next;
        }
      }
    }
    if (process.env.MERGE_PAGES) console.log(edits, JSON.stringify(seen));
    assert.ok(seen.clean > NOTES / 5 && seen.carded > NOTES / 20 && seen.items > NOTES / 100 && seen.put > NOTES / 100 && seen.refused < NOTES / 5, JSON.stringify(seen));
  });
}
