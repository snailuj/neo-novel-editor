// The outline of a note (src/hoard/wiki/outline.ts). Rules:
// - it lists each heading the reader sees on the page, by the words shown there, and nothing
//   else; and it is the same in the raw HTML as on the page;
// - after any edit it is what it would be had the note been opened so;
// - the heading being read is the last one at or above the top of the reading area.
import { afterEach, describe, expect, it } from './note-editor/kit.ts';
import { mount, select, type } from './note-editor/mount.ts';
import { bigNote } from './note-editor/notes.ts';
import { noteSigns } from '../../src/hoard/marks/note-signs.ts';
import { headingAt, headingsIn, outlineOf, type Heading } from '../../src/hoard/wiki/outline.ts';

afterEach(() => { document.body.textContent = ''; });

const BY = 'author="Quill" ripple="rp_1"';
const note = (body: string, title = 'Harbour') => `<!doctype html>\n<title>${title}</title>\n<body>\n${body}\n</body>\n`;
const open = (doc: string, title = 'Harbour') => mount(doc, { extensions: [noteSigns(title, () => {})] });
type Opened = ReturnType<typeof open>;

/** The outline as lines of text, each heading's depth as its number of dots. */
const lines = (headings: readonly Heading[]) => headings.map(({ depth, words }) => '.'.repeat(depth) + words);

const shown = (editor: Opened) => lines(outlineOf(editor.view.state));

/** On the page, and then in the raw HTML. */
function bothWays(doc: string): string[][] {
  const editor = open(doc);
  const live = shown(editor);
  editor.setMode('source');
  expect(editor.getMode()).toBe('source');
  return [live, shown(editor)];
}

const CASES: readonly (readonly [name: string, body: string, ...expected: string[]])[] = [
  ['headings by level, from the shallowest there is', '<h3>Tides</h3>\n<p>a</p>\n<h2>Bells</h2>\n<h5>Rope</h5>', '.Tides', 'Bells', '...Rope'],
  ['words without tags, with entities read and space as it is drawn', '<h2 id="a">Salt &amp; <em>old\n   rope</em><br>&#8212; &eacute;tude</h2>', 'Salt & old rope \u2014 \u00e9tude'],
  ['a typed link by its words', '<h2>To [[Keeper]] and [[Nobody|the old man]]</h2>', 'To Keeper and the old man'],
  ['the words a suggestion leaves standing until it is settled',
    `<h2>The {${BY}~~timber~&gt;stone~~} wall{${BY}++ again++}{${BY}&gt;&gt;Why?&lt;&lt;}</h2>`, 'The timber wall again'],
  ['a heading in a block that is drawn whole', '<h2>One</h2>\n<div class="c"><h3>Two</h3><p>a</p></div>\n<section><h2>Three</h2></section>', 'One', '.Two', 'Three'],
  ['no heading of a table, in a block or not', '<table>\n<tr><td><h2>Cell</h2></td></tr>\n</table>\n<div><table><tr><th><h3>Cell</h3></th></tr></table></div>\n<h2>One</h2>', 'One'],
  ['no empty heading', `<h2></h2>\n<h2> &nbsp; <br></h2>\n<h2>{${BY}&gt;&gt;Why?&lt;&lt;}</h2>\n<h4>One</h4>`, 'One'],
  ['nothing in a comment', '<!-- <h2>Hidden</h2> -->\n<p>a</p>'],
  ['no heading that says the title again', '<h1>Harbour</h1>\n<p>a</p>\n<h2>One</h2>\n<h2>Harbour</h2>', 'One', 'Harbour'],
  ['a first heading that says more than the title', '<h1>Harbour wall</h1>\n<h2>One</h2>', 'Harbour wall', '.One'],
];

describe('the outline of a note', () => {
  for (const [name, body, ...expected] of CASES) {
    it(`lists ${name}`, () => {
      expect(bothWays(note(body))).toEqual([expected, expected]);
    });
  }

  it('says where the words of each heading are', () => {
    const doc = note('<h2 class="x">One</h2>\n<div><p>a</p><h3>Two</h3></div>');
    for (const { words, at } of outlineOf(open(doc).view.state)) expect(doc.slice(at, at + words.length)).toBe(words);
  });

  it('is after each letter what it would be had the note been opened so', () => {
    const editor = open(note('<h2>One</h2>\n<p>a</p>\n<div><h3>Two</h3></div>\n<h2>Three</h2>'));
    const seen = new Set<string>();
    const follows = () => {
      const now = editor.getDoc();
      expect(outlineOf(editor.view.state)).toEqual(outlineOf(open(now).view.state));
      seen.add(shown(editor).join('|'));
    };
    for (const [before, text] of [['One', 'No. '], ['a</p>', 'long '], ['Three', '& ']] as const) {
      select(editor, editor.getDoc().indexOf(before));
      for (const letter of text) { type(editor, letter); follows(); }
    }
    expect([...seen].at(-1)).toBe('No. One|.Two|& Three');
    expect(seen.size).toBe(6);
  });

  it('takes well under a frame to read from a note of a megabyte', () => {
    const editor = open(bigNote(1024));
    outlineOf(editor.view.state);
    const times = Array.from({ length: 20 }, () => { const start = performance.now(); outlineOf(editor.view.state); return performance.now() - start; }).sort((a, b) => a - b);
    console.log(`1 MB outline: median ${times[10]!.toFixed(1)} ms of ${outlineOf(editor.view.state).length} headings`);
    expect(outlineOf(editor.view.state).length).toBeGreaterThan(100);
    expect(times[10]).toBeLessThan(16);
  });
});

describe("the outline of one of NEO's own pages", () => {
  it('lists its heading lines, but not an empty one', () => {
    const body = document.createElement('div');
    body.innerHTML = '<p class="wiki-h2">One <em>and</em></p><p>a</p><p class="wiki-h4">Two</p><p class="wiki-h2"><br></p><p class="wiki-li">b</p>';
    const headings = headingsIn(body);
    expect(lines(headings)).toEqual(['One and', '..Two']);
    expect(headings.map(({ line }) => line)).toEqual([body.children[0], body.children[2]]);
  });
});

describe('the heading being read', () => {
  const at = (tops: readonly number[], line: number) => headingAt(tops.length, (i) => tops[i]!, line);

  it('is the last one at or above the line', () => {
    const tops = [40, 90, 90, 300, 520];
    for (let line = 0; line < 600; line += 10) expect(at(tops, line)).toBe(tops.findLastIndex((top) => top <= line));
  });

  it('is none above the first, or in a note without any', () => {
    expect(at([40], 39)).toBe(-1);
    expect(at([], 1000)).toBe(-1);
  });

  it('is found without asking where most of the headings are', () => {
    let asked = 0;
    expect(headingAt(1000, (i) => { asked++; return i * 10; }, 7005)).toBe(700);
    expect(asked).toBeLessThan(12);
  });
});
