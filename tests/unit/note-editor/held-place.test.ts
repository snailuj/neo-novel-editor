// Where a template goes whose file was being read while the writer, their undo, or another hand went
// on in the note (src/note-editor/held-place.ts). Every expected note is written out by hand; "|" is
// where the template was picked, or two of them what was chosen.
import { afterEach, describe, expect, it } from './kit.ts';
import { redo, undo } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { Template } from '../../../src/note-editor/insert-template.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { marked } from './marked.ts';
import { mount, select, type } from './mount.ts';

const note = (body: string) => `<!doctype html>\n<meta charset="utf-8">\n<title>Trip</title>\n<body>\n<h1>Trip</h1>\n${body}\n</body>\n`;
const template = (body: string): Template => ({ body, props: [] });
const BAGS = '<h2>Bags</h2>\n<ul>\n<li>Socks</li>\n</ul>';

afterEach(() => { document.body.textContent = ''; });

const caretAfter = (editor: HtmlEditor, words: string) => { select(editor, editor.getDoc().indexOf(words) + words.length); };
const outside = (editor: HtmlEditor, was: string, now: string) => { editor.update(editor.getDoc().replace(was, now)); };

/** The note once a template picked at the "|" has gone in, after what went on meanwhile; and one undo takes it all out. */
function read(body: string, meanwhile: (editor: HtmlEditor) => void, given: string, first = (_: HtmlEditor) => {}): string {
  const { source, from, to } = marked(note(body));
  const editor = mount(source);
  editor.view.dispatch({ selection: EditorSelection.single(from, to) });
  first(editor);
  const place = editor.holdPlace();
  meanwhile(editor);
  const was = editor.getDoc();
  expect(editor.insertTemplate(template(given), place)).toBe(null);
  const now = editor.getDoc();
  place.release();
  undo(editor.view);
  expect(editor.getDoc()).toBe(was);
  return now;
}

describe('words from before the pick', () => {
  const twice = (n: number) => (editor: HtmlEditor) => {
    for (let i = 0; i < n; i++) {
      undo(editor.view);
      expect(editor.getDoc()).not.toContain('Aye');
      redo(editor.view);
      expect(editor.getDoc()).toContain('Aye');
    }
  };
  const aye = (editor: HtmlEditor) => { type(editor, ' Aye'); };

  it('stay before it, through any number of undos and redos', () => {
    for (const n of [1, 2, 5]) {
      expect(read('<p>We sail soon.|</p>', twice(n), BAGS, aye)).toBe(note(`<p>We sail soon. Aye</p>\n${BAGS}`));
      expect(read('<p>We sail| soon.</p>', twice(n), BAGS, aye)).toBe(note(`<p>We sail Aye</p>\n${BAGS}\n<p> soon.</p>`));
    }
  });

  it('and what was typed since stays after it, through the same', () => {
    const meanwhile = (editor: HtmlEditor) => {
      type(editor, ' more words');
      for (let i = 0; i < 6; i++) editor.view.dispatch({ changes: { from: editor.view.state.selection.main.head - 1, to: editor.view.state.selection.main.head }, userEvent: 'delete.backward' });
      for (let i = 0; i < 3; i++) undo(editor.view);
      for (let i = 0; i < 3; i++) redo(editor.view);
      for (let i = 0; i < 2; i++) undo(editor.view);
      redo(editor.view);
    };
    expect(read('<p>We sail| soon.</p>', meanwhile, BAGS, aye)).toMatch(/<p>We sail Aye<\/p>\n<h2>Bags<\/h2>\n<ul>\n<li>Socks<\/li>\n<\/ul>\n<p>(?: more)?(?: words)? soon\.<\/p>/);
  });

  it('come back on the side the writer took them from, where they were taken out before it', () => {
    const { source } = marked(note('<p>We sail soon.</p>'));
    for (const [event, caret, want] of [['delete.backward', ' soon', '<p>We sail soon</p>\nT\n<p>.</p>'], ['delete.forward', 'sail', '<p>We sail</p>\nT\n<p> soon.</p>']] as const) {
      const editor = mount(source);
      caretAfter(editor, caret);
      const from = source.indexOf(' soon');
      editor.view.dispatch({ changes: { from, to: from + 5 }, selection: { anchor: from }, userEvent: event });
      const place = editor.holdPlace();
      undo(editor.view);
      editor.insertTemplate(template(BAGS), place);
      expect(editor.getDoc()).toBe(note(want.replace('T', BAGS)));
    }
  });

  it('are where they were though another hand was in the note between', () => {
    const meanwhile = (editor: HtmlEditor) => {
      undo(editor.view);
      outside(editor, '<p>We', '<p>Now we');
      outside(editor, '<p>z</p>', '<p>z y</p>');
      redo(editor.view);
    };
    expect(read('<p>We sail| soon.</p>\n<p>z</p>', meanwhile, BAGS, aye)).toBe(note(`<p>Now we sail Aye</p>\n${BAGS}\n<p> soon.</p>\n<p>z y</p>`));
  });

  it('are kept whole where another hand writes on at the end of one', () => {
    expect(read('<p>We sail| soon.</p>', (editor) => { outside(editor, 'sail', 'sailed'); }, BAGS)).toBe(note(`<p>We sailed</p>\n${BAGS}\n<p> soon.</p>`));
  });
});
