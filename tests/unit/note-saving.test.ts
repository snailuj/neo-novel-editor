// What a writer is told of a note's saving, in NEO's window over a library in memory
// (wiki/save-line.ts, wiki/save-card.ts, and their wiring in wiki/note-edit.ts). The rules:
// - "Saved" shows only while the file holds what is on the screen;
// - of two texts that cannot both be had, both are shown, and the one not chosen can be had again,
//   after a restart too, until its lines are in the file or the writer removes them;
// - what could not be saved says why once, without the host's own words, and has a button.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, test, type TestContext } from 'node:test';
import { mock } from './note-editor/kit.ts';
import { after, Library, linesOf, NeoWindow, note, turns } from './starting-support.ts';

const ID = 'lore/Coast/Tide tables.html';
const HTML = note('Tide tables', '<p>The bar is dry at low water.</p>\n<p>Bells ring.</p>');
const NOON = new Date(2031, 2, 14, 14, 5).getTime();

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: NOON });
  localStorage.clear();
});

// a window left open hears the next one close, and keeps its own words for the same note
const windows = new Set<NeoWindow>();
const shut = async (neo: NeoWindow) => {
  windows.delete(neo);
  await neo.close(true);
};
afterEach(async () => { for (const neo of windows) await shut(neo); });

const seen = (selector: string) => {
  const at = document.querySelector<HTMLElement>(selector);
  return at && !at.closest('[hidden]') ? at.textContent! : '';
};
const word = () => seen('.hoard-note-save');
const card = () => seen('.hoard-note-card');
const alert = () => seen('.hoard-note-problem');
const beside = () => seen('.hoard-note-beside-words');
const texts = () => [...document.querySelectorAll('.hoard-note-text')].map((at) => at.textContent);
const inFile = (library: Library, id = ID) => library.files.get(id) ?? '';

async function open(library = new Library({ [ID]: HTML }), vault = 'v') {
  const neo = new NeoWindow(library, vault);
  windows.add(neo);
  await neo.start();
  await neo.pane.open(ID);
  await turns();
  return { neo, library };
}
/** The file's second line written elsewhere, whole. */
const elsewhere = (library: Library, line: string) => { library.files.set(ID, inFile(library).replace(/<p>[^<]*<\/p>(?=\n<\/body>)/, `<p>${line}</p>`)); };

test('"Saved" and the time show once the file has the words, and go with the next letter', async () => {
  const { neo, library } = await open();
  const { heardState } = neo;
  assert.equal(word(), '', 'nothing is said of a note left as it was');
  neo.typeAtEnd(' Twice.');
  assert.equal(word(), 'Editing');
  await after(800);
  assert.match(inFile(library), /Bells ring\. Twice\./);
  assert.equal(word(), 'Saved 2:05 PM');
  neo.typeAtEnd('x');
  assert.equal(word(), 'Editing');
  await after(800);
  mock.timers.tick(10 * 3600_000);
  await turns();
  assert.equal(word(), 'Saved yesterday 2:05 PM', 'past midnight the day is said, with nobody touching the note');
  assert.equal(neo.heardState, heardState, 'and no save is read aloud');
});

test('a save still out after a moment says so, and what was typed since is not called saved', async () => {
  const { neo, library } = await open();
  const go = library.hold('pages.edit');
  neo.typeAtEnd(' One.');
  await after(800);
  assert.equal(word(), 'Editing');
  await after(300);
  assert.equal(word(), 'Saving…');
  neo.typeAtEnd(' Two.');
  await go();
  assert.doesNotMatch(word(), /^Saved/);
  await after(800);
  assert.match(inFile(library), /One\. Two\./);
  assert.match(word(), /^Saved/);
});

test('a save refused says why and offers to save again; the words stay, past a restart too', async () => {
  const { neo, library } = await open();
  library.broken.add('pages.edit');
  neo.typeAtEnd(' Twice.');
  await after(800);
  assert.equal(word(), 'Not saved');
  assert.equal(alert(), 'Your change was not saved: the server does not answer. Your words are kept on this computer.');
  neo.typeAtEnd(' More.');
  await after(800);
  assert.equal(word(), 'Not saved');
  await shut(neo);

  const { neo: again } = await open(library);
  await after(800);
  assert.ok(again.lines.includes('Bells ring. Twice. More.'), 'the words come back with the note');
  assert.equal(word(), 'Not saved');
  library.broken.clear();
  await again.press('Save again');
  assert.match(inFile(library), /Twice\. More\./);
  assert.match(word(), /^Saved/);
  assert.equal(card(), '');
  assert.match(again.heardState!, /^Saved/, 'that it is saved after all is read aloud, once');
});

