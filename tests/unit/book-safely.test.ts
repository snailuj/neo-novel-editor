// Rule: a book is saved only when every word picked is in it and the page is still the one it was
// picked from, and a page is offered only when a browser reads it as we do. Every page is made up.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftBook } from '../../src/hoard/book/draft.ts';
import { readPage, rowsAt } from '../../src/hoard/book/page.ts';
import type { BrowserNode } from '../../src/hoard/book/reference.ts';
import { readSafely, saveSafely } from '../../src/hoard/book/safely.ts';
import type { BookDraft } from '../../src/store/types.ts';

const HTML = '<!doctype html>\n<title>Tin Harbour</title>\n<body>\n<h2>Low water</h2>\n<p>The tide turned<sup><a href="#n1">1</a></sup> late.</p>\n<h3>the loft</h3>\n<h2>High water</h2>\n<p>It rose.</p>\n<p id="n1">1. Twice a day.</p>\n</body>\n';
const page = readPage(HTML, 'Tin Harbour');
const chosen = { page, level: 2, picked: rowsAt(page, 2).map((row) => row.id) };
const whole = draftBook(page, 2, chosen.picked, { madeFrom: 'writing/tin.html' });

/** What came of a save, and every draft that reached it. */
async function saving(draft: BookDraft, now = HTML) {
  const saved: BookDraft[] = [];
  const result = await saveSafely(chosen, draft, now, async (given) => saved.push(given));
  return { result, saved };
}

test('a draft with every word is saved once, as it is', async () => {
  const { result, saved } = await saving(whole);
  assert.deepEqual(result, { made: 1 });
  assert.equal(saved.length, 1);
  assert.equal(saved[0], whole);
});

test('a draft with a word missing anywhere is not saved, and the answer says where', async () => {
  const [low, high] = whole.meta.chapterOrder as [string, string];
  const cut: [string, (draft: BookDraft) => void][] = [
    ['a paragraph', (d) => { d.chapters[high] = d.chapters[high]!.replace('rose', ''); }],
    ['a footnote', (d) => { d.chapters[low] = d.chapters[low]!.replace('Twice ', ''); }],
    ['a flag', (d) => { d.stickies[0]!.text = 'the'; }],
    ['a title', (d) => { d.meta.chapterTitles[low] = 'Low'; }],
    ['a whole chapter', (d) => { d.meta.chapterOrder.pop(); }],
  ];
  for (const [name, spoil] of cut) {
    const draft = structuredClone(whole);
    spoil(draft);
    assert.notDeepEqual(draft, whole, `${name}: nothing was cut`);
    const { result, saved } = await saving(draft);
    assert.ok('lost' in result && result.lost.expected !== result.lost.got, name);
    assert.deepEqual(saved, [], name);
  }
});

test('a page changed since it was chosen from is not saved, by however little', async () => {
  const { result, saved } = await saving(whole, `${HTML}\n`);
  assert.deepEqual(result, { changed: true });
  assert.deepEqual(saved, []);
});

test('a save that fails is the caller\'s to hear of', async () => {
  await assert.rejects(saveSafely(chosen, whole, HTML, () => Promise.reject(new Error('no room'))), /no room/);
});

test("a page is offered with the browser's title, its file's name where that is empty, and only when the browser shows the same words", () => {
  const text = (nodeValue: string): BrowserNode => ({ nodeType: 3, nodeName: '#text', nodeValue, childNodes: [] });
  const shows = (words: string, title = 'Caf\u00e9') => () => ({ title, body: { nodeType: 1, nodeName: 'BODY', nodeValue: null, childNodes: [text(words)] } });
  const file = { title: 'tin', html: '<!doctype html>\n<title>Caf&eacute;</title>\n<body><p>The tide</p></body>' };
  const read = readSafely(file, shows('The tide'));
  assert.equal('page' in read && read.page.title, 'Caf\u00e9');
  const untitled = readSafely(file, shows('The tide', ''));
  assert.equal('page' in untitled && untitled.page.title, 'tin');
  assert.deepEqual(readSafely(file, shows('The high tide')), { misread: { at: 1, shown: 'high tide', read: 'tide' } });
});
