// What the writer is told of a template picked (src/hoard/wiki/templates.ts): when none goes in, the
// reason is the true one and the note is as it was; and a template that cannot be read is said to be
// that, whether it was to go in the note shown or in one begun for it.
import { afterEach, beforeEach } from 'node:test';
import { expect, it, mock } from './note-editor/kit.ts';
import { after, Library, linesOf, NeoWindow, note, turns } from './starting-support.ts';
import { pickTemplate, startTemplates } from '../../src/hoard/wiki/templates.ts';
import { editorAtCaret } from '../../src/note-editor/cell-state.ts';
import type { Choosing } from '../../src/palette/choose.ts';

const TABLE = '<table>\n<tr><td>plain</td><td><ul><li>oar</li></ul></td></tr>\n</table>';
const LOG = note('Log', TABLE);
const FILES = {
  'inbox/Log.html': LOG,
  'templates/Sign off.html': note('Sign off', '<p>Yours, the keeper</p>'),
  'templates/Bare.html': note('Bare', ''),
};

let library: Library;
let neo: NeoWindow;
let picking: Choosing;
let told: string[];

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2026, 11, 24, 22, 47).getTime() });
  library = new Library(FILES);
  neo = new NeoWindow(library);
  await neo.start();
  told = [];
  Object.assign(window, { toast: (text: string) => { told.push(text); }, NeoPalette: { choose: (from: Choosing) => { picking = from; } } });
  startTemplates({ invoke: (channel: string, ask: never) => library.answer(channel, ask) } as never, neo.pane, { editor: neo.marks.editor, say: () => {}, line: document.createElement('div') });
});
afterEach(async () => {
  await neo.close(false);
  localStorage.clear();
  Reflect.deleteProperty(window, 'NeoPalette');
  Reflect.deleteProperty(window, 'toast');
  mock.timers.reset();
});

/** Picks a template from the line over a new note, or by the command, as the dialog does once it has closed. */
async function pick(title: string, meanwhile = async () => {}) {
  pickTemplate();
  const row = (await picking.read()).find((r) => r.title === title)!;
  const picked = picking.pick(row);
  await meanwhile();
  await picked;
  await turns();
}
const caretAfter = (words: string) => { neo.view.dispatch({ selection: { anchor: neo.text!.indexOf(words) + words.length } }); };

it('says of each place that takes no template what is the matter there, and leaves the note', async () => {
  await neo.pane.open('inbox/Log.html');
  await turns();
  caretAfter('oar');
  await pick('Sign off');
  caretAfter('plain');
  await pick('Bare');
  Object.defineProperty(editorAtCaret(neo.marks.editor()!.view), 'compositionStarted', { value: true });
  await pick('Sign off');
  expect(told).toEqual([
    'Nothing went in. This cell holds a list or paragraphs. Edit HTML is behind the dots.',
    'Nothing went in: the template adds nothing here.',
    'Finish the word you are typing first. Nothing went in.',
  ]);
  await after(2000);
  expect(library.files.get('inbox/Log.html')).toBe(LOG);
});

it('one that goes in says nothing', async () => {
  await neo.pane.open('inbox/Log.html');
  await turns();
  caretAfter('plain');
  await pick('Sign off');
  expect(told).toEqual([]);
  expect(neo.text).toContain('<td>plainYours, the keeper</td>');
});

it('one that cannot be read begins no note: the empty one stays, and the writer is told why', async () => {
  await neo.pane.start();
  await turns();
  const [empty, was] = [neo.shown, neo.text];
  library.broken.add('pages.read');
  await pick('Sign off');
  expect(told).toEqual(['“Sign off” could not be read, so nothing went in: the server does not answer.']);
  expect([neo.shown, neo.text]).toEqual([empty, was]);
  expect([...library.files.keys()]).toEqual(Object.keys(FILES));
  expect(neo.view.hasFocus).toBe(true);

  library.broken.clear();
  await pick('Sign off');
  expect(neo.shown).toBe('inbox/Sign off 2026-12-24.html');
  expect(linesOf(neo.text!)).toEqual(['Sign off 2026-12-24', 'Yours, the keeper']);
  expect(told.length).toBe(1);
});

it('nor is one read into the note shown, by the same words', async () => {
  await neo.pane.open('inbox/Log.html');
  await turns();
  caretAfter('plain');
  library.broken.add('pages.read');
  await pick('Sign off');
  expect(told).toEqual(['“Sign off” could not be read, so nothing went in: the server does not answer.']);
  expect(neo.text).toBe(LOG);
});

it('what was typed while one that cannot be read was waited for is in a note of its own, not in the empty one', async () => {
  await neo.pane.start();
  await turns();
  const [empty, was] = [neo.shown, neo.text];
  const go = library.hold('pages.read');
  await pick('Sign off', async () => {
    document.querySelector<HTMLTextAreaElement>('.typed-ahead')!.value = 'Oars';
    library.broken.add('pages.read');
    await go();
  });
  expect(told).toEqual(['“Sign off” could not be read, so nothing went in: the server does not answer. What you typed is in a new note, “Sign off 2026-12-24”, in inbox.']);
  expect([neo.shown, neo.text]).toEqual([empty, was]);
  expect(linesOf(library.files.get('inbox/Sign off 2026-12-24.html')!)).toEqual(['Sign off 2026-12-24', 'Oars']);
});

it('one that no end tag closes goes in no note, and begins none', async () => {
  library.files.set('templates/Half.html', note('Half', '<p>oar</p>\n<!-- mast'));
  const why = 'Nothing went in: something in the template has no end, a comment say, and would take in your own words. Mend the template\'s HTML first.';
  await neo.pane.start();
  await turns();
  const [empty, was, files] = [neo.shown, neo.text, [...library.files.keys()]];
  await pick('Half');
  expect([neo.shown, neo.text, [...library.files.keys()]]).toEqual([empty, was, files]);
  await neo.pane.open('inbox/Log.html');
  await turns();
  caretAfter('plain');
  await pick('Half');
  expect(neo.text).toBe(LOG);
  expect(told).toEqual([why, why]);
});

it('{{title}} is the heading as the writer typed it, and the name of the note where there is none', async () => {
  library.files.set('templates/Bags.html', note('Bags', '<h2>Bags for {{title}}</h2>'));
  const HEADED = 'Night & "boat": out/back?';
  await neo.pane.start();
  await turns();
  neo.type(HEADED);
  expect(neo.pane.shown()!.title).toBe('New note'); // it is not named yet
  neo.view.dispatch({ selection: { anchor: neo.text!.lastIndexOf('</p>') } });
  await pick('Bags');
  expect(neo.text).toContain('<h1>Night &amp; "boat": out/back?</h1>\n<h2>Bags for Night &amp; "boat": out/back?</h2>');

  library.files.set('inbox/Bare head.html', note('Bare head', '<p>x</p>').replace('<h1>Bare head</h1>', '<h1> </h1>'));
  await neo.pane.open('inbox/Bare head.html');
  await turns();
  caretAfter('<p>x');
  await pick('Bags');
  expect(neo.text).toContain('<h2>Bags for Bare head</h2>');
  expect(told).toEqual([]);
});