test('Save again sends one save however often it is pressed, and a second refusal is read aloud again', async () => {
  const { neo, library } = await open();
  library.broken.add('pages.edit');
  neo.typeAtEnd(' Twice.');
  await after(800);
  const said = document.querySelector('.hoard-note-problem')!.firstChild;
  await neo.press('Save again');
  assert.ok(document.querySelector('.hoard-note-problem')!.firstChild !== said);
  library.broken.clear();
  const go = library.hold('pages.edit');
  const button = neo.button('Save again')!;
  button.click(); button.click(); button.click();
  await go();
  assert.equal(library.asked.length, 1);
});

/** The browser takes no more words, until what this gives is run. */
function full(t: TestContext): () => void {
  const mocked = t.mock.method(Object.getPrototypeOf(localStorage), 'setItem', () => { throw new Error('the quota has been exceeded'); });
  t.mock.method(console, 'warn', () => {});
  return () => { mocked.mock.restore(); };
}
const ONLY_HERE = 'Your words are only in this window, so keep it open until they are saved.';
const allSaid = () => [card(), seen('.hoard-note-mode'), seen('.hoard-note-beside'), ...document.querySelectorAll('.hoard-unmade-note:not([hidden]) p')].map((at) => (typeof at === 'string' ? at : at.textContent!)).join(' ');
const onDisk = () => localStorage.getItem('hoard-note-drafts v') ?? '';

for (const [what, spoil] of [
  ['a save refused', (library: Library) => { library.broken.add('pages.edit'); }],
  ['a choice to make', (library: Library) => { elsewhere(library, 'No bell rings.'); }],
  ['a note gone', (library: Library) => { library.files.delete(ID); }],
] as const) {
  test(`with ${what}, words the browser would not keep are not said to be kept, and once it has room they are kept`, async (t) => {
    const { neo, library } = await open();
    spoil(library);
    const room = full(t);
    neo.typeAtEnd(' Twice.');
    await after(800);
    assert.ok(card().includes(ONLY_HERE), card());
    assert.doesNotMatch(allSaid(), /\bkept\b/);
    assert.equal(onDisk(), '');
    room();
    await after(3000);
    assert.match(onDisk(), /Bells ring\. Twice\./, 'with nobody touching the note');
    assert.ok(!allSaid().includes('only in this window'), allSaid());
    if (what === 'a save refused') assert.match(alert(), /Your words are kept on this computer\.$/);
  });
}

test('a note not made whose words the browser would not keep is not said to have them kept', async (t) => {
  const { neo, library } = await open();
  library.broken.add('pages.create');
  const room = full(t);
  await neo.pane.start({ title: 'New quay', folder: 'lore' });
  await turns();
  neo.typeAtEnd('Rope.');
  await after(800);
  assert.ok(card().includes(ONLY_HERE), card());
  await neo.pane.open(ID);
  await turns();
  assert.match(neo.offers.join(), /New quay is not made yet\./, 'the state the case is about');
  assert.doesNotMatch(allSaid(), /\bkept\b/);
  room();
  await after(3000);
  assert.match(neo.offers.join(), /What you typed is kept\./);
});

test('lines left out of a note that the browser would not keep are said to be only here', async (t) => {
  const { neo, library } = await open();
  elsewhere(library, 'No bell rings.');
  neo.typeAtEnd(' Twice.');
  await after(800);
  const room = full(t);
  await neo.press('Use the file\'s text');
  assert.equal(beside(), 'Bells ring. Twice.');
  assert.match(seen('.hoard-note-beside'), /only in this window, so keep it open/);
  assert.doesNotMatch(allSaid(), /\bkept\b|stay here/);
  room();
  await after(3000);
  assert.match(seen('.hoard-note-beside'), /They stay here until the note has them/);
});

