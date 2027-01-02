// Rules, for a note begun from a link that leads nowhere (the tables of its spec, on the real page
// column with a library in memory):
// - Unstarted-Leaves-No-Trace: until a letter is typed there is no file, nothing kept and no way back
//   to it, whatever the writer does;
// - Same-Link-Same-Note: the link leads to the one note through all of its states;
// - Every-Word-Has-A-Place: words typed are in the note's file, or kept and offered, and never in
//   any other file or over anyone else's words;
// - No-Start-Before-Names-Are-Read: a name that finds no note by title may be another name of one, so
//   its link waits for the names, and starts nothing without them;
// - No-Wait-Without-End: words typed are kept, and their file asked for, however long the names take;
// - A-New-Name-Takes-No-Alias: a new note's file never has a name another note is known to go by;
// - A-Deleted-Note-Stays-Deleted: words kept for a note whose file has gone make no file by themselves;
// - Said-When-It-Changes: each state is on the line above the text, and heard once as it is come to.
import { afterEach, beforeEach } from 'node:test';
import { expect, it, mock } from './note-editor/kit.ts';
import { readNote } from '../../src/hoard/names/facts.ts';
import { WRITTEN } from '../../src/hoard/names/types.ts';
import { trusted } from '../../src/note-editor/state.ts';
import { after, Library, linesOf, NeoWindow, note, turns } from './starting-support.ts';

const HOME = 'inbox/Quay.html';
const FERRY = 'inbox/Night Ferry.html';
const LINKS = '<p>By [[Night Ferry]] and [[lore/Night Ferry]] and [[Night Ferry#Tolls]].</p>\n<p>[[Who holds the lamp?]] [[Harbour map.png]] [[Tollen]] [[???]]</p>\n'
  + '<p><a href="../lore/Moon%20Pull.html">the moon</a> <a href="../lore/Tollen.html">the fair</a> <a href="../wiki/Gone.html">gone</a> <a href="../lore/a%20~1.html">short</a></p>';
const EMPTY = 'This note isn\'t made yet. Nothing is saved until you type, and then it goes in inbox.';
const MAKING = 'Making this note in inbox…';
const NOT_MADE = 'This note was not made: the server does not answer. Your words are kept on this computer.';
const TWIN = 'This note was made somewhere else while you were typing. Nothing has been written over. Choose which text to keep.';
const GONE = 'This note was deleted or moved somewhere else. This is the last text NEO read, with anything you typed since. None of it is saved until you choose Save as a new note.';
const OFFER = 'Night Ferry is not made yet. What you typed is kept.';

let library: Library;
let neo: NeoWindow;
const kept = () => Object.keys(JSON.parse(localStorage.getItem('hoard-note-drafts v') ?? '{}') as object);
const others = () => [...library.files].filter(([id]) => id !== HOME);
const file = () => library.files.get(FERRY);

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2026, 11, 24, 22, 47).getTime() });
  library = new Library({ [HOME]: note('Quay', LINKS), 'sources/Tollen.html': note('Tollen', '<p>A fair.</p>') });
  neo = new NeoWindow(library);
  await neo.start();
  await neo.pane.open(HOME);
  await turns();
});
afterEach(async () => {
  await neo.close(false);
  localStorage.clear();
  mock.timers.reset();
});

const begin = async (link = '[[Night Ferry]]') => { await neo.follow(link); };
/** Begun, and with words that could not be saved. */
const notMade = async () => {
  await begin();
  library.way = 'away';
  neo.type('Fog');
  await after(800);
};
const back = async () => { await neo.pane.back(); await turns(); };

// ---- which links start a note -----------------------------------------------------------

it('a link by a name that no note has shows that note, empty, with the caret in it and no file', async () => {
  for (const link of ['[[Night Ferry]]', '[[lore/Night Ferry]]', '[[Night Ferry#Tolls]]']) {
    await begin(link);
    expect([neo.shown, neo.line, neo.menuGrey]).toEqual([FERRY, EMPTY, true]);
    expect(document.querySelector('.hoard-wiki-title')!.textContent).toBe('Night Ferry');
    expect(neo.view.hasFocus).toBe(true);
    const doc = neo.view.state.sliceDoc();
    expect(neo.view.state.selection.main.head).toBe(doc.indexOf('<p></p>') + 3);
    await after(5000);
    expect([others().map(([id]) => id), kept(), neo.offers]).toEqual([['sources/Tollen.html'], [], []]);
    await back();
  }
});

it('a name no file can hold shows both names, and its link finds the note once it is made', async () => {
  await begin('[[Who holds the lamp?]]');
  expect(neo.shown).toBe('inbox/Who holds the lamp.html');
  expect(neo.line).toBe(`${EMPTY} A file name can't hold ?, so the file is called Who holds the lamp.`);
  expect(neo.lines[0]).toBe('Who holds the lamp?');
  neo.type('Nobody');
  await after(800);
  await back();
  await begin('[[Who holds the lamp?]]');
  expect([neo.shown, neo.lines]).toEqual(['inbox/Who holds the lamp.html', ['Who holds the lamp?', 'Nobody']]);
  await neo.follow('Nobody').catch(() => {});
  expect(others().map(([id]) => id)).toEqual(['sources/Tollen.html', 'inbox/Who holds the lamp.html']);
});

it('a name no file can hold gives way to a note that has the name made of it', async () => {
  library.files.set('lore/Who holds the lamp.html', note('Who holds the lamp', '<p>Another.</p>'));
  await begin('[[Who holds the lamp?]]');
  expect(neo.shown).toBe('inbox/Who holds the lamp 2.html');
});

