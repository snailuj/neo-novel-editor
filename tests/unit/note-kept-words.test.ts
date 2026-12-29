// Rules, for words typed in an ordinary HTML note that its file does not have yet:
// - the browser may close a page with no word but one of `beforeunload`, `pagehide` or the page
//   going out of sight, so each of them keeps the words and saves them, and all of them together
//   write the file once;
// - two windows on one store of kept words each change only their own.
import { mock } from 'node:test';
import { afterEach, expect, it } from './note-editor/kit.ts';
import { type } from './note-editor/mount.ts';
import { keptWords, startNoteEdit } from '../../src/hoard/wiki/note-edit.ts';

Object.assign(globalThis, { CSS: { highlights: new Map(), escape: String }, Highlight: class {} });

const ID = 'lore/Quay.html';
const HTML = '<!doctype html>\n<title>Quay</title>\n<body>\n<p>One.</p>\n</body>\n';
const DRAFTS = 'hoard-note-drafts v';
const turns = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => { setImmediate(resolve); }); };
const kept = () => JSON.parse(localStorage.getItem(DRAFTS) ?? '{}') as Record<string, { typed: string }>;

const listening: (() => void)[] = [];
afterEach(() => {
  for (const stop of listening.splice(0)) stop();
  localStorage.clear();
  document.body.replaceChildren();
});

const hidden = (is: boolean) => Object.defineProperty(document, 'visibilityState', { value: is ? 'hidden' : 'visible', configurable: true });
const LEAVES: Record<string, () => void> = {
  beforeunload: () => { window.dispatchEvent(new Event('beforeunload')); },
  pagehide: () => { window.dispatchEvent(new Event('pagehide')); },
  'going out of sight': () => { hidden(true); document.dispatchEvent(new Event('visibilitychange')); hidden(false); },
};

/** A note open for typing. Each save waits for `answer`. */
function open() {
  for (const target of [window, document]) {
    const listen = target.addEventListener.bind(target);
    target.addEventListener = ((type: string, fn: EventListener, options?: AddEventListenerOptions) => {
      listen(type, fn, options);
      listening.push(() => { target.removeEventListener(type, fn, options); });
    }) as typeof target.addEventListener;
    listening.push(() => { target.addEventListener = listen; });
  }
  const body = document.body.appendChild(document.createElement('div')).appendChild(document.createElement('div'));
  let file = HTML;
  const writes: string[] = [];
  const answers: (() => void)[] = [];
  let page: { id: string; title: string; html: string } | null = { id: ID, title: 'Quay', html: HTML };
  const note = startNoteEdit({ book: () => null, invoke: async () => null, on: () => {} } as unknown as Parameters<typeof startNoteEdit>[0], {
    body, root: body, go: async () => {}, open: async () => {}, start: async () => {}, moves: () => 0, named: () => {}, offer: () => {}, alsoOver: () => {}, library: () => [], noteView: () => {}, head: () => {}, beforeLeave: () => {}, held: async () => {},
  }, {
    vault: 'v', page: () => page, isLibrarians: () => false, ownerAwaited: () => false, create: async () => ({ why: 'it has a file' }), filed: () => {}, changed: () => {}, chose: () => {}, toCard: () => false, covered: () => null, tell: () => {}, warn: () => {},
    save: (_id, _before, after) => new Promise((resolve) => {
      writes.push(after);
      answers.push(() => { file = after; resolve({ html: after }); });
    }),
  });
  note.shown();
  // a note left open waits for midnight, to say which day it was saved
  listening.push(() => { page = null; note.shown(); });
  const editor = () => ({ view: (document.querySelector('.hoard-note-editor .cm-content') as unknown as { cmTile: { view: Parameters<typeof type>[0]['view'] } }).cmTile.view });
  return {
    write: (text: string) => { type(editor(), text); },
    text: () => note.text()!,
    writes, file: () => file,
    answer: async () => { for (const fn of answers.splice(0)) fn(); await turns(); },
  };
}