test('the page is told whether words typed with no connection can be kept, before any are typed too', async (t) => {
  const { neo } = await open(undefined, 'server');
  assert.equal(neo.marks.stored(true), true);
  const room = full(t);
  assert.equal(neo.marks.stored(false), true, 'nothing waits, and what is typed is sent');
  assert.equal(neo.marks.stored(true), false, 'there is no room for any');
  neo.typeAtEnd(' Twice.');
  assert.equal(neo.marks.stored(true), false);
  room();
  assert.equal(neo.marks.stored(true), true);
  assert.match(localStorage.getItem('hoard-note-drafts server')!, /Bells ring\. Twice\./, 'and they are there, though no save was tried');
  assert.deepEqual(Object.keys(localStorage).filter((key) => /room/.test(key)), []);
});

test('a change made elsewhere in another place is joined in, and a line says so for a while', async () => {
  const { neo, library } = await open();
  library.files.set(ID, HTML.replace('dry at low water', 'dry twice a day'));
  neo.typeAtEnd(' Twice.');
  await after(800);
  assert.deepEqual(linesOf(inFile(library)).slice(1), ['The bar is dry twice a day.', 'Bells ring. Twice.']);
  assert.match(word(), /^Saved/);
  const joined = () => seen('.hoard-note-remark');
  assert.equal(joined(), 'A change made elsewhere was added.');
  assert.equal(neo.heardState, 'A change made elsewhere was added.');
  neo.typeAtEnd(' And.');
  await after(800);
  assert.ok(joined(), 'the next save does not take it away before it could be read');
  await after(10_000);
  assert.equal(joined(), '', 'it goes by itself after its time');
  assert.match(word(), /^Saved/);
});

for (const mine of [true, false]) {
  const [chosen, back] = mine ? ['Keep what I typed', 'Put back the file\'s text'] : ['Use the file\'s text', 'Put back what I typed'];
  const [typed, theirs] = ['Bells ring. Twice.', 'No bell rings.'];
  const [won, lost] = mine ? [typed, theirs] : [theirs, typed];

  test(`both texts are shown, and after ${chosen} the other is there still, past a restart`, async () => {
    const { neo, library } = await open();
    elsewhere(library, theirs);
    neo.typeAtEnd(' Twice.');
    await after(800);
    assert.equal(word(), 'Not saved');
    assert.match(alert(), /Nothing has been written over\. Choose which text to keep\.$/);
    assert.match(alert(), /Nothing has been written over\. Choose which text to keep\.$/);
    assert.deepEqual([...document.querySelectorAll('.hoard-note-text')].map((at) => at.textContent), [typed, theirs]);
    assert.ok(inFile(library).includes(theirs), 'nothing is written until the choice');
    await neo.press(chosen);
    assert.deepEqual(linesOf(inFile(library)).slice(2), [won]);
    assert.equal(neo.lines.at(-1), won);
    assert.match(word(), /^Saved/);
    assert.equal(beside(), lost);

    await neo.press(back);
    await after(800);
    assert.deepEqual(linesOf(inFile(library)).slice(2), [lost], 'the other text is put back whole');
    assert.equal(beside(), won, 'and this one is there in its turn');
    await neo.press(chosen === 'Keep what I typed' ? 'Put back what I typed' : 'Put back the file\'s text');
    await after(800);
    assert.deepEqual(linesOf(inFile(library)).slice(2), [won]);
    await shut(neo);

    const { neo: again } = await open(library);
    assert.equal(beside(), lost, 'the lines left out are there after a restart');
    again.typeAtEnd(` ${lost.slice(0, -1)}`);
    await after(800);
    assert.equal(beside(), lost, 'nearly the same line does not let it go');
    library.files.set(ID, inFile(library).replace('</body>', `<p>${lost}</p>\n</body>`));
    again.typeAtEnd(' End.');
    await after(800);
    assert.equal(beside(), '', 'the very line in the file does');
  });
}