it('an address starts the note it names, in one of the vault\'s own folders and by a name a file can hold', async () => {
  await begin('<a href="../lore/Moon%20Pull.html">');
  expect([neo.shown, neo.line]).toEqual(['lore/Moon Pull.html', EMPTY.replace('inbox', 'lore')]);
  neo.type('Tides');
  await after(800);
  expect(linesOf(library.files.get('lore/Moon Pull.html')!)).toEqual(['Moon Pull', 'Tides']);
});

it('an address with no note there, or a name that is a file\'s, starts nothing and says why', async () => {
  const said: [string, string][] = [
    ['<a href="../lore/Tollen.html">', 'There is no note at that link. A note with that name is in sources.'],
    ['<a href="../wiki/Gone.html">', 'There is no note at that link yet.'],
    ['<a href="../lore/a%20~1.html">', 'There is no note at that link yet.'],
    ['[[Harbour map.png]]', 'That link names a file, not a note.'],
  ];
  for (const [link, why] of said) {
    await begin(link);
    expect([neo.shown, neo.status]).toEqual([HOME, why]);
  }
  await begin('[[Tollen]]');
  expect(neo.shown).toBe('sources/Tollen.html');
  expect(library.asked).toEqual([]);
});

// ---- other names -----------------------------------------------------------------------

const MOON = 'lore/Moon goddess.html';
const alsoCalled = (html: string, ...names: string[]) => html.replace('<body>', () => `${names.map((name) => `<meta name="aliases" content="${name}">\n`).join('')}<body>`);
const SLOW = 'The names of your notes are taking a while to read. The link opens once they are.';
const linkLooks = () => [...document.querySelectorAll('.hoard-note-editor .hne-link')].map((el) => `${el.textContent}${el.classList.contains('hne-link-missing') ? ' (none yet)' : ''}`);
/** NEO opened again at a note with these links, and with one that goes by the name Selene. */
async function reopenWith(body: string, before = () => {}) {
  await neo.close(true);
  library.files.set(HOME, note('Quay', body));
  library.files.set(MOON, alsoCalled(note('Moon goddess', '<p>The moon.</p>'), 'Selene'));
  before();
  neo = new NeoWindow(library);
  await neo.start();
  await neo.pane.open(HOME);
  await turns();
}
const madeFiles = () => library.asked.filter(({ channel }) => channel === 'pages.create').map(({ id }) => id);

it('a link clicked before the names are read waits for them, says so when it is long, and then opens its note', async () => {
  let release = async () => {};
  await reopenWith('<p>[[Selene]] [[Night Ferry]]</p>', () => { release = library.hold('pages.names'); });
  expect(linkLooks()).toEqual(['Selene', 'Night Ferry']);
  await begin('[[Selene]]');
  await after(2900);
  expect([neo.shown, neo.status]).toEqual([HOME, '']);
  await after(200);
  expect([neo.shown, neo.status]).toEqual([HOME, SLOW]);
  await release();
  expect([neo.shown, neo.status, madeFiles()]).toEqual([MOON, '', []]);
  await back();
  expect(linkLooks()).toEqual(['Selene', 'Night Ferry (none yet)']);
});

it('a link clicked before the names are read begins a note once no note is known to go by its name', async () => {
  let release = async () => {};
  await reopenWith('<p>[[Selene]] [[Night Ferry]]</p>', () => { release = library.hold('pages.names'); });
  await begin();
  expect(neo.shown).toBe(HOME);
  await release();
  expect([neo.shown, neo.line]).toEqual([FERRY, EMPTY]);
});

it('while a link waits for the names, what the writer does next takes its place', async () => {
  const next: [string, () => unknown, string | null][] = [
    ['Esc', () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })), HOME],
    ['a click', () => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 1 })), HOME],
    ['another link', () => neo.follow('[[Night Ferry]]'), FERRY],
    ['a page opened', () => neo.pane.open('sources/Tollen.html'), 'sources/Tollen.html'],
    ['a letter typed', () => neo.type('F'), HOME],
    ['a letter taken out', () => neo.view.dispatch({ changes: { from: neo.view.state.selection.main.head - 1, to: neo.view.state.selection.main.head }, userEvent: 'delete.backward' }), HOME],
    // the second press of a double click is no new one
    ['nothing', () => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail: 2 })), MOON],
  ];
  for (const [what, does, ends] of next) {
    let release = async () => {};
    await reopenWith('<p>[[Selene]] [[Night Ferry]]</p>', () => { release = library.hold('pages.names'); });
    await begin('[[Selene]]');
    await after(3100);
    expect([what, neo.status]).toEqual([what, SLOW]);
    await does();
    await turns();
    await release();
    expect([what, neo.shown, neo.status, madeFiles()]).toEqual([what, ends, '', []]);
  }
});

it('a link whose names cannot be read starts nothing and says why, and names read before will do', async () => {
  await reopenWith('<p>[[Selene]] [[Night Ferry]]</p>', () => { library.broken.add('pages.names'); });
  expect(linkLooks()).toEqual(['Selene', 'Night Ferry']);
  for (const link of ['[[Selene]]', '[[Night Ferry]]']) {
    await begin(link);
    expect([neo.shown, neo.status]).toEqual([HOME, 'That link was not opened: the names of your notes could not be read: the server does not answer. Try it again.']);
  }
  library.broken.clear();
  await begin('[[Selene]]');
  expect(neo.shown).toBe(MOON);
  await back();
  library.broken.add('pages.names');
  await begin();
  expect([neo.shown, neo.line]).toEqual([FERRY, EMPTY]);
});

it('an address or a cleaned name that is another name of a note takes it from none', async () => {
  await reopenWith('<p><a href="../lore/Selene.html">the moon</a> [[Selene?]] [[Selene]]</p>');
  await begin('<a href="../lore/Selene.html">');
  expect([neo.shown, neo.status]).toEqual([HOME, 'There is no note at that link. Moon goddess, in lore, goes by that name.']);
  await begin('[[Selene?]]');
  expect(neo.shown).toBe('inbox/Selene 2.html');
  neo.type('Fog');
  await after(800);
  await back();
  await begin('[[Selene]]');
  expect([neo.shown, madeFiles()]).toEqual([MOON, ['inbox/Selene 2.html']]);
});