for (const [name, leave] of Object.entries(LEAVES)) {
  it(`${name} keeps what was typed and sends it to be saved, and once it is saved nothing is kept`, async () => {
    const note = open();
    leave();
    await turns();
    expect([kept(), note.writes]).toEqual([{}, []]);
    note.write('Now ');
    leave();
    expect(kept()[ID]?.typed).toBe(note.text());
    await turns();
    expect(note.writes).toEqual([note.text()]);
    await note.answer();
    expect([kept(), note.file()]).toEqual([{}, note.text()]);
  });
}

it('all of them, one after another, write the file once, and words typed between them are kept as well', async () => {
  const note = open();
  note.write('Now ');
  for (const leave of Object.values(LEAVES)) { leave(); await turns(); }
  expect(note.writes).toHaveLength(1);
  // back in sight with the save still unanswered
  note.write('and ');
  LEAVES['going out of sight']!();
  expect(kept()[ID]?.typed).toBe(note.text());
  await turns();
  await note.answer();
  await note.answer();
  expect(note.writes).toHaveLength(2);
  expect([kept(), note.file()]).toEqual([{}, note.text()]);
});

it('two windows with one store each keep and drop their own words alone', () => {
  localStorage.setItem('words v', JSON.stringify({ old: '0' }));
  const [one, two] = [keptWords<string>('words', 'v'), keptWords<string>('words', 'v')];
  const stored = () => JSON.parse(localStorage.getItem('words v') ?? '{}') as Record<string, string>;
  one.keep('a', '1');
  two.keep('b', '2');
  expect(stored()).toEqual({ old: '0', a: '1', b: '2' });
  one.drop('old');
  two.keep('b', '3');
  expect(stored()).toEqual({ a: '1', b: '3' });
  one.drop('b');
  expect(stored()).toEqual({ a: '1', b: '3' });
  one.drop('a');
  two.drop('b');
  expect(localStorage.getItem('words v')).toBe(null);

  // what one kept and another has dropped since is not brought back by the first's next write
  one.keep('c', '4');
  keptWords<string>('words', 'v').drop('c');
  one.keep('d', '5');
  expect(stored()).toEqual({ d: '5' });
});

it('words let go in one window leave the store with them, but not what another has kept there since, nor ever its own', () => {
  const [one, two] = [keptWords<{ typed: string }>('words', 'v'), keptWords<{ typed: string }>('words', 'v')];
  const stored = () => JSON.parse(localStorage.getItem('words v') ?? '{}') as Record<string, { typed: string }>;
  one.keep('a', { typed: 'first' });
  one.keep('b', { typed: 'mine' });
  two.keep('a', { typed: 'first and more' });
  one.letGo('a');
  one.letGo('b');
  expect([one.ids(), stored()]).toEqual([[], { a: { typed: 'first and more' } }]);
  one.keep('c', { typed: 'c' });
  expect(stored()).toEqual({ a: { typed: 'first and more' }, c: { typed: 'c' } });
});

it('words the store had no room for are written with the next it takes', () => {
  const words = keptWords<string>('words', 'v');
  const { setItem } = Storage.prototype;
  Storage.prototype.setItem = () => { throw new Error('full'); };
  try { words.keep('a', '1'); } finally { Storage.prototype.setItem = setItem; }
  expect([words.get('a'), localStorage.getItem('words v')]).toEqual(['1', null]);
  words.keep('b', '2');
  expect(JSON.parse(localStorage.getItem('words v')!)).toEqual({ a: '1', b: '2' });
});

it('words let go are not counted as words with no room, though the browser refuses to take them out; words kept are', () => {
  const kept = keptWords<string>('refused', 'v');
  const refuse = () => { throw new Error('access is denied'); };
  for (const call of ['getItem', 'setItem', 'removeItem'] as const) mock.method(Object.getPrototypeOf(localStorage), call, refuse);
  mock.method(console, 'warn', () => {});
  listening.push(() => { mock.restoreAll(); });
  kept.keep('a', 'typed');
  expect([kept.stored(), kept.stored('a')]).toEqual([false, false]);
  kept.drop('a');
  expect([kept.stored(), kept.stored('a')]).toEqual([true, true]);
  kept.keep('b', 'more');
  expect([kept.stored(), kept.stored('a'), kept.stored('b')]).toEqual([false, true, false]);
});
