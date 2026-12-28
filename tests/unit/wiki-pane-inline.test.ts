// Rule: a paragraph the Wiki pane draws is written back as the bytes it was drawn from, and
// words typed into it anywhere the pane takes them change those words and nothing else.
// Checked on made-up paragraphs with random nesting of inline tags, drawn by the pane
// itself and written by the writer its saves use. Expected bytes are the generator's own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><body></body>');
const { window } = dom;
Object.assign(globalThis, {
  DOMParser: window.DOMParser, window, document: window.document, Node: window.Node, Element: window.Element,
  HTMLElement: window.HTMLElement, NodeFilter: window.NodeFilter, MutationObserver: window.MutationObserver, CSS: { escape: String },
});
// jsdom lays nothing out, so nothing is in sight
window.Element.prototype.checkVisibility = () => false;
const { startWikiPane } = await import('../../src/hoard/wiki/pane.ts');
const { written } = await import('../../src/hoard/wiki/pane-edit.ts');
const { editPage } = await import('../../src/hoard/wiki/edit.ts');

const LIBRARY = [{ id: 'wiki/Harbour.html', tree: 'wiki', path: 'Harbour.html', title: 'Harbour' }];

/** The paragraphs of a page as the pane draws them. */
async function drawn(html: string): Promise<HTMLElement[]> {
  const element = window.document.body.appendChild(window.document.createElement('div'));
  // the pane's surface in this host API, and the column and notes screen of the next
  const surface = { element, show() {}, wide() {}, open() {}, close() {}, isOpen: () => true };
  const neo = {
    addPane: () => surface,
    column: () => surface,
    notes: () => ({ page: element, list: element.appendChild(window.document.createElement('div')), isOpen: () => false }),
    on() {},
    invoke: async (name: string) => (name === 'pages.list' ? LIBRARY : { id: 'wiki/Vell.html', title: 'Vell', html }),
  };
  const pane = startWikiPane(neo as never, { changed() {} });
  await pane.open('wiki/Vell.html');
  const lines = [...pane.body.querySelectorAll<HTMLElement>(':scope > p')];
  element.remove();
  return lines;
}

/** mulberry32: the same paragraphs on every run. */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// opening and closing tags of elements whose words are typed in the pane
const WRAPS: readonly (readonly [string, string])[] = [
  ['<span class="place">', '</span>'], ["<span class='odd' data-x=1>", '</span>'], ['<SPAN  id="up">', '</SPAN>'],
  ['<sub>', '</sub>'], ['<sup class="n">', '</sup>'], ['<mark>', '</mark>'], ['<small title="a &quot;b&quot; &mdash; c">', '</small>'],
  ['<b>', '</b>'], ['<B>', '</B>'], ['<b class="k">', '</b>'], ['<i lang="fr">', '</i>'], ['<em>', '</em>'], ['<strong data-n="2">', '</strong>'],
  ['<u>', '</u>'], ['<s>', '</s>'], ['<code class="sh">', '</code>'], ['<abbr title="et cetera">', '</abbr>'],
  ['<span style="color: red" onclick="go()">', '</span>'], ['<font color="red">', '</font>'],
];
// pieces the pane holds whole
const PIECES: readonly string[] = [
  '<br>', '<br/>', '<BR />', '<br class="x">', '<!-- aside -->', '<span id="anchor"></span>', '<b></b>', '<wbr>',
  '<img src="maps/vell.png" alt="Map">', "<img src='x.png' onerror='go()'>",
  '<script>if (a < b && c) go()</script>', '<style>p > b { color: red }</style>', '<svg viewBox="0 0 2 2"><circle r="1"/></svg>',
  '<iframe src="javascript:go()"></iframe>', '[[Harbour]]', '[[Nowhere|the far shore]]', '&amp;', '&lt;', '&nbsp;',
];
// links, whose words are one piece
const LINKS: readonly string[] = [
  '<a href="Harbour.html">', "<a  href='Harbour.html' class=\"k\">", '<a href="Gone.html">', '<a href="https://example.com/vell" title="Vell">',
  '<a href="javascript:go()">', '<a name="here">',
];

interface Made { html: string; typeable: string[]; used: Set<string> }

function paragraph(rand: () => number): Made {
  const made: Made = { html: '', typeable: [], used: new Set() };
  let n = 0;
  const pick = <T>(list: readonly T[]) => list[Math.floor(rand() * list.length)]!;
  const word = () => `w${n++}q`;
  const plain = () => { const w = word(); made.typeable.push(w); return `${w} `; };
  const run = (depth: number): string => {
    let out = plain();
    for (let i = 1 + Math.floor(rand() * 3); i > 0; i--) {
      const r = rand();
      if (r < 0.4 && depth < 3) {
        const [open, close] = pick(WRAPS);
        made.used.add(open);
        out += `${open}${run(depth + 1)}${close}`;
      } else if (r < 0.55) {
        const open = pick(LINKS);
        made.used.add(open);
        out += `${open}${word()} <i>${word()}</i></a>`;
      } else {
        const piece = pick(PIECES);
        made.used.add(piece);
        out += piece;
      }
      out += plain();
    }
    return out;
  };
  made.html = run(0);
  return made;
}

/** The text node holding word, which the writer could type in. */
function holding(line: Element, word: string): Text {
  const walk = window.document.createTreeWalker(line, window.NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) if (node.textContent!.includes(word)) return node as Text;
  throw new Error(`no words ${word} drawn`);
}

