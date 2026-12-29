// Rules for the Tags section (tags/window.ts), after its state table:
// - Says-What-Happened: each state has its own words, and none has another's; Try again is there when
//   the list is slow or did not read, and pressed twice reads once;
// - Fresh-When-Looked-At: it is read when it is chosen, looked at again or told of a save, in sight alone;
// - A redraw moves neither the keyboard nor what is pressed, and nothing changed touches nothing;
// - the filter compares as a search does, and the way of sorting is kept on this device.
// jsdom lays nothing out, so what is seen, scrolled and pressed is tests/e2e/tags.spec.mjs and tests/web.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import type { TagUse } from '../../src/hoard/names/types.ts';
import { startTags } from '../../src/hoard/tags/window.ts';

const SOME: TagUse[] = [{ value: 'tide', count: 3 }, { value: 'Sea-Glass', count: 12 }, { value: 'café', count: 1 }, { value: 'part 10', count: 2 }, { value: 'part 9', count: 2 }];

/** The section on a Notes screen, with a main half that answers when it is told to. */
function section(t: TestContext, { storage = true } = {}) {
  const { window } = new JSDOM('<!doctype html><div id="notes-view"><div id="notes-section"></div></div>', { url: 'https://neo.test/' });
  const { document } = window;
  let sight = true;
  window.Element.prototype.checkVisibility = () => sight;
  if (!storage) Object.defineProperty(window, 'localStorage', { get: () => { throw new Error('storage is off'); } });
  class ResizeObserver { observe() {} }
  Object.assign(globalThis, { document, window, ResizeObserver, MutationObserver: window.MutationObserver, CSS: { escape: (text: string) => text } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => window.localStorage });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'warn', () => {});
  const calls: { resolve(tags: TagUse[]): void; reject(why: Error): void }[] = [];
  const opened: string[] = [];
  const begin = () => {
    const element = document.createElement('div');
    document.getElementById('notes-section')!.replaceChildren(element);
    const tags = startTags({
      addPane: () => ({ element }), invoke: (channel: string) => {
        assert.equal(channel, 'pages.tags');
        return new Promise((resolve, reject) => { calls.push({ resolve, reject }); });
      },
    } as unknown as NeoApiV4, { open: (tag) => { opened.push(tag); } });
    return { element, tags };
  };
  const { element, tags } = begin();
  const find = <E extends HTMLElement = HTMLElement>(selector: string) => element.querySelector<E>(selector)!;
  const settle = () => new Promise(setImmediate);
  const rows = () => [...element.querySelectorAll<HTMLButtonElement>('li > button')];
  const again = find('.hoard-again');
  return {
    window, document, element, tags, calls, opened, begin, find, settle, rows, again,
    see: (on: boolean) => { sight = on; },
    names: () => rows().map((b) => b.firstChild!.textContent),
    said: () => ({ status: find('[role=status]').textContent, alert: find('[role=alert]').textContent, again: !again.hidden, rows: rows().length }),
    answer: async (list: TagUse[]) => { calls.shift()!.resolve(list); await settle(); },
    fail: async (why = 'the disk could not be reached') => { calls.shift()!.reject(new Error(why)); await settle(); },
    wait: async (ms: number) => { t.mock.timers.tick(ms); await settle(); },
    type: (words: string) => { const field = find<HTMLInputElement>('input'); field.value = words; field.dispatchEvent(new window.Event('input', { bubbles: true })); },
    sort: (by: string) => { const select = find<HTMLSelectElement>('select'); select.value = by; select.dispatchEvent(new window.Event('change', { bubbles: true })); },
    down: (key: string) => { document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); },
    key(key: string) {
      this.down(key);
      document.activeElement!.dispatchEvent(new window.KeyboardEvent('keyup', { key, bubbles: true }));
      t.mock.timers.tick(0);
    },
    pointer: (type: 'pointerdown' | 'pointerup', at: Element) => { at.dispatchEvent(new window.Event(type, { bubbles: true })); },
    at: () => document.activeElement!.getAttribute('aria-label') ?? document.activeElement!.tagName,
  };
}