for (const again of [false, true]) {
  test(`the file changed once more${again ? ', and the note shown again' : ''}: its newest text is what is asked about, and then what is on the screen`, async () => {
    const { neo, library } = await open();
    elsewhere(library, 'No bell rings.');
    neo.typeAtEnd(' Twice.');
    await after(800);
    elsewhere(library, 'Newest bell.');
    if (again) await neo.pane.reload();
    else await neo.press('Use the file\'s text');
    await turns();
    assert.deepEqual(texts(), ['Bells ring. Twice.', 'Newest bell.'], 'the choice is shown with the newest text');
    assert.equal(word(), 'Not saved');
    assert.equal(neo.lines.at(-1), 'Bells ring. Twice.', 'and what was typed is there');
    await neo.press('Use the file\'s text');
    assert.equal(neo.lines.at(-1), 'Newest bell.');
    assert.equal(neo.text, inFile(library));
    assert.match(word(), /^Saved/);
    assert.equal(beside(), 'Bells ring. Twice.');
    await neo.press('Put back what I typed');
    await after(800);
    assert.match(inFile(library), /Bells ring\. Twice\./);
  });
}

test('a file that came to say what was typed, or to be as it was before, needs no choice once the note is shown again', async () => {
  for (const line of ['Bells ring. Twice.', 'Bells ring.']) {
    localStorage.clear();
    const { neo, library } = await open();
    elsewhere(library, 'No bell rings.');
    neo.typeAtEnd(' Twice.');
    await after(800);
    assert.equal(word(), 'Not saved');
    elsewhere(library, line);
    await neo.pane.reload();
    await after(800);
    assert.equal(card(), '', line);
    assert.match(inFile(library), /<p>Bells ring\. Twice\.<\/p>/, line);
    assert.equal(neo.text, inFile(library), line);
    await shut(neo);
  }
});

test('a file that cannot be read as it is chosen leaves the choice and what was typed; one that has gone is said to be', async () => {
  const { neo, library } = await open();
  elsewhere(library, 'No bell rings.');
  neo.typeAtEnd(' Twice.');
  await after(800);
  library.broken.add('pages.read');
  await neo.press('Use the file\'s text');
  assert.match(alert(), /^The text you chose could not be shown: .*Nothing has been written over/);
  assert.equal(neo.lines.at(-1), 'Bells ring. Twice.');
  assert.equal(word(), 'Not saved');
  library.broken.clear();
  library.files.delete(ID);
  await neo.press('Use the file\'s text');
  assert.ok(neo.button('Save as a new note'));
  assert.equal(neo.lines.at(-1), 'Bells ring. Twice.');
});

test('what is typed while the file is read for a choice is among the lines kept', async () => {
  const { neo, library } = await open();
  elsewhere(library, 'No bell rings.');
  neo.typeAtEnd(' Twice.');
  await after(800);
  const go = library.hold('pages.read');
  neo.button('Use the file\'s text')!.click();
  neo.typeAtEnd(' More.');
  await go();
  assert.equal(neo.lines.at(-1), 'No bell rings.');
  assert.equal(beside(), 'Bells ring. Twice. More.');
});

test('two texts that read the same show their HTML and say so, and the one not chosen is there past a restart until its HTML is in the file', async () => {
  const [bold, italic] = ['<p><strong>Bells ring.</strong></p>', '<p><em>Bells ring.</em></p>'];
  const { neo, library } = await open();
  library.files.set(ID, HTML.replace('<p>Bells ring.</p>', italic));
  const at = neo.view.state.sliceDoc().indexOf('Bells');
  neo.view.dispatch({ selection: { anchor: at, head: at + 11 } });
  neo.marks.editor()!.run('bold');
  await after(800);
  assert.deepEqual(texts(), [bold, italic]);
  assert.match(card(), /Where HTML is shown, the words are the same: only the formatting, a link or a tag differs\./);
  await neo.press('Use the file\'s text');
  assert.equal(neo.text, inFile(library));
  assert.match(word(), /^Saved/);
  assert.equal(beside(), bold);
  assert.ok(neo.button('Put back what I typed'));
  await shut(neo);
  const { neo: again } = await open(library);
  assert.equal(beside(), bold);
  again.typeAtEnd(' On.');
  await after(800);
  assert.equal(beside(), bold);
  library.files.set(ID, inFile(library).replace('</body>', `${bold}\n</body>`));
  await again.pane.reload();
  assert.equal(beside(), '');
});

