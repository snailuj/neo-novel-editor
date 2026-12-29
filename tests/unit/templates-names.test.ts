// Rule, Blanks-Are-Not-Notes, where a note is begun: a template takes no name from a note.
// A new note or a dead address with a template's name makes the note, and only a note begun
// in templates/ finds the template there.
import { afterEach, beforeEach } from 'node:test';
import { expect, it, mock } from './note-editor/kit.ts';
import { after, Library, linesOf, NeoWindow, note, turns } from './starting-support.ts';

const HOME = 'inbox/Quay.html';
const BLANK = 'templates/Sorrel.html';
const BLANKS_TEXT = note('Sorrel', '<p>A blank.</p>').replace('<body>', () => '<meta name="aliases" content="Dock">\n<body>');

let library: Library;
let neo: NeoWindow;

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2026, 11, 24, 22, 47).getTime() });
  library = new Library({
    [HOME]: note('Quay', '<p><a href="../lore/Sorrel.html">sorrel</a> <a href="../lore/Tollen.html">the fair</a> <a href="../lore/Dock.html">dock</a></p>'),
    'sources/Tollen.html': note('Tollen', '<p>A fair.</p>'),
    [BLANK]: BLANKS_TEXT,
  });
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

it('a note begun by a template\'s name is a new note by that name, and the template stays as it was', async () => {
  await neo.pane.start({ title: 'Sorrel', folder: 'inbox' });
  await turns();
  expect(neo.shown).toBe('inbox/Sorrel.html');
  neo.typeAtEnd('Green');
  await after(1600);
  expect(linesOf(library.files.get('inbox/Sorrel.html')!)).toEqual(['Sorrel', 'Green']);
  expect(library.files.get(BLANK)).toBe(BLANKS_TEXT);
});

it('nor does another name a template has keep it from a note', async () => {
  await neo.pane.start({ title: 'Dock' });
  await turns();
  expect(neo.shown).toBe('inbox/Dock.html');
});

it('one begun in templates/ by that name is the template', async () => {
  await neo.pane.start({ title: 'Sorrel', folder: 'templates' });
  await turns();
  expect(neo.shown).toBe(BLANK);
});

it('a heading typed in a note with no name takes a template\'s name as it is', async () => {
  await neo.pane.start({});
  await turns();
  neo.type('Sorrel');
  neo.typeAtEnd('Green');
  await after(1600);
  expect(neo.shown).toBe('inbox/Sorrel.html');
});

it('a template still being made, with no file yet, takes no name from a note either', async () => {
  library.way = 'away';
  await neo.pane.start({ title: 'Moss', folder: 'templates' });
  await turns();
  neo.typeAtEnd('A blank of moss');
  await after(1600);
  await neo.pane.back();
  await turns();
  await neo.pane.start({ title: 'Moss' });
  await turns();
  expect(neo.shown).toBe('inbox/Moss.html');
});

it('an address with no note there starts it, whatever template has its name; a note\'s name still stands in the way', async () => {
  await neo.follow('<a href="../lore/Tollen.html">');
  expect([neo.shown, neo.status]).toEqual([HOME, 'There is no note at that link. A note with that name is in sources.']);
  await neo.follow('<a href="../lore/Sorrel.html">');
  expect(neo.shown).toBe('lore/Sorrel.html');
  // nor does another name the template has
  await neo.pane.back();
  await turns();
  await neo.follow('<a href="../lore/Dock.html">');
  expect(neo.shown).toBe('lore/Dock.html');
});

it('a row of a hub\'s table that leads to a template has no draft status to change', async () => {
  const rows = ['sources/Tollen', 'templates/Sorrel'].map((page) => `<tr><td><a href="../${page}.html">${page.split('/')[1]}</a></td><td>revising</td></tr>`);
  library.files.set('projects/Fair.html', note('Fair', `<!-- hoard-table\nwhere: {project: Fair}\ncolumns: [page, draft_status]\n-->\n<table>\n<tr><th>Page</th><th>Draft status</th></tr>\n${rows.join('\n')}\n</table>\n<!-- /hoard-table -->`));
  await neo.pane.open('projects/Fair.html');
  await turns();
  const said = [...document.querySelectorAll<HTMLElement>('.hne-choice')].map(({ title, dataset }) => [dataset['page'], title]);
  expect(said).toEqual([['sources/Tollen.html', ''], ['', 'This row leads to no note, so there is no draft status to change.']]);
});