const NONE = { status: '', alert: '', again: false };

test('each state has its own words, and leads out of itself', async (t) => {
  const s = section(t);
  s.tags.read();
  assert.deepEqual(s.said(), { ...NONE, status: 'Reading your tags…', rows: 0 });
  await s.wait(2_999);
  assert.equal(s.said().again, false);
  await s.wait(1);
  assert.deepEqual(s.said(), { status: 'This is taking a while.', alert: '', again: true, rows: 0 });
  await s.fail();
  assert.deepEqual(s.said(), { status: '', alert: 'Your tags could not be read: the disk could not be reached.', again: true, rows: 0 });
  s.again.click();
  assert.deepEqual(s.said(), { status: 'Reading your tags…', alert: '', again: true, rows: 0 });
  await s.answer([]);
  assert.deepEqual(s.said(), { ...NONE, status: 'No tags yet. Add a tag in a note\'s properties, and it shows here.', rows: 0 });
  s.tags.read();
  assert.equal(s.said().status, 'No tags yet. Add a tag in a note\'s properties, and it shows here.', 'a read nobody asked for says nothing');
  await s.wait(3_000);
  assert.equal(s.said().again, false, 'nor that it is slow, for a while');
  await s.answer(SOME);
  assert.deepEqual(s.said(), { ...NONE, rows: 5 });
  s.type(' moss ');
  assert.deepEqual(s.said(), { ...NONE, status: 'No tag holds “moss”. Clear the filter to see every tag.', rows: 0 });
  s.type('');
  assert.deepEqual(s.said(), { ...NONE, rows: 5 });
  s.tags.read();
  await s.fail('gone');
  assert.deepEqual(s.said(), { status: '', alert: 'Your tags could not be read: gone.', again: true, rows: 5 }, 'the rows it had stay');
});

test('Try again reads once however often it is pressed, and anew where the read that is out may never answer', async (t) => {
  const s = section(t);
  s.tags.read();
  await s.wait(3_000);
  s.again.focus();
  s.again.click();
  s.again.click();
  assert.equal(s.calls.length, 2, 'the slow one, and one more');
  assert.equal(s.again.getAttribute('aria-disabled'), 'true');
  const slow = s.calls.shift()!;
  await s.answer(SOME);
  assert.deepEqual(s.said(), { ...NONE, rows: 5 });
  assert.equal(s.at(), 'café, 1 notes', 'its keyboard goes to the list');
  slow.resolve([{ value: 'old', count: 1 }]);
  await s.settle();
  assert.equal(s.rows().length, 5, 'the late answer is dropped');
});

test('a read nobody asked for that never answers is told of too, the rows still there, and a look at the list then reads anew', async (t) => {
  const s = section(t);
  s.tags.read();
  await s.answer(SOME);
  for (const look of [() => { s.tags.read(); }, () => { s.window.dispatchEvent(new s.window.Event('focus')); }, () => { s.tags.saved(); }]) {
    look();
    await s.wait(9_999);
    assert.deepEqual(s.said(), { ...NONE, rows: 5 });
    look();
    assert.equal(s.calls.length, 1, 'before that one read at a time');
    await s.wait(1);
    assert.deepEqual(s.said(), { status: 'This is taking a while.', alert: '', again: true, rows: 5 });
    look();
    assert.equal(s.calls.length, 2);
    s.calls.shift(); // it never answers
    await s.answer([...SOME, { value: 'algae', count: 1 }]);
    assert.deepEqual(s.said(), { ...NONE, rows: 6 });
    s.tags.read();
    await s.answer(SOME);
  }
  // one that did not read before says that alone
  s.tags.read();
  await s.fail('gone');
  s.tags.read();
  await s.wait(10_000);
  assert.deepEqual(s.said(), { status: 'This is taking a while.', alert: '', again: true, rows: 5 });
  // and Try again, pressed then, reads and says so
  s.again.click();
  assert.deepEqual([s.calls.length, s.said().status], [2, 'Reading your tags…']);
  s.calls.shift();
  await s.answer(SOME);
  assert.deepEqual(s.said(), { ...NONE, rows: 5 });
});