it('a name that two notes go by starts nothing and says so', async () => {
  await reopenWith('<p>[[Lamp?]] <a href="../lore/Lamp.html">the lamp</a></p>', () => {
    for (const id of ['lore/Beacon.html', 'inbox/Lantern.html']) library.files.set(id, alsoCalled(note(id, '<p>Light.</p>'), 'Lamp?', 'Lamp'));
  });
  for (const link of ['[[Lamp?]]', '[[Lamp?]]', '<a href="../lore/Lamp.html">']) {
    await begin(link);
    expect([neo.shown, neo.status]).toEqual([HOME, 'Two notes or more go by that name, so the link cannot tell which one to open.']);
  }
});

it('a name that a note has come to go by since the click is not taken at the first save, nor when it is tried again', async () => {
  for (const tried of [false, true]) {
    await reopenWith('<p>[[Night Ferry]]</p>', () => { library.files.delete('inbox/Night Ferry 2.html'); });
    await begin();
    if (tried) library.way = 'away';
    neo.type('Fog');
    if (tried) await after(800);
    library.way = 'through';
    library.files.set(MOON, alsoCalled(note('Moon goddess', '<p>The moon.</p>'), 'Night Ferry'));
    await after(tried ? 15_000 : 800);
    expect([tried, neo.shown, others().map(([id]) => id).filter((id) => id.startsWith('inbox/'))]).toEqual([tried, 'inbox/Night Ferry 2.html', ['inbox/Night Ferry 2.html']]);
    expect(linesOf(library.files.get('inbox/Night Ferry 2.html')!)).toEqual(['Night Ferry', 'Fog']);
  }
});

it('words typed in a new note are kept while the names have no answer, and in its file within seconds', async () => {
  let release = async () => {};
  await reopenWith('<p>[[Night Ferry]]</p>');
  await begin();
  release = library.hold('pages.names');
  neo.type('Fog');
  await after(800);
  neo.type(' rolls');
  await after(800);
  expect([file(), JSON.stringify(localStorage).includes('Fog rolls')]).toEqual([undefined, true]);
  await after(3000);
  await after(800);
  expect([linesOf(file()!), neo.alert, neo.lines[1], kept()]).toEqual([['Night Ferry', 'Fog rolls'], '', 'Fog rolls', []]);
  await release();
  expect([neo.lines[1], madeFiles()]).toEqual(['Fog rolls', [FERRY]]);
});

it('a window that closes while a new note waits for the names has every word when it is opened again', async () => {
  await begin();
  const release = library.hold('pages.names');
  neo.type('Fog');
  await after(800);
  neo.type(' rolls');
  await after(800);
  // it goes without a word, as in a crash
  const stored = { ...localStorage };
  await neo.close(false);
  await release();
  localStorage.clear();
  for (const [name, value] of Object.entries(stored)) localStorage.setItem(name, value);
  neo = new NeoWindow(library);
  await neo.start();
  await neo.press('Open it');
  expect([neo.lines[1], linesOf(file()!)[1]]).toEqual(['Fog rolls', 'Fog rolls']);
});

it('a new note is left for another, and saved as NEO closes, though the names have no answer', async () => {
  for (const leave of ['another note', 'the book closes']) {
    library.files.delete(FERRY);
    await neo.pane.open(HOME);
    await turns();
    await begin();
    const release = library.hold('pages.names');
    neo.type('Fog');
    let left = false;
    const going = (leave === 'another note' ? neo.pane.open('sources/Tollen.html') : neo.bookClosed()).then(() => { left = true; });
    await turns();
    expect([leave, left, file()]).toEqual([leave, false, undefined]);
    await after(3000);
    expect([leave, left, linesOf(file()!)]).toEqual([leave, true, ['Night Ferry', 'Fog']]);
    await going;
    await release();
  }
});

it('a new note that is not made is asked for again, though the names or the list of the notes have no answer', async () => {
  for (const channel of ['pages.names', 'pages.list']) {
    library.files.delete(FERRY);
    await neo.pane.open(HOME);
    await turns();
    await begin();
    const release = library.hold(channel);
    library.broken.add('pages.create');
    neo.type('Fog');
    await after(800);
    await after(3000);
    expect([channel, neo.alert, neo.line]).toEqual([channel, NOT_MADE, '']);
    library.broken.clear();
    await after(15_000);
    await after(3000);
    expect([channel, linesOf(file()!)]).toEqual([channel, ['Night Ferry', 'Fog']]);
    await release();
  }
});

// ---- not started -----------------------------------------------------------------------

it('a space, an empty line, or words taken out again before a moment has passed make nothing', async () => {
  await begin();
  neo.type(' ');
  await after(2000);
  expect([neo.line, kept(), library.asked]).toEqual([EMPTY, [], []]);
  neo.type('Fog');
  expect(neo.line).toBe(MAKING);
  neo.clear();
  expect(neo.line).toBe(EMPTY);
  await after(2000);
  expect([kept(), library.asked]).toEqual([[], []]);
});

it('left untouched, by whatever way, it leaves no file, no offer and no way back or forward', async () => {
  const nothing = () => { expect([others().length, kept(), neo.offers, library.asked]).toEqual([1, [], [], []]); };
  const forward = document.querySelector<HTMLButtonElement>('.hoard-wiki-forward')!;
  await begin();
  await back();
  nothing();
  expect([neo.shown, forward.disabled]).toEqual([HOME, true]);
  await begin();
  await neo.pane.open('sources/Tollen.html');
  await turns();
  nothing();
  await back();
  expect(neo.shown).toBe(HOME);
  await begin();
  await neo.move(false);
  await neo.move(true);
  nothing();
  expect(neo.shown).toBe(HOME);
  await begin();
  neo = await again(neo, true);
  nothing();
});

