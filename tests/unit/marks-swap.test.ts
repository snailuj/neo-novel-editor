// Rules for the card that swaps whole paragraphs, checked on the page's letters and on the
// bytes of its file:
// - Only-The-Exact: the paragraphs it would replace are found only when they read as the
//   card shows them, letter for letter, and in a row;
// - The-Right-One: a short line that reads the same elsewhere is not taken for its own;
// - Notes-Count: a footnote is part of the paragraph, though its number is all that shows;
// - Nothing-Else-Moves: swapIn changes those paragraphs and no other byte.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paragraphHtml } from '../../src/hoard/html.ts';
import { anchorAt, anchorPoint } from '../../src/hoard/marks/anchor.ts';
import { aim as aimAt, hasSwap, pageLetters, swapIn, type SwapMark } from '../../src/hoard/marks/swap.ts';

const PAGE = ['"Did you see them go?" she asked.', 'Yes.', 'He wrote it down in the long book.', '"And was it you who told them?"', 'Yes.', 'Nobody spoke after that.'];
const p = (text: string) => `<p>${text}</p>`;
const card = (pIdx: number, count: number, put: string[], page = PAGE): SwapMark => ({
  anchor: count === 0 ? anchorPoint(page, { pIdx, off: page[pIdx].length }) : anchorAt(page, { pIdx, off: 0, len: 0 }),
  swap: { page: page.slice(pIdx, pIdx + count).map(p), card: put.map(p), ...(count === 0 ? { after: p(page[pIdx]) } : {}) },
});
const aim = (page: readonly string[], mark: SwapMark) => aimAt(pageLetters(page), mark);
const without = (...gone: number[]) => PAGE.filter((_, i) => !gone.includes(i));
const without_ = (list: readonly string[], i: number) => list.filter((_, k) => k !== i);
const change = (i: number, text: string) => PAGE.map((t, k) => (k === i ? text : t));

test('Only-The-Exact: every run of paragraphs is found where it stands, and not once a letter of it changed or a paragraph came between', () => {
  for (let at = 0; at < PAGE.length; at += 1) {
    for (let count = 1; at + count <= PAGE.length; count += 1) {
      const mark = card(at, count, ['Other words.']);
      assert.deepEqual(aim(PAGE, mark), { how: 'same', at, count });
      for (let i = at; i < at + count; i += 1) {
        assert.equal(aim(change(i, `${PAGE[i]}!`), mark), null, `${at}+${count}, ${i} written on`);
        assert.equal(aim(without(i), mark), null, `${at}+${count}, ${i} gone`);
        if (i > at) assert.equal(aim([...PAGE.slice(0, i), 'New.', ...PAGE.slice(i)], mark), null, 'one put in between');
      }
      const done = [...PAGE.slice(0, at), 'Other words.', ...PAGE.slice(at + count)];
      assert.deepEqual(aim(done, mark), { how: 'done', at, count: 1 });
    }
  }
});

test('The-Right-One: a short line is its own by a neighbour still as it was, wherever it has moved to', () => {
  const first = card(1, 1, ['Yes, both.']);
  assert.equal(aim(without(1), first), null, 'only the other Yes. is left');
  assert.equal(aim(['Yes.'], first), null, 'alone on another page');
  assert.deepEqual(aim(['A new start.', 'And more.', ...PAGE], first), { how: 'same', at: 3, count: 1 });
  assert.deepEqual(aim(change(0, 'She asked him.'), first), { how: 'same', at: 1, count: 1 });
  assert.deepEqual(aim(change(2, 'He wrote.'), first), { how: 'same', at: 1, count: 1 });
  const long = card(0, 1, ['Hm.'], ['The tide came in at dusk, and Mara counted the boats.', 'Yes.']);
  assert.deepEqual(aim(['One.', 'The tide came in at dusk, and Mara counted the boats.', 'Two.'], long), { how: 'same', at: 1, count: 1 }, 'a long one that stands once is that one');
});

test('The-Right-One: a twin is not taken for it because a few letters beside it are alike', () => {
  const page = ['He saw it and said nothing.', 'Yes.', 'Rain.', 'She felt it and said nothing.', 'Yes.', 'Wind.'];
  const first = card(1, 1, ['No.'], page);
  assert.equal(aim(page.toSpliced(1, 2, 'Never.', 'Hail.'), first), null, 'the other one follows another paragraph, which only ends alike');
  assert.deepEqual(aim(page.toSpliced(2, 1, 'Hail.'), first), { how: 'same', at: 1, count: 1 });
  // a neighbour of a few letters says little, so the one beyond it must be as it was too
  const short = ['A long way from here.', 'So.', 'Yes.', 'So he went.', 'B long way from there!', 'So.', 'Yes.', 'So she came.'];
  assert.equal(aim(without_(short, 2), card(2, 1, ['No.'], short)), null);
});