test('of two choices pressed one after the other the one that was made first stands', async () => {
  const { neo, library } = await open();
  elsewhere(library, 'No bell rings.');
  neo.typeAtEnd(' Twice.');
  await after(800);
  const go = library.hold('pages.read');
  neo.button('Use the file\'s text')!.click();
  const land = library.hold('pages.edit');
  await neo.press('Keep what I typed');
  await go();
  assert.equal(neo.lines.at(-1), 'Bells ring. Twice.', 'while the save of it is out');
  assert.equal(document.querySelector('.hoard-note-problem')!.textContent, '', 'and the other press fails at nothing');
  await land();
  await after(800);
  assert.equal(neo.lines.at(-1), 'Bells ring. Twice.');
  assert.match(inFile(library), /Bells ring\. Twice\./);
  assert.equal(beside(), 'No bell rings.');
});

test('a note begun with no name has its heading written as its title only once a word being composed is done', async () => {
  const { neo, library } = await open();
  await neo.pane.start({ folder: 'lore' });
  await turns();
  neo.type('Rope');
  neo.typeAtEnd('Tar');
  const compose = (kind: string) => neo.view.contentDOM.dispatchEvent(new CompositionEvent(kind, { bubbles: true, data: '' }));
  compose('compositionstart');
  const text = neo.text;
  assert.match(text!, /<h1>Rope<\/h1>/, 'the state the case is about');
  await after(800);
  await after(500);
  assert.equal(neo.text, text);
  compose('compositionend');
  for (let n = 0; n < 30; n++) await after(100);
  assert.match(neo.text!, /<title>Rope<\/title>/);
  assert.match(inFile(library, 'lore/Rope.html'), /Tar/);
});

test('as more is typed while the choice waits, it is shown there and kept', async () => {
  const { neo, library } = await open();
  elsewhere(library, 'No bell rings.');
  neo.typeAtEnd(' Twice.');
  await after(800);
  assert.deepEqual(texts(), ['Bells ring. Twice.', 'No bell rings.']);
  neo.typeAtEnd(' More.');
  assert.deepEqual(texts(), ['Bells ring. Twice. More.', 'No bell rings.'], 'with the letter');
  await after(800);
  assert.match(onDisk(), /Twice\. More\./);
  assert.ok(inFile(library).includes('No bell rings.'));
});

test('the writer\'s own words stay kept until the save of Keep what I typed has gone through', async () => {
  const { neo, library } = await open();
  elsewhere(library, 'No bell rings.');
  neo.typeAtEnd(' Twice.');
  await after(800);
  const go = library.hold('pages.edit');
  neo.button('Keep what I typed')!.click();
  await turns();
  assert.ok(inFile(library).includes('No bell rings.'), 'the save is out');
  assert.match(onDisk(), /Bells ring\. Twice\./);
  await go();
  assert.match(inFile(library), /Bells ring\. Twice\./);
  assert.equal(onDisk(), '');
});

test('Put back is of the choice made last, and there is none where that one left nothing out', async () => {
  const { neo, library } = await open();
  elsewhere(library, 'No bell rings.');
  neo.typeAtEnd(' Twice.');
  await after(800);
  await neo.press('Use the file\'s text');
  assert.ok(neo.button('Put back what I typed'));
  neo.typeAtEnd(' Later.');
  // the line taken out elsewhere is no line of the file's to leave out
  library.files.set(ID, inFile(library).replace('\n<p>No bell rings.</p>', ''));
  await after(800);
  assert.equal(word(), 'Not saved');
  assert.ok(!neo.button('Put back what I typed'), 'none while a choice waits');
  await neo.press('Keep what I typed');
  assert.match(inFile(library), /No bell rings\. Later\./);
  assert.match(word(), /^Saved/);
  assert.ok(!neo.button('Put back what I typed') && !neo.button('Put back the file\'s text'));
});

test('words typed after a choice stay as the other text is put back', async () => {
  const { neo, library } = await open();
  elsewhere(library, 'No bell rings.');
  neo.typeAtEnd(' Twice.');
  await after(800);
  await neo.press('Use the file\'s text');
  const at = neo.view.state.sliceDoc().indexOf(' at low water');
  neo.view.dispatch({ selection: { anchor: at } });
  neo.type(' again');
  await after(800);
  await neo.press('Put back what I typed');
  await after(800);
  assert.deepEqual(linesOf(inFile(library)).slice(1), ['The bar is dry again at low water.', 'Bells ring. Twice.']);
});