it('a link pressed twice at once, or again, is one note and one step', async () => {
  neo.follow('[[Night Ferry]]').catch(() => {});
  await begin();
  await turns();
  expect(neo.shown).toBe(FERRY);
  neo.type('Fog');
  await after(800);
  expect(library.asked.map((a) => a.channel)).toEqual(['pages.create']);
  await back();
  expect(neo.shown).toBe(HOME);
});

it('one made somewhere else meanwhile opens in place of the empty one, and says so', async () => {
  await begin();
  library.files.set(FERRY, note('Night Ferry', '<p>Theirs.</p>'));
  window.dispatchEvent(new Event('focus'));
  await turns();
  expect([neo.lines, neo.status, neo.menuGrey]).toEqual([['Night Ferry', 'Theirs.'], 'This note was just made somewhere else.', false]);
  await after(5000);
  expect(library.asked).toEqual([]);
});

it('Undo with nothing to take back in it goes no further than the note', async () => {
  await begin();
  let past = 0;
  document.body.addEventListener('keydown', () => { past++; });
  const undo = () => neo.view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));
  undo();
  neo.type('Fog');
  undo();
  undo();
  expect([neo.lines[1], neo.line, past]).toEqual(['', EMPTY, 0]);
});

// ---- being made ------------------------------------------------------------------------

it('the file is made 0.8 s after the first letter, with all typed by then, and what follows is saved like any note\'s', async () => {
  await begin();
  neo.type('F');
  await after(500);
  neo.type('og');
  expect(library.asked).toEqual([]);
  await after(300);
  expect(library.asked.map(({ channel, id }) => [channel, id])).toEqual([['pages.create', FERRY]]);
  expect(linesOf(file()!)).toEqual(['Night Ferry', 'Fog']);
  expect([neo.line, neo.menuGrey, kept()]).toEqual(['In inbox, only started: 1 of 40 words.', false, []]);
  expect(neo.changes > 0).toBe(true);
  neo.type(' on the water');
  await after(800);
  expect(library.asked.map((a) => a.channel)).toEqual(['pages.create', 'pages.edit']);
  expect(linesOf(file()!)).toEqual(['Night Ferry', 'Fog on the water']);
  expect(neo.line).toBe('In inbox, only started: 4 of 40 words.');
  await back();
  await neo.pane.forward();
  await turns();
  expect(neo.shown).toBe(FERRY);
});

it('words typed as it is being made are saved after it, and none is lost or doubled', async () => {
  await begin();
  neo.type('Fog');
  mock.timers.tick(800);
  neo.type(' came');
  await turns();
  neo.type(' in');
  await after(800);
  expect(linesOf(file()!)).toEqual(['Night Ferry', 'Fog came in']);
  expect(neo.lines).toEqual(['Night Ferry', 'Fog came in']);
});

it('going to another page saves it first, and closing the window keeps the words until the file is known to be there', async () => {
  await begin();
  neo.type('Fog');
  await back();
  expect([linesOf(file()!), neo.offers, kept()]).toEqual([['Night Ferry', 'Fog'], [], []]);
  library.files.delete(FERRY);
  neo = await again(neo, false);
  await begin();
  neo.type('Mist');
  neo = await again(neo, false);
  expect([file(), neo.offers, kept()]).toEqual([undefined, [OFFER], [FERRY]]);
  await neo.press('Open it');
  await after(0);
  expect([linesOf(file()!), neo.line, neo.offers, kept()]).toEqual([['Night Ferry', 'Mist'], 'In inbox, only started: 1 of 40 words.', [], []]);
  library.files.delete(FERRY);
  await back();
  await begin();
  neo.type('Rain');
  neo = await again(neo, true);
  expect([linesOf(file()!), neo.offers, kept()]).toEqual([['Night Ferry', 'Rain'], [], []]);
});

async function again(was: NeoWindow, lands: boolean): Promise<NeoWindow> {
  await was.close(lands);
  const next = new NeoWindow(library);
  await next.start();
  await turns();
  if (next.shown === null) await next.pane.open(HOME);
  await turns();
  return next;
}

// ---- not made --------------------------------------------------------------------------

it('one that could not be made says why, keeps the words, and is made by Save again, which asks once', async () => {
  await notMade();
  expect([neo.alert, neo.line, file(), kept()]).toEqual([NOT_MADE, '', undefined, [FERRY]]);
  library.way = 'through';
  const button = neo.button('Save again')!;
  button.click();
  button.click();
  await turns();
  expect(library.asked.map((a) => a.channel)).toEqual(['pages.create']);
  expect([linesOf(file()!), neo.alert, neo.line, kept()]).toEqual([['Night Ferry', 'Fog'], '', 'In inbox, only started: 1 of 40 words.', []]);
});

it('one not made is made without a press once there is an answer, and on typing 0.8 s later', async () => {
  await notMade();
  library.way = 'through';
  await after(20_000);
  expect(linesOf(file()!)).toEqual(['Night Ferry', 'Fog']);
  await back();
  library.files.delete(FERRY);
  neo = await again(neo, false);
  await notMade();
  library.way = 'through';
  neo.type(' bank');
  await after(800);
  await after(800);
  expect(linesOf(file()!)).toEqual(['Night Ferry', 'Fog bank']);
});

it('a folder the server does not share is why it was not made, in words the writer can act on', async () => {
  library.unshared.add('inbox');
  await begin();
  neo.type('Fog');
  await after(800);
  expect(neo.alert).toBe('This note was not made: the server does not share the inbox folder. Your words are kept on this computer.');
});

