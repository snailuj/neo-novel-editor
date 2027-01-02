// Which notes name a page they do not link, and have not been rippled since that page was
// made (ripple/unlinked.ts). The rules, each with its negative twin:
// - a name counts only while neither page links the other, by whichever name;
// - a page made after the note's last ripple is flagged, one the ripple saw is not;
// - a note set aside is never flagged;
// - an everyday word is a name only where the writer chose its capital.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { unlinkedNames, type ScanPage } from '../../src/hoard/ripple/unlinked.ts';

const page = (id: string, words: string | string[], more: Partial<ScanPage> = {}): ScanPage => ({
  id, title: id.split('/').at(-1)!.replace('.html', ''), aliases: [], links: [], born: 100,
  blocks: [words].flat().map((text) => ({ text, heading: false })), ...more,
});
const kraken = page('lore/Kraken.html', 'A sea beast.');
const flags = (pages: ScanPage[], rippled: [string, number][] = [], skipped: string[] = []) =>
  unlinkedNames(pages, { rippled: new Map(rippled), skipped: new Set(skipped) }).map((f) => [f.page, ...f.names]);

test('a note that names a page and links it nowhere is flagged', () => {
  assert.deepEqual(flags([kraken, page('writing/Log.html', 'We saw the kraken.')]), [['writing/Log.html', 'lore/Kraken.html']]);
  assert.deepEqual(flags([kraken, page('writing/Log.html', 'We saw the whale.')]), []);
});

test('a link either way, by title or alias, in any case, settles it', () => {
  const note = (links: string[]) => page('writing/Log.html', 'We saw the kraken.', { links });
  assert.deepEqual(flags([kraken, note(['kraken'])]), []);
  assert.deepEqual(flags([{ ...kraken, aliases: ['Sea Beast'] }, note(['Sea-Beast'])]), [['writing/Log.html', 'lore/Kraken.html']], 'an alias never resolves a link');
  assert.deepEqual(flags([{ ...kraken, links: ['Log'] }, note([])]), []);
  assert.deepEqual(flags([kraken, note(['Whale'])]), [['writing/Log.html', 'lore/Kraken.html']]);
});

test('only a page made since the note was last rippled is flagged', () => {
  const note = page('writing/Log.html', 'We saw the kraken.');
  assert.deepEqual(flags([kraken, note], [['writing/Log.html', 101]]), []);
  assert.deepEqual(flags([kraken, note], [['writing/Log.html', 99]]), [['writing/Log.html', 'lore/Kraken.html']]);
  assert.deepEqual(flags([{ ...kraken, born: null }, note], [['writing/Log.html', 101]]), [['writing/Log.html', 'lore/Kraken.html']], 'a page not yet committed is new');
});

test('a note set aside, an inbox note and a page about things are not scanned', () => {
  const words = 'We saw the kraken.';
  assert.deepEqual(flags([kraken, page('writing/Log.html', words)], [], ['writing/Log.html']), []);
  assert.deepEqual(flags([kraken, page('inbox/Log.html', words), page('lore/Log.html', words), page('projects/Log.html', words)]), []);
  assert.deepEqual(flags([kraken, page('sources/Log.html', words)]), [['sources/Log.html', 'lore/Kraken.html']]);
});

test('an everyday word is a name only where the writer chose its capital', () => {
  const frost = page('lore/Frost.html', 'A power.');
  // three pages that write it small make it an everyday word
  const plain = ['a', 'b', 'c'].map((n) => page(`sources/${n}.html`, 'we woke to frost on the grass'));
  const scan = (text: string, heading = false, common = plain) => flags([frost, ...common, page('writing/Log.html', '', { blocks: [{ text, heading }] })]).filter(([note]) => note === 'writing/Log.html');
  const flagged = [['writing/Log.html', 'lore/Frost.html']];
  assert.deepEqual(scan('She called on Frost again.'), flagged);
  assert.deepEqual(scan('She let it frost again.'), []);
  assert.deepEqual(scan('It ended. Frost was gone.'), [], 'grammar chose that capital');
  assert.deepEqual(scan('Frost was gone, but Frost came back.'), flagged, 'a later mention still counts');
  assert.deepEqual(scan('The Frost Returns', true), [], 'so did the title case of a heading');
  assert.deepEqual(scan('She let it frost again.', false, plain.slice(2)), flagged, 'the note and one other do not make a word everyday');
});