test('a note moved or removed elsewhere keeps its text here, and Save as a new note makes a file of it at the first press', async () => {
  const moves: [string, string | null, string][] = [
    ['removed', null, ID],
    ['moved to another folder', 'lore/Tide tables.html', 'lore/Coast/Tide tables 2.html'],
  ];
  for (const [what, to, made] of moves) {
    localStorage.clear();
    const { neo, library } = await open();
    library.files.delete(ID);
    if (to) library.files.set(to, HTML);
    neo.typeAtEnd(' Twice.');
    await after(800);
    assert.equal(word(), 'Not saved', what);
    assert.match(card(), /^This note was deleted or moved somewhere else\. This is the last text NEO read, with anything you typed since\./, what);
    assert.ok(neo.lines.includes('Bells ring. Twice.'), what);
    await neo.press('Save as a new note');
    await after(0);
    assert.deepEqual(linesOf(inFile(library, made)), ['Tide tables', 'The bar is dry at low water.', 'Bells ring. Twice.'], what);
    if (to) assert.equal(inFile(library, to), HTML, 'the note that was moved is as it was');
    assert.equal(card(), '', what);
    await shut(neo);
  }
});

test('on a phone with no way to the server the word is Offline, and the words go once it is back', async () => {
  const { neo, library } = await open(undefined, 'server');
  library.broken.add('pages.edit');
  neo.marks.offline(true);
  assert.equal(word(), '', 'nothing waits, so nothing is said');
  neo.typeAtEnd(' Twice.');
  assert.equal(word(), 'Offline');
  await after(800);
  assert.equal(word(), 'Offline');
  assert.equal(card(), '', 'the page\'s own line says the rest');
  library.broken.clear();
  neo.marks.offline(false);
  await neo.marks.flush();
  assert.match(inFile(library), /Twice\./);
  assert.match(word(), /^Saved/);
});

const online = (is: boolean) => {
  Object.defineProperty(navigator, 'onLine', { value: is, configurable: true });
  window.dispatchEvent(new Event(is ? 'online' : 'offline'));
};
for (const [what, during, asks] of [
  ['with no connection', () => {}, false],
  ['with a connection for a moment', () => { online(true); online(false); }, true],
  ['on a page that had a connection as it was sent', null, true],
] as const) {
  test(`a page closed over a save sent ${what} ${asks ? 'asks before words that may have been and gone go back' : 'sends the words by itself when it is opened again'}`, async (t) => {
    t.after(() => { online(true); });
    const { neo, library } = await open(undefined, 'server');
    if (during) online(false);
    library.hold('pages.edit');
    neo.typeAtEnd(' Twice.');
    await after(800);
    if (during) during();
    else online(false);
    windows.delete(neo);
    await neo.close(false);
    // that save is never heard of, and those of the next page are
    await library.hold('pages.edit')();
    assert.equal(inFile(library), HTML);
    online(true);
    const again = await open(library, 'server');
    assert.ok(again.neo.lines.includes('Bells ring. Twice.'));
    await after(800);
    assert.match(word(), asks ? /^Not saved$/ : /^Saved/);
    assert.equal(/Choose which text to keep\.$/.test(alert()), asks);
    assert.equal(inFile(library).includes('Twice.'), !asks);
  });
}

test('a server that answers all but this save is not called offline', async () => {
  const { neo, library } = await open(undefined, 'server');
  library.broken.add('pages.edit');
  neo.typeAtEnd(' Twice.');
  await after(800);
  assert.equal(word(), 'Not saved');
  assert.ok(neo.button('Save again'));
});

test('a choice takes no focus from where it was', async () => {
  const { neo, library } = await open();
  elsewhere(library, 'No bell rings.');
  neo.typeAtEnd(' Twice.');
  await after(800);
  const row = document.body.appendChild(document.createElement('button'));
  row.focus();
  await neo.press('Keep what I typed');
  assert.ok(document.activeElement === row);
});

test('a note left unsaved is still said to be when the Notes screen first opens after the list was read, though it is slow to be read again', async () => {
  const { neo, library } = await open();
  library.broken.add('pages.edit');
  neo.typeAtEnd(' Twice.');
  await after(800);
  await shut(neo);
  const again = new NeoWindow(library, 'v');
  windows.add(again);
  await again.move(false);
  await again.start();
  const said = ['Tide tables is not saved. What you typed is kept.'];
  assert.deepEqual(again.offers, said);
  library.hold('pages.list');
  await again.move(true);
  assert.deepEqual(again.offers, said);
});
