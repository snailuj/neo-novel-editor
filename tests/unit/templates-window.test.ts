// What the writer is told of a template picked (src/hoard/wiki/templates.ts): when none goes in, the
// reason is the true one and the note is as it was.
import { afterEach, beforeEach } from 'node:test';
import { expect, it, mock } from './note-editor/kit.ts';
import { after, Library, NeoWindow, note, turns } from './starting-support.ts';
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
  startTemplates({ invoke: (channel: string, ask: never) => library.answer(channel, ask) } as never, neo.pane, { editor: neo.marks.editor, say: () => {} });
});
afterEach(async () => {
  await neo.close(false);
  localStorage.clear();
  Reflect.deleteProperty(window, 'NeoPalette');
  Reflect.deleteProperty(window, 'toast');
  mock.timers.reset();
});

/** Picks a template from the line over a new note, or by the command, as the dialog does once it has closed. */
async function pick(title: string) {
  pickTemplate();
  const row = (await picking.read()).find((r) => r.title === title)!;
  await picking.pick(row);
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