test('a row says its tag and its number of notes, by name or by number, and which is kept on this device', async (t) => {
  const s = section(t);
  s.tags.read();
  await s.answer(SOME);
  assert.deepEqual(s.rows().map((b) => [b.type, b.getAttribute('aria-label'), b.textContent]), [
    ['button', 'café, 1 notes', 'café1'], ['button', 'part 9, 2 notes', 'part 92'], ['button', 'part 10, 2 notes', 'part 102'],
    ['button', 'Sea-Glass, 12 notes', 'Sea-Glass12'], ['button', 'tide, 3 notes', 'tide3'],
  ]);
  s.sort('count');
  assert.deepEqual(s.names(), ['Sea-Glass', 'tide', 'part 9', 'part 10', 'café']);
  s.rows()[1]!.click();
  assert.deepEqual(s.opened, ['tide']);
  const next = s.begin();
  next.tags.read();
  await s.answer(SOME);
  assert.equal(next.element.querySelector('li')!.textContent, 'Sea-Glass12');
});

test('with storage off the list still sorts', async (t) => {
  const s = section(t, { storage: false });
  s.tags.read();
  await s.answer(SOME);
  s.sort('count');
  assert.equal(s.names()[0], 'Sea-Glass');
});

test('the filter compares as a search does: capitals, accents, "-", "_" and spaces aside', async (t) => {
  const s = section(t);
  s.tags.read();
  s.type('glass'); // before there are rows, it holds for them once they come
  // an accent with letters after it: one at the end is left over, and the letters before it match without folding
  await s.answer([...SOME, { value: 'naïve art', count: 1 }]);
  assert.deepEqual(s.names(), ['Sea-Glass']);
  for (const [words, names] of [['SEA_GL', ['Sea-Glass']], ['sea  glass', ['Sea-Glass']], ['naive', ['naïve art']], ['CAFÉ', ['café']], ['part', ['part 9', 'part 10']],
    ['-', ['café', 'naïve art', 'part 9', 'part 10', 'Sea-Glass', 'tide']]] as const) {
    s.type(words);
    assert.deepEqual(s.names(), names, words);
  }
});

test('one row is a Tab stop, the arrows, Home and End go between them, and up from the first is the filter', async (t) => {
  const s = section(t);
  s.tags.read();
  await s.answer(SOME);
  const stops = () => s.rows().filter((b) => b.tabIndex === 0).map((b) => b.getAttribute('aria-label'));
  s.find('input').focus();
  for (const [key, at] of [
    ['ArrowDown', 'café, 1 notes'], ['ArrowDown', 'part 9, 2 notes'], ['End', 'tide, 3 notes'], ['ArrowDown', 'tide, 3 notes'],
    ['ArrowUp', 'Sea-Glass, 12 notes'], ['Home', 'café, 1 notes'],
  ] as const) {
    s.key(key);
    assert.deepEqual([s.at(), stops()], [at, [at]], key);
  }
  s.key('ArrowUp');
  assert.equal(s.at(), 'INPUT');
  s.type('moss');
  s.key('ArrowDown');
  assert.equal(s.at(), 'INPUT', 'there is no row to go to');
});

test('drawn again, the tag that has the keyboard keeps it; one that is gone gives it to the row in its place, and the last to the filter', async (t) => {
  const s = section(t);
  const reads = async (list: TagUse[]) => { s.tags.read(); await s.answer(list); };
  await reads(SOME);
  s.rows()[3]!.focus();
  await reads([{ value: 'algae', count: 1 }, ...SOME.map((tag) => (tag.value === 'Sea-Glass' ? { value: 'sea glass', count: 13 } : tag))]);
  assert.equal(s.at(), 'sea glass, 13 notes', 'though it is spelt another way now');
  await reads(SOME.filter(({ value }) => value !== 'Sea-Glass'));
  assert.equal(s.at(), 'tide, 3 notes');
  await reads([]);
  assert.equal(s.at(), 'INPUT');
  s.document.body.tabIndex = 0;
  s.document.body.focus();
  await reads(SOME);
  assert.equal(s.at(), 'BODY', 'and it takes the keyboard from nowhere else');
});

