// No-Words-Lost (src/web/kept-here.ts): words this browser keeps that the library may not have are found whichever page
// keeps them, and taking out what Neohoard keeps here never takes those.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createDrafts } from '../../../src/web/capture-drafts.ts';
import { createStore } from '../../../src/web/capture-store.ts';
import { clearKept, untilSent, whatWaits, NOTE_STORES, type Where } from '../../../src/web/kept-here.ts';
import { createUnsent } from '../../../src/web/unsent.ts';

/** As a browser's: what is set is listed in the order it came. */
function storageOf(held: Record<string, string> = {}) {
  const map = new Map(Object.entries(held));
  return {
    get length() { return map.size; },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    clear: () => { map.clear(); },
  };
}
type Held = ReturnType<typeof storageOf>;
const keysOf = (storage: Held) => Array.from({ length: storage.length }, (_, i) => storage.key(i)!);

/** What each page keeps while words of it wait, by the code that keeps it, and the key it is under. */
const KEEPS: [where: Where, keep: (storage: Held) => void][] = [
  ['books', (s) => { createUnsent(s, { session: 'one' }).add({ kind: 'chapter', path: 'b/chapters/c.html', words: '<p>x</p>', base: null }); }],
  ['books', (s) => { createUnsent(s, { session: 'one' }).add({ kind: 'json', path: 'b/book.json', words: '{}', base: null }); }],
  ['books', (s) => { s.setItem('neo-unsent:b/chapters/old.html', JSON.stringify({ html: '<p>x</p>', at: 1 })); }],
  ['quick', (s) => { createStore(s as Storage, () => {}).set('wait.00000001.a', { op: 'new', id: 'a', html: '<p>x</p>' }); }],
  ['quick', (s) => {
    const store = createStore(s as Storage, () => {});
    createDrafts({ store, tab: 't', before: null, home: (at) => at, here: async () => new Set(), now: () => 1 }).keep('', 'half a note', false);
  }],
  ['quick', (s) => { createStore(s as Storage, () => {}).set('draft', { text: 'from an earlier build' }); }],
  ['tray', (s) => { createStore(s as Storage, () => {}).set('tray.a', { title: null, text: 'mended' }); }],
  ...NOTE_STORES.flatMap((name): typeof KEEPS => [
    ['notes', (s) => { s.setItem(`${name} server`, JSON.stringify({ 'lore/A.html': ['x'] })); }],
    ['notes', (s) => { s.setItem(name, JSON.stringify({ 'lore/A.html': 'x' })); }],
  ]),
  ['unreadable', (s) => { s.setItem('neo-unsent:b/chapters/c.html#two.1', '{"v":9}'); }],
  ['unreadable', (s) => { s.setItem('neo.capture.wait.00000002.b', '{'); }],
  ['unreadable', (s) => { s.setItem('neo.capture.draft.t.', 'half'); }],
  ['unreadable', (s) => { s.setItem('hoard-note-drafts server', '{'); }],
];

/** What may go: the server has it, or it says only how this browser looks. */
const CAN_GO: Record<string, string> = {
  'neo.capture.page.inbox/a.html': '{"version":"v","html":"<p>kept copy</p>","exact":true}',
  'neo.capture.index': '{"epoch":"e","seq":1,"files":[["inbox/a.html","v"]]}',
  'neo.capture.device': '"phone-1"', 'neo.capture.draft.t.': '{"place":"","text":"","list":true,"at":1}',
  'neo-unsent:b/chapters/c.html#one.1': '{"v":1,"kind":"gone","path":"b/chapters/c.html","words":"[]","base":null,"at":1,"by":"one","n":1,"sent":[]}',
  'hoard-note-drafts server': '{}', 'hoard-sent-replies server': '{"m1":{"typed":"x","had":[]}}', 'hoard-tags-sort': 'name',
  'neo-sign-in': '{"idle":1}', 'neo-sign-in-key': '{"id":"key-1"}', 'neo-device': 'browser-1', 'neo.place': '{"id":"lore/A.html"}', 'neo.goto.lately': '["lore/A.html"]',
  'neo-alive:one': '1.1', 'neo-notice:kept:a.html': '{"kind":"kept"}', 'neo-devices-seen': '["d1"]',
};

test('words that wait are found in whatever page of this browser keeps them, and survive the clearing, which takes the rest', () => {
  for (const [where, keep] of KEEPS) {
    const storage = storageOf();
    keep(storage);
    const [key] = keysOf(storage);
    const words = storage.getItem(key!);
    for (const [other, value] of Object.entries(CAN_GO)) if (other !== key) storage.setItem(other, value);
    assert.deepEqual(whatWaits(storage), [where], key);
    assert.deepEqual(clearKept(storage), [where], key);
    assert.deepEqual([keysOf(storage), storage.getItem(key!)], [[key], words], 'and as they were');
  }
});

test('with no words waiting nothing of Neohoard\'s is left, and what is another\'s stays', () => {
  const storage = storageOf({ ...CAN_GO, theme: 'dark' });
  assert.deepEqual(whatWaits(storage), []);
  assert.deepEqual(clearKept(storage), []);
  assert.deepEqual(keysOf(storage), ['theme']);
});

test('a place is named once however much waits there, and all the places are named', () => {
  const storage = storageOf();
  for (const [, keep] of KEEPS) keep(storage);
  assert.deepEqual(whatWaits(storage), ['books', 'notes', 'quick', 'tray', 'unreadable']);
});

test('every store of words typed in a note is one that is looked in', () => {
  const root = path.join(import.meta.dirname, '../../../src/hoard');
  const sources = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts')).map((name) => readFileSync(path.join(root, name), 'utf8'));
  const text = sources.join('\n');
  const names = [...text.matchAll(/(?<!function )\bkeptWords<[^(]*>\(([^,]+),/g)].map(([, name]) => (name!.startsWith("'") ? name!.slice(1, -1) : new RegExp(`const ${name} = '([^']+)'`).exec(text)![1]!));
  assert.ok(names.length >= 7, 'they are found in the source');
  // the words of an answer sent are in `hoard-unsent-replies` until it is known to have come (marks/unsent.ts)
  assert.deepEqual(names.filter((name) => !NOTE_STORES.includes(name)), ['hoard-sent-replies']);
});

test('the wait for words to go ends when they have gone, or when its time is up with the places they wait in', async () => {
  for (const goesAt of [600, Infinity]) {
    let now = 0;
    const left = await untilSent({ waits: () => (now >= goesAt ? [] : ['notes']), ms: 1000, clock: () => now, pause: async (ms) => { now += ms; } });
    assert.deepEqual(left, goesAt === 600 ? [] : ['notes']);
    assert.ok(goesAt === 600 ? now >= 600 && now < 1000 : now >= 1000 && now < 1500, String(now));
  }
});
