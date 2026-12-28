// Where a template goes whose file was being read while the writer, their undo, or another hand went
// on in the note (src/note-editor/held-place.ts). Every expected note is written out by hand; "|" is
// where the template was picked, or two of them what was chosen.
import { afterEach, describe, expect, it } from './kit.ts';
import { redo, undo } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { Template } from '../../../src/note-editor/insert-template.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { marked } from './marked.ts';
import { mount, paste, select, type } from './mount.ts';

const note = (body: string) => `<!doctype html>\n<meta charset="utf-8">\n<title>Trip</title>\n<body>\n<h1>Trip</h1>\n${body}\n</body>\n`;
const template = (body: string): Template => ({ body, props: [] });
const BAGS = '<h2>Bags</h2>\n<ul>\n<li>Socks</li>\n</ul>';
const SIGNED = '<p>signed <em>off</em></p>';
const FLOW = '<p>one</p>\n<h2>two</h2>\n<p>three</p>';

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

describe('the empty line a template was picked in', () => {
  const HEADED = { html: '<h2>Crew</h2><p>Mel and Ada</p>', text: 'Crew\nMel and Ada' };
  const [ABOVE, BELOW] = ['<p>We sail soon.</p>', '<p>z</p>'];

  it('filled or gone, it goes in as whole blocks there, and joins no words beside it', () => {
    const doings: [string, (editor: HtmlEditor) => void, string][] = [
      ['a heading and a paragraph pasted', (editor) => { paste(editor, HEADED); }, '\n<h2>Crew</h2>\n<p>Mel and Ada</p>'],
      ['a paragraph pasted', (editor) => { paste(editor, { html: '<p>Mel</p>', text: 'Mel' }); }, '\n<p>Mel</p>'],
      ['words typed', (editor) => { type(editor, 'Mel'); }, '\n<p>Mel</p>'],
      ['the line taken out', (editor) => { outside(editor, `${ABOVE}\n<p></p>`, ABOVE); }, ''],
    ];
    for (const [about, doing, rest] of doings) {
      for (const given of [SIGNED, BAGS, FLOW]) expect(read(`${ABOVE}\n<p>|</p>\n${BELOW}`, doing, given), about).toBe(note(`${ABOVE}\n${given}${rest}\n${BELOW}`));
    }
  });

  it('and so it does for a line that was the last, or the only one', () => {
    expect(read(`${ABOVE}\n<p>|</p>`, (editor) => { paste(editor, HEADED); }, SIGNED)).toBe(note(`${ABOVE}\n${SIGNED}\n<h2>Crew</h2>\n<p>Mel and Ada</p>`));
    expect(read('<p>|</p>', (editor) => { type(editor, 'Mel'); }, SIGNED)).toBe(note(`${SIGNED}\n<p>Mel</p>`));
  });

  it('still empty, or empty again, it goes in there as ever', () => {
    const undone = (editor: HtmlEditor) => { paste(editor, HEADED); undo(editor.view); };
    for (const meanwhile of [() => {}, undone, (editor: HtmlEditor) => { caretAfter(editor, 'sail'); type(editor, 'ed'); }]) {
      expect(read(`${ABOVE}\n<p>|</p>\n${BELOW}`, meanwhile, SIGNED).replace('sailed', 'sail')).toBe(note(`${ABOVE}\n${SIGNED}\n${BELOW}`));
    }
  });

  it('what is made there since is after the template: a heading, a list and a quote as plain words are', () => {
    const made: [string, (editor: HtmlEditor) => void, string][] = [
      ['words', () => {}, '<p>Oars</p>'],
      ['heading', (editor) => { editor.run('heading2'); }, '<h2>Oars</h2>'],
      ['list', (editor) => { editor.run('bulletList'); }, '<ul>\n<li>Oars</li>\n</ul>'],
      ['quote', (editor) => { editor.run('quote'); }, '<blockquote>\n<p>Oars</p>\n</blockquote>'],
    ];
    for (const [about, make, rest] of made) {
      for (const given of [SIGNED, BAGS]) {
        const now = read(`${ABOVE}\n<p>|</p>\n${BELOW}`, (editor) => { make(editor); type(editor, 'Oars'); }, given);
        expect(now.replace(/\s*\n\s*/g, ''), about).toBe(note(`${ABOVE}\n${given}\n${rest}\n${BELOW}`).replace(/\s*\n\s*/g, ''));
      }
    }
  });

  it('the empty title of a note keeps its place over the template', () => {
    const { source } = marked(note('<p>z</p>').replace('<h1>Trip</h1>', '<h1></h1>'));
    const editor = mount(source);
    caretAfter(editor, '<h1>');
    const place = editor.holdPlace();
    type(editor, 'Trip');
    editor.insertTemplate(template(BAGS), place);
    expect(editor.getDoc()).toBe(note(`${BAGS}\n<p>z</p>`));
  });
});

describe('what was chosen as a template was picked', () => {
  it('goes where it is whole and nothing has touched it', () => {
    expect(read('<p>one |two| three</p>', (editor) => { caretAfter(editor, 'one'); type(editor, ' and'); }, SIGNED)).toBe(note('<p>one and signed <em>off</em> three</p>'));
    expect(read('<p>one |two| three</p>', (editor) => { outside(editor, 'three', 'four'); }, SIGNED)).toBe(note('<p>one signed <em>off</em> four</p>'));
  });

  it('stays whole, with the template after it, where another hand or the writer wrote on at it', () => {
    const cases: [string, string][] = [['two', 'twos'], ['two', 'atwo'], [' two', ' two!'], ['two', 'four']];
    for (const [was, now] of cases) {
      const got = read('<p>one |two| three</p>', (editor) => { outside(editor, was, now); }, BAGS);
      const [before, after] = got.split(BAGS);
      expect((before! + after!).replace(/<\/?p>|\n/g, ''), now).toBe(note(`<p>one ${now.trim()} three</p>`).replace(/<\/?p>|\n/g, ''));
      expect(before, now).toContain(`<p>one ${now.trim()}</p>\n`);
    }
    expect(read('<p>one |two|</p>', (editor) => { caretAfter(editor, 'two'); type(editor, ' more'); }, BAGS)).toBe(note(`<p>one two</p>\n${BAGS}\n<p> more</p>`));
  });
});

describe('a place in a table', () => {
  const table = (row: string) => `<table>\n<tr><td>a</td></tr>${row}\n</table>`;
  it('that has lost its row, or gone, joins no words of another cell or of the text', () => {
    const [body, row] = [`<p>y</p>\n${table('\n<tr><td>b|</td></tr>')}\n<p>z</p>`, '\n<tr><td>b</td></tr>'];
    expect(read(body, (editor) => { outside(editor, row, ''); }, SIGNED)).toBe(note(`<p>y</p>\n${table('')}\n${SIGNED}\n<p>z</p>`));
    expect(read(body, (editor) => { outside(editor, `\n${table(row)}`, ''); }, SIGNED)).toBe(note(`<p>y</p>\n${SIGNED}\n<p>z</p>`));
  });
});