it('words all taken out of one not made leave nothing: no alert, nothing kept, nothing asked', async () => {
  await notMade();
  neo.clear();
  await after(0);
  library.way = 'through';
  expect([neo.line, neo.alert, neo.button('Save again')]).toEqual([EMPTY, '', undefined]);
  await after(20_000);
  expect([kept(), others().length]).toEqual([[], 1]);
  await back();
  expect(neo.offers).toEqual([]);
});

it('one not made and left is offered on every page until it is opened, which tries again', async () => {
  await notMade();
  library.way = 'through';
  library.unshared.add('inbox');
  await back();
  expect([neo.shown, neo.offers]).toEqual([HOME, [OFFER]]);
  await neo.pane.open('sources/Tollen.html');
  await turns();
  expect(neo.offers).toEqual([OFFER]);
  library.unshared.clear();
  await neo.press('Open it');
  expect([neo.shown, neo.offers, linesOf(file()!)]).toEqual([FERRY, [], ['Night Ferry', 'Fog']]);
});

it('its link opens one not made with its words, under the name it had', async () => {
  library.unshared.add('inbox');
  await begin('[[Who holds the lamp?]]');
  neo.type('Nobody');
  await after(800);
  await back();
  await begin('[[Who holds the lamp?]]');
  expect([neo.shown, neo.lines]).toEqual(['inbox/Who holds the lamp.html', ['Who holds the lamp?', 'Nobody']]);
  expect(kept()).toEqual(['inbox/Who holds the lamp.html']);
});

it('a file made though the answer was lost is this note, and what was typed since goes in it once', async () => {
  await begin();
  library.way = 'lost';
  neo.type('Fog');
  await after(800);
  expect([neo.line, linesOf(file()!)]).toEqual(['', ['Night Ferry', 'Fog']]);
  neo.type(' bank');
  library.way = 'through';
  await after(800);
  await after(800);
  expect([neo.lines, linesOf(file()!), neo.alert, kept()]).toEqual([['Night Ferry', 'Fog bank'], ['Night Ferry', 'Fog bank'], '', []]);
});

it('the same after the window closed on it: the file is known for its own', async () => {
  await begin();
  library.way = 'lost';
  neo.type('Fog');
  await after(800);
  neo.type(' bank');
  library.way = 'through';
  neo = await again(neo, false);
  await neo.pane.open(FERRY);
  await turns();
  await after(800);
  expect([neo.lines, linesOf(file()!), neo.line, neo.offers]).toEqual([['Night Ferry', 'Fog bank'], ['Night Ferry', 'Fog bank'], 'In inbox, only started: 2 of 40 words.', []]);
});

it('a link opens an empty note from the list last read when there is no answer, and one whose note is there opens nothing new', async () => {
  library.files.set('lore/Lamp.html', note('Lamp', '<p>Lit.</p>'));
  await neo.pane.reload();
  await turns();
  library.way = 'away';
  await begin();
  expect([neo.shown, neo.line]).toEqual([FERRY, EMPTY]);
  await neo.pane.follow('Lamp').then(() => { throw new Error('it opened'); }, () => {});
  expect(neo.shown).toBe(FERRY);
});

it('a name that another note among the same took since is given up for the next, and the words go in that one', async () => {
  await notMade();
  // the disk takes one name for both, and this one is not the file asked for
  library.files.set('inbox/night ferry.html', note('night ferry', '<p>Theirs.</p>'));
  library.way = 'through';
  await neo.press('Save again');
  await after(16_000);
  expect(neo.shown).toBe('inbox/Night Ferry 2.html');
  expect([linesOf(library.files.get('inbox/Night Ferry 2.html')!), linesOf(library.files.get('inbox/night ferry.html')!)]).toEqual([['Night Ferry', 'Fog'], ['night ferry', 'Theirs.']]);
  expect([kept(), neo.offers]).toEqual([[], []]);
});

it('words kept for any note that is gone by the time they are looked for are offered', async () => {
  await neo.pane.open('sources/Tollen.html');
  await turns();
  neo.typeAtEnd(' Loud.');
  neo = await again(neo, false);
  expect(neo.offers).toEqual(['Tollen is not saved. What you typed is kept.']);
  library.files.delete('sources/Tollen.html');
  neo = await again(neo, true);
  expect(neo.offers).toEqual(['Tollen was deleted or moved somewhere else. What you typed is kept.']);
  await neo.press('Open it');
  expect(neo.lines).toEqual(['Tollen', 'A fair. Loud.']);
});

it('words that were in the file as NEO closed are never said not to be saved, while that is still looked for either', async () => {
  await neo.pane.open('sources/Tollen.html');
  await turns();
  neo.typeAtEnd(' Loud.');
  library.way = 'lost';
  await neo.close(true);
  library.way = 'through';
  const read = library.hold('pages.read');
  neo = new NeoWindow(library);
  await neo.start();
  await turns();
  expect([localStorage.length > 0, neo.offers]).toEqual([true, []]);
  await read();
  expect([localStorage.length > 0, neo.offers]).toEqual([false, []]);
});

it('words typed since an answer was lost are kept until they are in the file, and go in it as the window closes', async () => {
  for (const close of [false, true]) {
    await begin();
    library.way = 'lost';
    neo.type('Fog');
    await after(800);
    neo.type(' bank');
    library.way = 'through';
    if (!close) {
      await neo.press('Save again');
      expect([linesOf(file()!)[1], neo.lines[1], kept()]).toEqual(['Fog', 'Fog bank', [FERRY]]);
      await after(800);
    } else neo = await again(neo, true);
    expect([linesOf(file()!)[1], kept()]).toEqual(['Fog bank', []]);
    if (neo.shown !== HOME) await back();
    library.files.delete(FERRY);
    neo = await again(neo, true);
  }
});

// ---- made elsewhere --------------------------------------------------------------------