test('400 made-up paragraphs are written back byte for byte, before and after words typed in them', async () => {
  const rand = seeded(20261226);
  const made = Array.from({ length: 400 }, () => paragraph(rand));
  const seen = new Set(made.flatMap((m) => [...m.used]));
  assert.equal(seen.size, WRAPS.length + PIECES.length + LINKS.length, 'every tag and piece was drawn at least once');
  const lines = await drawn(made.map((m, i) => `<p data-block="p${i}">${m.html}</p>`).join(''));
  assert.equal(lines.length, made.length);
  made.forEach((m, i) => assert.equal(written(lines[i]!), m.html, `paragraph ${i} as drawn`));
  made.forEach((m, i) => {
    const word = m.typeable[Math.floor(rand() * m.typeable.length)]!;
    const node = holding(lines[i]!, word);
    node.insertData(node.data.indexOf(word) + word.length, 'Z');
    assert.equal(written(lines[i]!), m.html.replace(word, `${word}Z`), `paragraph ${i} with Z typed after ${word}`);
  });
});

test('a suggestion applied to any of those paragraphs changes its words and no other node', () => {
  const asRead = (html: string) => new window.DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  const rand = seeded(20261226);
  for (let i = 0; i < 400; i++) {
    const m = paragraph(rand);
    const inert = window.document.createElement('template');
    inert.innerHTML = m.html;
    const words = inert.content.textContent!;
    const word = m.typeable[Math.floor(rand() * m.typeable.length)]!;
    const page = `<p class='x' data-block="p1">${m.html}</p>`;
    const changed = editPage(page, { pIdx: 0, off: words.indexOf(word), len: word.length }, word, `${word}Z`);
    assert.equal(changed, asRead(page.replace(word, `${word}Z`)), `paragraph ${i} with ${word} replaced`);
  }
});

test('nothing drawn carries an attribute or an element that could run or load', async () => {
  const rand = seeded(7);
  const lines = await drawn(Array.from({ length: 100 }, () => `<p>${paragraph(rand).html}</p>`).join(''));
  const live = lines.flatMap((line) => [...line.querySelectorAll('*')])
    .filter((e) => ['a', 'img', 'script', 'style', 'iframe', 'svg', 'circle'].includes(e.localName)
      || [...e.attributes].some((a) => a.name.startsWith('on') || ['style', 'href', 'src'].includes(a.name)));
  assert.deepEqual(live.map((e) => e.outerHTML), []);
  assert.ok(lines.some((line) => line.querySelector('br')), 'line breaks are drawn');
});

test('an element whose words are all deleted goes, and one empty as written stays', async () => {
  const [line] = await drawn('<p>a <sup class="n">two</sup> b <span id="anchor"></span> c <b>d</b></p>');
  holding(line!, 'two').deleteData(0, 3);
  holding(line!, 'd').data = '';
  assert.equal(written(line!), 'a  b <span id="anchor"></span> c ');
});

test('a break of the engine\'s own is left out wherever it is, a written one kept', async () => {
  const [kept, bare, alone] = await drawn('<p>one<br></p><p>two</p><p><br></p>');
  assert.equal(written(kept!), 'one<br>');
  bare!.append(window.document.createElement('br'));
  assert.equal(written(bare!), 'two');
  holding(kept!, 'one').insertData(3, '!');
  kept!.append(window.document.createElement('br'));
  kept!.prepend(window.document.createElement('br'));
  assert.equal(written(kept!), 'one!<br>');
  // an empty paragraph's break is the engine's, so words typed into it have none behind them
  alone!.prepend(window.document.createTextNode('new'));
  assert.equal(written(alone!), 'new');
});

// Rule: a paragraph whose tags the browser reads otherwise than they stand in the file is
// drawn and written by its words, NEO's formatting and its links alone, each word once.
test('misnested, unclosed and stray tags are written as the browser read them, no word twice and none lost', async () => {
  for (const [inner, want] of [
    ['<a href="1.html">foo<a href="2.html">bar</a> baz</a> <sup>end</sup>', 'foobar baz end'],
    ['x <svg><b>word</b></svg> <sup>end</sup>', 'x <b>word</b> end'],
    ['x <b class="k">one <i>two</b> three</i> end', 'x <b>one <i>two</i></b><i> three</i> end'],
    ['x <span class="q">one end', 'x one end'],
    ['x <b class="k"><a href="u">one</b></a> end', 'x <b><a href="u">one</a></b> end'],
    ['x </b></span> <sup>end</sup>', 'x  end'],
    ['x <span class="q"/>one end', 'x one end'],
    // a table ends the paragraph
    ['x <table>foo</table> <sup>end</sup>', 'x '],
    ['x <b "a="0">one</b> "q>two</b> end', 'x <b>one</b> "q&gt;two end'],
    ['x <span data-hoard-at="0">one</span> <span "y data-hoard-at="0">two</span> end', 'x one two end'],
    ['x <!-- a --!> b <sup>end</sup>', 'x  b end'],
    ['x <?php a ?> <sup>end</sup>', 'x  end'],
    ['x <iframe><b>in</b></iframe> <sup>end</sup>', 'x &lt;b&gt;in&lt;/b&gt; end'],
  ] as const) {
    const [line] = await drawn(`<p>${inner}</p>`);
    assert.equal(written(line!), want, inner);
  }
  // and the paragraph beside one keeps its own
  const [, beside] = await drawn('<p>x <span>one</p><p>two <sup class="n">1</sup><br/>three</p>');
  assert.equal(written(beside!), 'two <sup class="n">1</sup><br/>three');
});