test('between blank lines a short paragraph is found', () => {
  const html = ['One.', '<br>', 'Yes.', '<br>', 'Two.'];
  const texts = ['One.', '', 'Yes.', '', 'Two.'];
  const mark: SwapMark = { anchor: anchorAt(texts, { pIdx: 2, off: 0, len: 0 }), swap: { page: [p('Yes.')], card: [p('No.')] } };
  assert.deepEqual(aim(html, mark), { how: 'same', at: 2, count: 1 });
});

test('Notes-Count: a paragraph whose footnote came, went or changed is not the one shown', () => {
  const fn = (note: string) => `He wrote it down.<span class="fn" data-note="${note}" contenteditable="false"></span>`;
  const page = (inner: string) => [PAGE[0], inner, PAGE[3]];
  const texts = page('He wrote it down.');
  for (const [shown, others] of [[fn('Or &quot;so&quot; <i> &amp; on'), [fn('Or so'), 'He wrote it down.']], ['He wrote it down.', [fn('New')]]] as const) {
    const mark: SwapMark = { anchor: anchorAt(texts, { pIdx: 1, off: 0, len: 0 }), swap: { page: [p(shown)], card: [p('x')] } };
    assert.equal(aim(page(shown), mark)?.how, 'same');
    for (const other of others) assert.equal(aim(page(other), mark), null, `${other} for ${shown}`);
  }
});

test('a card that puts paragraphs in goes after the one it was made after, and nowhere when that has changed', () => {
  const mark = card(2, 0, ['She waited.', 'He did not look up.']);
  assert.deepEqual(aim(PAGE, mark), { how: 'same', at: 3, count: 0 });
  assert.deepEqual(aim([...PAGE.slice(0, 3), 'She waited.', 'He did not look up.', ...PAGE.slice(3)], mark)?.how, 'done');
  assert.equal(aim(change(2, 'He wrote it down.'), mark), null);
  const start: SwapMark = { anchor: { ...anchorPoint(PAGE, { pIdx: 0, off: 0 }) }, swap: { page: [], card: [p('First.')], after: null } };
  assert.deepEqual(aim(PAGE, start), { how: 'same', at: 0, count: 0 });
});

test('Nothing-Else-Moves: the file has the card\'s paragraphs in their place, and every other byte as it was', () => {
  for (const gap of ['', '\n', '\n\n']) {
    const files = ['<!-- top -->\n<h1>Title</h1>', ''].map((head) => `${head}${PAGE.map((t, i) => `<p data-block="b${i}">${t}</p>`).join(gap)}\n<hr>`);
    for (const html of files) {
      for (let at = 0; at < PAGE.length; at += 1) {
        for (const [count, put] of [[1, ['<b>New</b>']], [2, ['A', 'B', 'C']], [1, []], [2, []], [0, ['A', 'B']]] as [number, string[]][]) {
          if (at + count > PAGE.length) continue;
          const after = swapIn(html, card(at, count, put));
          assert.ok(after !== null);
          if (put.length > 0) {
            assert.ok(hasSwap(after, card(at, count, put) as never), 'the page has the change');
            assert.equal(swapIn(after, card(at, count, put)), null, 'and it is not made twice');
          }
          assert.ok(!hasSwap(html, card(at, count, put) as never));
          const from = count === 0 ? at + 1 : at;
          assert.deepEqual(paragraphHtml(after), [...PAGE.slice(0, from), ...put, ...PAGE.slice(from + count)]);
          const all = [...html.matchAll(/<p .*?<\/p>/g)].map((m) => [m.index, m.index + m[0].length]);
          const [head, tail] = [html.slice(0, count === 0 ? all[at][1] : all[at][0]), html.slice(all[count === 0 ? at : at + count - 1][1])];
          assert.ok(after.startsWith(head), after);
          assert.ok(after.slice(head.length).endsWith(put.length > 0 ? tail : tail.trimStart()), after);
        }
      }
      assert.equal(swapIn(html.replace('He wrote it', 'He put it'), card(2, 1, ['x'])), null);
      assert.deepEqual(paragraphHtml(swapIn(html, card(2, 1, ['x']), true)!), [...PAGE, 'x']);
    }
  }
  const split = `${PAGE.slice(0, 2).map(p).join('')}<h2>Later</h2>${PAGE.slice(2).map(p).join('')}`;
  assert.equal(swapIn(split, card(1, 2, ['x'])), null, 'a heading between them is not taken out');
});