const theirs = note('Night Ferry', '<p>Theirs.</p>');
const madeElsewhere = async () => {
  await begin();
  neo.type('Fog');
  library.files.set(FERRY, theirs);
  await after(800);
};

it('a file made there while the writer typed stands with nothing written over, until one text is chosen', async () => {
  await madeElsewhere();
  expect([neo.line, neo.alert, file(), neo.lines[1]]).toEqual([TWIN, '', theirs, 'Fog']);
  neo.type(' bank');
  await after(5000);
  expect([file(), kept()]).toEqual([theirs, [FERRY]]);
  await neo.press('Keep what I typed');
  await after(800);
  expect([linesOf(file()!), neo.line, neo.menuGrey]).toEqual([['Night Ferry', 'Fog bank'], 'In inbox, only started: 2 of 40 words.', false]);
});

it('the file\'s text chosen, or all the writer\'s words taken out, leaves the file as it is', async () => {
  for (const choose of [() => neo.press('Use the file\'s text'), async () => { neo.clear(); await turns(); }]) {
    await madeElsewhere();
    await choose();
    await after(800);
    expect([file(), neo.lines[1], neo.line, kept(), neo.button('Keep what I typed')]).toEqual([theirs, 'Theirs.', 'In inbox, only started: 1 of 40 words.', [], undefined]);
    await back();
    library.files.delete(FERRY);
    neo = await again(neo, false);
  }
});

it('the choice is asked again after going away or closing, and is of the newest text', async () => {
  await madeElsewhere();
  await back();
  expect(neo.offers).toEqual([]);
  await begin();
  expect([neo.line, neo.lines[1]]).toEqual([TWIN, 'Fog']);
  neo = await again(neo, true);
  expect(neo.offers).toEqual([]);
  library.files.set(FERRY, note('Night Ferry', '<p>Newer.</p>'));
  await begin();
  expect([neo.line, neo.lines[1]]).toEqual([TWIN, 'Fog']);
  await neo.press('Use the file\'s text');
  expect(neo.lines[1]).toBe('Newer.');
});

// ---- gone ------------------------------------------------------------------------------

const gone = async () => {
  await begin();
  neo.type('Fog');
  await after(800);
  library.files.delete(FERRY);
  neo.type(' bank');
  await after(800);
};

it('one deleted while it is open says so and is not saved, until the writer has it made again', async () => {
  await gone();
  expect([neo.line, neo.alert, neo.problem, file(), neo.menuGrey, kept()]).toEqual([GONE, '', '', undefined, true, [FERRY]]);
  expect(neo.comments).toBe('');
  neo.type(' came');
  await after(20_000);
  expect(file()).toBe(undefined);
  await neo.press('Save as a new note');
  expect([linesOf(file()!), neo.line, neo.menuGrey, kept()]).toEqual([['Night Ferry', 'Fog bank came'], 'In inbox, only started: 3 of 40 words.', false, []]);
  expect(neo.comments).toMatch(/^No comments on this page/);
});

it('one the writer has made again, which is made somewhere else first, keeps the writer\'s words beside that file', async () => {
  await gone();
  library.way = 'away';
  await neo.press('Save as a new note');
  library.way = 'through';
  library.files.set(FERRY, theirs);
  await back();
  await begin();
  expect([neo.line, neo.lines[1], file()]).toEqual([TWIN, 'Fog bank', theirs]);
});

it('one deleted and left has its words when it is opened again, by its link or by its offer', async () => {
  await gone();
  await back();
  await begin();
  expect([neo.line, neo.lines[1]]).toEqual([GONE, 'Fog bank']);
  neo = await again(neo, true);
  expect(neo.offers).toEqual(['Night Ferry was deleted or moved somewhere else. What you typed is kept.']);
  await neo.press('Open it');
  expect([neo.line, neo.lines[1], file()]).toEqual([GONE, 'Fog bank', undefined]);
});

it('one deleted is shown by every click on a link to it, by whichever of its names', async () => {
  const LAMP = 'inbox/Who holds the lamp.html';
  const links = ['[[Who holds the lamp?]]', '[[Lamplighter]]', '[[Who holds the lamp]]', '<a href="../inbox/Who%20holds%20the%20lamp.html">'];
  await reopenWith(`<p>${links.join(' ')}who</a></p>`);
  await begin(links[0]);
  neo.type('Nobody');
  await after(800);
  await back();
  library.files.set(LAMP, alsoCalled(library.files.get(LAMP)!, 'Lamplighter'));
  await begin(links[0]);
  library.files.delete(LAMP);
  neo.typeAtEnd(' now');
  await after(800);
  const each = async (when: string, line: string) => {
    for (const link of [...links, ...links]) {
      if (neo.shown !== HOME) await back(); // a stop before it is the notes changed lately
      expect([when, link, neo.shown]).toEqual([when, link, HOME]);
      await begin(link);
      expect([when, link, neo.shown, neo.line, neo.lines[1], neo.view.hasFocus]).toEqual([when, link, LAMP, line, 'Nobody now', true]);
    }
  };
  await each('gone', GONE);
  // the names read last still have it
  library.files.set(LAMP, alsoCalled(note('Who holds the lamp?', '<p>Nobody</p>'), 'Who holds the lamp?', 'Lamplighter'));
  await back();
  await after(1000);
  library.files.delete(LAMP);
  library.broken.add('pages.names');
  await each('names of before', GONE);
  library.broken.clear();
  // a note by its title in another folder is not the one at its address
  library.files.set('lore/Who holds the lamp.html', note('Who holds the lamp', '<p>Another.</p>'));
  await back();
  await begin(links[3]);
  expect([neo.shown, neo.line]).toEqual([LAMP, GONE]);
  library.files.delete('lore/Who holds the lamp.html');
  library.broken.add('pages.create');
  await neo.press('Save as a new note');
  await each('not made again', '');
  library.broken.clear();
  expect(madeFiles()).not.toContain('inbox/Who holds the lamp 2.html');
});