test('nothing is drawn while a pointer or a key is down on it, and what was pressed is what is opened', async (t) => {
  const s = section(t);
  s.tags.read();
  await s.answer(SOME);
  const row = s.rows()[0]!;
  s.pointer('pointerdown', row);
  s.tags.read();
  await s.answer([{ value: 'algae', count: 1 }, ...SOME]);
  assert.ok(row.isConnected && s.rows().length === 5);
  s.pointer('pointerup', row);
  row.click();
  assert.deepEqual([s.opened, s.rows().length], [['café'], 5]);
  await s.wait(0);
  assert.equal(s.rows().length, 6);
  // a finger's click comes some while after it lifts, and one that scrolled has none
  for (const click of [true, false]) {
    const at = s.rows()[0]!;
    const had = s.rows().length;
    s.pointer('pointerdown', at);
    s.tags.read();
    await s.answer(had === 5 ? [{ value: 'algae', count: 1 }, ...SOME] : SOME);
    s.pointer('pointerup', at);
    await s.wait(300);
    assert.ok(at.isConnected, 'the click is still to come');
    if (click) at.click();
    await s.wait(click ? 0 : 300);
    assert.equal(s.rows().length, 11 - had, click ? 'the click has come' : 'none is to come');
  }
  assert.deepEqual(s.opened, ['café', 'algae']);
  s.rows()[2]!.focus();
  s.down('Enter');
  s.tags.read();
  await s.answer(SOME);
  assert.equal(s.rows().length, 6);
  s.window.dispatchEvent(new s.window.Event('blur'));
  await s.wait(0);
  assert.equal(s.rows().length, 5, 'the window left with the key down lets go of it');
  // the writer's own typing is not held up by the key it is typed with
  s.find('input').focus();
  s.down('t');
  s.type('tide');
  assert.deepEqual(s.names(), ['tide']);
});

test('a read that changed nothing touches no row', async (t) => {
  const s = section(t);
  s.tags.read();
  await s.answer(SOME);
  const before = s.rows();
  s.tags.read();
  await s.answer(SOME.map((tag) => ({ ...tag })));
  assert.ok(s.rows().every((b, i) => b === before[i]));
});

test('it is read as it is looked at again and after a save, and not while out of sight', async (t) => {
  const s = section(t);
  s.tags.read();
  await s.answer(SOME);
  const asks: [string, () => void][] = [
    ['the window is come back to', () => { s.window.dispatchEvent(new s.window.Event('focus')); }],
    ['the list\'s side is turned to', () => { s.document.getElementById('notes-view')!.dataset['side'] = s.document.getElementById('notes-view')!.dataset['side'] === 'list' ? 'note' : 'list'; }],
    ['a note was saved', () => { s.tags.saved(); }],
  ];
  for (const [when, ask] of asks) {
    s.see(false);
    ask();
    await s.settle();
    assert.equal(s.calls.length, 0, `${when}, out of sight`);
    s.see(true);
    ask();
    await s.settle();
    assert.equal(s.calls.length, 1, when);
    await s.answer(SOME);
  }
  // what changed while a read was out may not be in its answer, and no timer would put that right
  for (const [when, ask] of [...asks, ['its button is pressed', () => { s.tags.read(); }]] as typeof asks) {
    s.tags.read();
    ask();
    assert.equal(s.calls.length, 1, `${when}: one read at a time`);
    await s.answer(SOME);
    assert.equal(s.calls.length, 1, `${when}, with a read out`);
    await s.answer(SOME);
    assert.equal(s.calls.length, 0);
  }
});