test('One-Id-One-Paragraph: a card brings no block id that the rest of the page has', () => {
  const html = '<p data-block="b">One of them.</p><p data-block="c" data-alias="d e">Two of them.</p>';
  const mark: SwapMark = {
    anchor: { ...anchorAt(['One of them.', 'Two of them.'], { pIdx: 0, off: 0, len: 12 }) },
    swap: { page: ['<p data-block="b">One of them.</p>'], card: ['<p data-block="b" data-alias="e f">1.</p>', '<p class="poetry" data-block="d">2.</p>', '<p data-block="b">3.</p>'] },
  };
  assert.equal(swapIn(html, mark), '<p data-block="b" data-alias="f">1.</p><p class="poetry">2.</p><p>3.</p><p data-block="c" data-alias="d e">Two of them.</p>');
  assert.equal(swapIn(html, mark, true), `${html}<p data-alias="f">1.</p><p class="poetry">2.</p><p>3.</p>`);
});

test('in an ordinary note an item or a heading is swapped with its own tags, nothing goes where its kind may not stand, and what is added goes in as paragraphs at the end', () => {
  const note = '<!doctype html>\n<title>Tide</title>\n<body>\n<h1>Tide</h1>\n\n<ul>\n<li>Rope</li>\n<li class="x">Lamp</li>\n<li>Net\n<ul>\n<li>Cork</li>\n</ul></li>\n</ul>\n\n<table>\n<tr><td>Six</td></tr>\n</table>\n<p>Low <br>water.</p>\n</body>\n';
  const texts = paragraphHtml(note).map((x) => x.replace('<br>', ''));
  assert.deepEqual(texts, ['Tide', 'Rope', 'Lamp', 'Net', 'Cork', 'Six', 'Low water.']);
  const mark = (pIdx: number, was: string[], put: string[], after?: string): SwapMark => ({
    anchor: was.length === 0 ? anchorPoint(texts, { pIdx, off: texts[pIdx].length }) : anchorAt(texts, { pIdx, off: 0, len: 0 }),
    swap: { page: was, card: put, ...(after === undefined ? {} : { after }) },
  });
  const good: [SwapMark, string, string][] = [
    [mark(0, ['<h1>Tide</h1>'], ['<h1>Ebb</h1>']), '<h1>Tide</h1>', '<h1>Ebb</h1>'],
    [mark(1, ['<li>Rope</li>', '<li class="x">Lamp</li>'], ['<li>Oil</li>']), '<li>Rope</li>\n<li class="x">Lamp</li>', '<li>Oil</li>'],
    [mark(4, ['<li>Cork</li>'], ['<li>Float</li>', '<li>Lead</li>']), '<li>Cork</li>', '<li>Float</li>\n<li>Lead</li>'],
    [mark(2, ['<li class="x">Lamp</li>'], []), '<li class="x">Lamp</li>\n', ''],
    [mark(6, ['<p>Low <br>water.</p>'], ['<p>High.</p>']), '<p>Low <br>water.</p>', '<p>High.</p>'],
    [mark(1, [], ['<li>Oil</li>'], '<li>Rope</li>'), '<li>Rope</li>', '<li>Rope</li>\n<li>Oil</li>'],
    [mark(0, [], ['<p>Oil</p>', '<p>Tar</p>'], '<h1>Tide</h1>'), '<h1>Tide</h1>', '<h1>Tide</h1>\n<p>Oil</p>\n<p>Tar</p>'],
  ];
  for (const [m, from, to] of good) {
    assert.equal(swapIn(note, m), note.replace(from, to));
    if (m.swap.card.length > 0) assert.ok(hasSwap(note.replace(from, to), m as never), to);
  }
  for (const m of [
    mark(1, ['<li>Rope</li>'], ['<p>Oil</p>']), mark(6, ['<p>Low <br>water.</p>'], ['<li>Oil</li>']), // an item and a paragraph
    mark(3, ['<li>Net</li>'], ['<li>Oil</li>']), mark(5, ['<p>Six</p>'], ['<p>Ten</p>']), // the item has a list in it, and the cell a row round it
    mark(4, [], ['<p>Oil</p>'], '<li>Cork</li>'), mark(5, [], ['<p>Oil</p>'], '<p>Six</p>'),
  ]) {
    assert.equal(aimAt(pageLetters(paragraphHtml(note)), m)?.how, 'same');
    assert.equal(swapIn(note, m), null, JSON.stringify(m.swap));
  }
  assert.equal(swapIn(note, mark(1, ['<li>Gone</li>'], ['<li>Oil</li>', '<p>Tar</p>']), true), note.replace('</body>', '<p>Oil</p>\n<p>Tar</p>\n</body>'));
});
