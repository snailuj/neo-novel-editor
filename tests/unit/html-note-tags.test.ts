// Rule: the tags of a note are read as one pattern says, whatever the note holds, and in a
// time that grows with its length and no faster. A `<` whose tag never ends is where reading
// by the pattern alone goes on to the end of the file, once for each.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { markup, noteProperties } from '../../src/librarian/html-note.ts';

const PATTERN = /<!--[\s\S]*?(?:-->|$)|<[!?][^>]*(?:>|$)|<(\/?)([a-z][a-z0-9-]*)((?:[^>"'=]|"[^"]*"|'[^']*'|=(?=(?<bare>\s*[^\s"'>][^\s>]*)?)\k<bare>)*)>/gi;
const SILENT = new Set(['script', 'style', 'template', 'title', 'noscript']);

type Read = [at: number, end: number, tag: string, closes: boolean, attrs: string];

function byPattern(html: string): Read[] {
  const out: Read[] = [];
  const tags = new RegExp(PATTERN.source, PATTERN.flags);
  for (let m = tags.exec(html); m; m = tags.exec(html)) {
    const tag = m[2]?.toLowerCase() ?? '';
    if (!m[1] && SILENT.has(tag)) {
      const close = new RegExp(`</${tag}\\s*>`, 'gi');
      close.lastIndex = tags.lastIndex;
      tags.lastIndex = close.exec(html) ? close.lastIndex : html.length;
    }
    out.push([m.index, tags.lastIndex, tag, !!m[1], m[3] ?? '']);
  }
  return out;
}

const asRead = (html: string): Read[] => [...markup(html)].map((m) => [m.at, m.end, m.tag, m.closes, m.attrs]);

const PARTS = ['<', '>', '"', "'", '=', ' ', 'a', '<a', '<p ', '</p>', '<!--', '-->', '<!', '<?', '<title>', '</title>', '\n', 'b=', "it's",
  'href="x"', '-', '/', '<script', '</script >', '\u00e9', '\u00a0'];

test('tags are read as the pattern reads them, in random broken notes', () => {
  let state = 20261225;
  const below = (n: number) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor((state / 2 ** 32) * n); };
  let [found, broken] = [0, 0];
  for (let run = 0; run < 40_000; run++) {
    const html = Array.from({ length: 1 + below(24) }, () => PARTS[below(PARTS.length)]).join('');
    const expected = byPattern(html);
    assert.deepEqual(asRead(html), expected, JSON.stringify(html));
    found += expected.length;
    if (/<[a-z][^>]*$/i.test(html)) broken++;
  }
  assert.ok(found > 40_000 && broken > 4000, `${found} tags, ${broken} notes with one that never ends`);
});

test('a note of tags that never end is read about as fast as any other', () => {
  for (const part of ['<a ', '<a href="x ', '<a b="', '<a b=\'"', '<a = ', '<a b=x', '<a "b" ', '<abc', '<meta name="a" ']) {
    const html = `<!doctype html>\n<body>\n${part.repeat(Math.ceil(400_000 / part.length))}`;
    const start = performance.now();
    asRead(html);
    noteProperties(html.replace('<body>', ''));
    const ms = performance.now() - start;
    // far under a second here; by the pattern it is over half a minute
    assert.ok(ms < 5000, `${JSON.stringify(part)} took ${Math.round(ms)} ms`);
  }
});
