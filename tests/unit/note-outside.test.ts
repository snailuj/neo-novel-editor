// A change made to a note's file elsewhere, while the note is typed in (wiki/note-edit.ts).
// The rule: where the editor cannot take the change in, whatever stops it, no save after that
// writes over it.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { until } from './note-editor/kit.ts';
import type { TransactionSpec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { merge } from '../../src/hoard/wiki/note-merge.ts';
import { startNoteEdit, type NoteEditOptions } from '../../src/hoard/wiki/note-edit.ts';

let close = () => {};
afterEach(() => {
  close();
  document.body.replaceChildren();
  localStorage.clear();
});

const ID = 'wiki/Quay.html';
const note = (first: string, last: string) => `<body>\n<p>${first}</p>\n<p>${last}</p>\n</body>\n`;

type Args = Parameters<typeof startNoteEdit>;

/** A note open to be typed in, over a file that a save is merged into as NEO does it. */
async function open(html: string) {
  const disk = { file: html, saves: 0 };
  const pane = document.body.appendChild(document.createElement('div')).appendChild(document.createElement('div'));
  let shown: string | null = html;
  const options: NoteEditOptions = {
    vault: '/made-up', page: () => (shown === null ? null : { id: ID, title: 'Quay', html: shown }) as ReturnType<NoteEditOptions['page']>,
    isLibrarians: () => false, ownerAwaited: () => false,
    save: async (_id, before, after) => {
      disk.saves += 1;
      const now = merge(before, after, disk.file);
      if (now === null) return { conflict: disk.file };
      disk.file = now;
      return { html: now };
    },
    create: async () => ({ why: 'it has a file' }), filed: () => {},
    changed: () => {}, tell: () => {}, warn: () => {},
    chose: () => {}, toCard: () => false, covered: () => null,
  };
  const neo = { book: () => null, invoke: async (name: string) => (({ 'pages.names': { revision: 1, rows: [] }, 'pages.read': { html: disk.file } }) as Record<string, unknown>)[name] ?? [], on: () => {} };
  const held = { body: pane, root: pane, held: async () => {}, go: async () => {}, start: async () => {}, moves: () => 0, named: () => {}, offer: () => {}, alsoOver: () => {}, library: () => [], noteView: () => {}, head: () => {}, beforeLeave: () => {} };
  const at = startNoteEdit(neo as unknown as Args[0], held as unknown as Args[1], options);
  at.shown();
  // a note left open waits for midnight, to say which day it was saved
  close = () => { shown = null; at.shown(); };
  const view = EditorView.findFromDOM(document.querySelector<HTMLElement>('.hoard-note-editor .cm-editor')!)!;
  const type = (after: string, text: string) => {
    const from = view.state.sliceDoc().indexOf(after) + after.length;
    view.dispatch({ changes: { from, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' });
  };
  return { at, disk, view, type, show: () => { shown = disk.file; at.shown(); } };
}

/** The editor's next change from outside fails, as a fault in anything that follows the text would have it. */
function failNext(view: EditorView) {
  const dispatch = view.dispatch.bind(view);
  view.dispatch = (...specs: unknown[]) => {
    if (!specs.some((spec) => (spec as TransactionSpec).changes)) return (dispatch as (...of: unknown[]) => void)(...specs);
    view.dispatch = dispatch;
    throw new RangeError('made to fail');
  };
}

for (const how of ['the page is read again', 'a save brings it back'] as const) {
  for (const fails of [true, false]) {
    test(`words from outside stay in the file when ${how}, and the editor ${fails ? 'cannot take them in' : 'takes them in'}`, async () => {
      const { at, disk, view, type, show } = await open(note('top', 'low'));
      type('low', ' tide');
      disk.file = note('top changed', 'low');
      if (how === 'a save brings it back') {
        if (fails) failNext(view);
        await at.flush();
      } else {
        if (fails) failNext(view);
        if (fails) assert.throws(show, /made to fail/);
        else show();
      }
      assert.equal(view.state.sliceDoc().includes('changed'), !fails, 'the state the case is about');
      type('low tide', ' now');
      await at.flush();
      assert.equal(disk.file, note('top changed', 'low tide now'));
      assert.ok(disk.saves > 0);
      await at.flush();
      assert.equal(at.state().text, disk.file);
    });
  }
}

test('the file\'s text chosen over what was typed stays in the file, though the editor cannot take it in', async () => {
  const { at, disk, view, type } = await open(note('top', 'low'));
  type('low', ' tide');
  disk.file = note('top', 'low water');
  await at.flush();
  assert.ok(at.state().conflict);
  failNext(view);
  const [, theirs] = document.querySelectorAll<HTMLButtonElement>('.hoard-note-choice');
  theirs!.click();
  await until(() => assert.match(document.querySelector('.hoard-note-problem')!.textContent, /made to fail/));
  type('low tide', ' now');
  await at.flush();
  assert.equal(disk.file, note('top', 'low water'));
});