it('one deleted with nothing typed since is shown as gone where it stands, and its link begins it anew', async () => {
  await begin();
  neo.type('Fog');
  await after(800);
  library.files.delete(FERRY);
  await neo.pane.reload();
  await turns();
  expect([neo.line, neo.lines[1]]).toEqual([GONE, 'Fog']);
  await back();
  await begin();
  expect([neo.line, neo.lines[1]]).toEqual([EMPTY, '']);
});

it('one that is back shows its file again, and with words typed since the two stand for the writer to choose', async () => {
  await gone();
  library.files.set(FERRY, theirs);
  await neo.pane.reload();
  await turns();
  expect([neo.line, neo.lines[1], file()]).toEqual([TWIN, 'Fog bank', theirs]);
  await neo.press('Use the file\'s text');
  library.files.delete(FERRY);
  await neo.pane.reload();
  await turns();
  expect(neo.line).toBe(GONE);
  library.files.set(FERRY, note('Night Ferry', '<p>Back.</p>'));
  await neo.pane.reload();
  await turns();
  expect([neo.line, neo.lines[1]]).toEqual(['In inbox, only started: 1 of 40 words.', 'Back.']);
});

// ---- the line --------------------------------------------------------------------------

it('any note of under 40 words says how far it is, its title left out, and one that reaches them says so until it is next opened', async () => {
  library.files.set('lore/Six Words Are In This Title.html', note('Six Words Are In This Title', `<p>${'word '.repeat(38)}</p>`));
  library.files.set('lore/Long.html', note('Long', `<p>${'word '.repeat(40)}</p>`));
  const open = async (id: string) => { await neo.pane.open(id); await turns(); };
  await open('lore/Long.html');
  expect(neo.line).toBe('');
  await open('lore/Six Words Are In This Title.html');
  expect([neo.line, neo.heardState]).toEqual(['In lore, only started: 38 of 40 words.', 'In lore, only started: 38 of 40 words.']);
  neo.typeAtEnd('one');
  await after(800);
  expect([neo.line, neo.heardState]).toEqual(['In lore, only started: 39 of 40 words.', 'In lore, only started: 38 of 40 words.']);
  neo.typeAtEnd(' two');
  await after(800);
  expect([neo.line, neo.heardState]).toEqual(['In lore, written: 40 words.', 'In lore, written: 40 words.']);
  await open('lore/Long.html');
  await open('lore/Six Words Are In This Title.html');
  expect(neo.line).toBe('');
});

it('the line above a note and the links to it go by one count, whatever its heading says and wherever its words came from', async () => {
  const words = (n: number) => `<p>${'word '.repeat(n).trim()}</p>`;
  const bodies = ['<h1>Six Words Are In This Title</h1>', '<h1>Another heading of six words here</h1>', '<h2>Six words are in this title</h2>', ''];
  const looks = new Set<string>();
  /** The look of the link by the count the library has, which every link goes by, and the state its own line says. */
  const agree = (id: string, wasOpen: boolean) => {
    const n = readNote(id, library.files.get(id)!).words;
    const says = n < WRITTEN ? `In lore, only started: ${n} of 40 words.` : wasOpen ? `In lore, written: ${n} words.` : '';
    expect([id, neo.line]).toEqual([id, says]);
    looks.add(`${n < WRITTEN} ${wasOpen}`);
  };
  for (const [i, heading] of bodies.entries()) {
    for (const n of [33, 34, 38, 39, 40]) {
      const id = `lore/${i} ${n} Six Words Are In This Title.html`;
      const named = heading.replace('Six Words', `${i} ${n} Six Words`);
      const html = `<!doctype html>\n<title>x</title>\n<body>\n${named}\n${words(n)}\n</body>\n`;
      library.files.set(id, html);
      await neo.pane.open(id);
      await turns();
      agree(id, false);
      if (!neo.line) continue;
      neo.typeAtEnd(' more');
      await after(800);
      agree(id, true);
      // the file changed by another program, and read again
      library.files.set(id, html.replace('</body>', `${words(3)}\n</body>`));
      await neo.pane.reload();
      await turns();
      agree(id, true);
    }
  }
  expect([...looks].sort()).toEqual(['false false', 'false true', 'true false', 'true true']);
});

it('each state is heard as it is come to', async () => {
  await begin();
  expect(neo.heardState).toBe(EMPTY);
  neo.type('F');
  expect(neo.heardState).toBe(MAKING);
  neo.type('og');
  await after(800);
  expect(neo.heardState).toBe('In inbox, only started: 1 of 40 words.');
});

// ---- with no name yet ------------------------------------------------------------------

it('a note begun with no name has the caret in its heading, which names the file once the caret has left it', async () => {
  await neo.pane.start({});
  await turns();
  const doc = neo.view.state.sliceDoc();
  expect(neo.view.state.selection.main.head).toBe(doc.indexOf('<h1></h1>') + 4);
  neo.type('Harbour: tolls');
  await after(5000);
  expect([others().length, kept().length]).toEqual([1, 1]);
  neo.typeAtEnd('Paid at dusk');
  await after(1600);
  expect(neo.shown).toBe('inbox/Harbour tolls.html');
  expect(linesOf(library.files.get('inbox/Harbour tolls.html')!)).toEqual(['Harbour: tolls', 'Paid at dusk']);
  expect(document.querySelector('.hoard-wiki-title')!.textContent).toBe('Harbour tolls');
  expect(kept()).toEqual([]);
  await neo.pane.start({});
  await turns();
  neo.typeAtEnd('No name');
  await back();
  expect(linesOf([...library.files].at(-1)![1])).toEqual(['', 'No name']);
  expect([...library.files.keys()].at(-1)).toMatch(/^inbox\/Note 2026-12-24 22\.47\.html$/);
});

const tagged = (tag = '<meta name="tags" content="tide">\n') => {
  const at = neo.view.state.sliceDoc().indexOf('<body>');
  neo.view.dispatch({ changes: { from: at, insert: tag }, annotations: trusted.of(true) });
};

it('a property set on a note begun with no name waits for the heading, which names the file with the property in it', async () => {
  await neo.pane.start({});
  await turns();
  // the properties have the keyboard, not the text
  neo.view.contentDOM.blur();
  tagged();
  await after(5000);
  expect([others().length, neo.line, kept()]).toEqual([1, EMPTY, ['inbox/New note.html']]);
  // a heading typed and taken out again names nothing either
  neo.view.focus();
  neo.type('F');
  neo.view.dispatch({ changes: { from: neo.view.state.selection.main.head - 1, to: neo.view.state.selection.main.head }, userEvent: 'delete.backward' });
  neo.view.contentDOM.blur();
  await after(5000);
  expect([others().length, neo.line]).toEqual([1, EMPTY]);
  neo.view.focus();
  neo.type('Fog signals');
  neo.typeAtEnd('Three blasts');
  await after(800);
  expect(linesOf(library.files.get('inbox/Fog signals.html')!)).toEqual(['Fog signals', 'Three blasts']);
  expect(library.files.get('inbox/Fog signals.html')).toContain('content="tide"');
});

for (const [how, go] of [['leaving the note', () => back()], ['closing the window', () => neo.close(true)], ['closing the book', () => neo.bookClosed()]] as const) {
  it(`a property alone on a note begun with no name is in its file after ${how}`, async () => {
    await neo.pane.start({});
    await turns();
    tagged();
    await go();
    await turns();
    const made = others().filter(([id]) => id.startsWith('inbox/'));
    expect(made.map(([, html]) => html.includes('content="tide"'))).toEqual([true]);
  });
}

it('a property alone on a note begun with a name makes its file, and one taken off again before leaving leaves nothing', async () => {
  await begin();
  tagged();
  await after(800);
  expect(file()).toContain('content="tide"');
  await neo.pane.start({});
  await turns();
  const [files, before] = [library.files.size, neo.view.state.sliceDoc()];
  tagged();
  neo.view.dispatch({ changes: { from: 0, to: neo.view.state.doc.length, insert: before }, annotations: trusted.of(true) });
  expect(kept()).toEqual([]);
  await back();
  expect(library.files.size).toBe(files);
});

it('one begun with no name is never the note another file is: it takes the next name, and writes over nothing', async () => {
  const other = note('Harbour', '<p>Theirs.</p>');
  for (const [heading, name] of [['', 'Note 2026-12-24 22.47'], ['Harbour', 'Harbour']] as const) {
    await neo.pane.start({});
    await turns();
    // made since the list was read
    library.files.set(`inbox/${name}.html`, other);
    if (heading) neo.type(heading);
    neo.typeAtEnd('Mine');
    await after(800);
    expect([neo.shown, neo.line]).toEqual([`inbox/${name} 2.html`, 'In inbox, only started: 1 of 40 words.']);
    expect([library.files.get(`inbox/${name}.html`), linesOf(library.files.get(`inbox/${name} 2.html`)!)]).toEqual([other, [heading, 'Mine']]);
    await back();
    expect([kept(), neo.offers]).toEqual([[], []]);
  }
});

it('two begun with no name in the same minute, with no answer, are kept apart', async () => {
  library.way = 'away';
  for (const words of ['One', 'Two']) {
    await neo.pane.start({});
    await turns();
    neo.typeAtEnd(words);
    await after(800);
    await neo.pane.back();
    await turns();
  }
  expect(kept().length).toBe(2);
  library.way = 'through';
  // the second is saved as it is gone from
  await neo.press('Open it');
  await after(0);
  expect([others().slice(1).map(([, html]) => linesOf(html)[1]).sort(), kept(), neo.offers]).toEqual([['One', 'Two'], [], []]);
});

it('one begun by a name a note has opens that note', async () => {
  await neo.pane.start({ title: 'tollen' });
  await turns();
  expect(neo.shown).toBe('sources/Tollen.html');
});

it('words kept for a note whose file has gone since are shown with it as gone, by any of its names, and make no file', async () => {
  for (const [link, id] of [['[[Night Ferry]]', FERRY], ['[[Who holds the lamp?]]', 'inbox/Who holds the lamp.html']] as const) {
    await neo.pane.open(HOME);
    await turns();
    await begin(link);
    neo.type('Fog');
    await after(800);
    library.way = 'away';
    neo.typeAtEnd(' on the water');
    await after(800);
    await neo.close(false);
    library.way = 'through';
    library.files.delete(id);
    const asked = library.asked.length;
    neo = new NeoWindow(library);
    await neo.start();
    await neo.pane.open(HOME);
    await turns();
    await begin(link);
    await after(20_000);
    expect([neo.shown, neo.line, neo.lines[1], library.asked.length]).toEqual([id, GONE, 'Fog on the water', asked]);
    await neo.press('Save as a new note');
    await after(800);
    expect(linesOf(library.files.get(id)!)[1]).toBe('Fog on the water');
  }
});

it('all taken out while the file is asked for, and it is not made: not started, with nothing to try again', async () => {
  await begin();
  const answer = library.hold('pages.create');
  neo.type('Fog');
  await after(800);
  expect(neo.line).toBe(MAKING);
  neo.clear();
  library.broken.add('pages.create');
  await answer();
  expect([neo.line, neo.alert, neo.button('Save again'), kept()]).toEqual([EMPTY, '', undefined, []]);
  await after(20_000);
  expect([neo.line, neo.alert, others().length]).toEqual([EMPTY, '', 1]);
});
