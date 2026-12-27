// Links in a table's cells. Rule: a cell keeps a link as a paragraph does. What is typed or
// composed at its edge goes outside it, and a typed [[Name]] looks, opens and is written the
// same in the cell being typed into, in every other cell, and in one that is only read.

import type { TransactionSpec } from '@codemirror/state';
import { afterEach, describe, expect, it } from './kit.ts';
import type { EditorOptions, HtmlEditor } from '../../../src/note-editor/index.ts';
import { cellWithCaret, composeThrough, host, inCell, mount, press, pressOn, select, tableCell, type } from './mount.ts';

afterEach(() => { document.body.replaceChildren(); });

const A = '<a href="keeper.html">';
const HEAD = '<body>\n<p>Above.</p>\n<table>\n<tr><td>';
const TAIL = '</td><td>on</td></tr>\n</table>\n<p>Below.</p>\n</body>\n';
const note = (cell: string): string => HEAD + cell + TAIL;

const enter = (editor: HtmlEditor, col = 0): void => { pressOn(tableCell(editor, 0, col)); };

/** Mounts a note with these words in a cell, that cell being typed into. */
function within(cell: string, options: Partial<EditorOptions> = {}): HtmlEditor {
  const editor = mount(note(cell), options);
  enter(editor);
  expect(cellWithCaret(editor)).toBe(tableCell(editor, 0, 0));
  return editor;
}

/** What a line in a paragraph becomes, and the same words in a cell. */
const PLACES: [string, (words: string) => { editor: HtmlEditor; at: Pick<HtmlEditor, 'view'>; words: () => string }][] = [
  ['a paragraph', (line) => {
    const editor = mount(`<p>${line}</p>`);
    return { editor, at: editor, words: () => editor.getDoc().slice(3, -4) };
  }],
  ['a cell', (line) => {
    const editor = within(line);
    return {
      editor, at: inCell(editor),
      words: () => {
        const doc = editor.getDoc();
        expect(doc.startsWith(HEAD) && doc.endsWith(TAIL)).toBe(true);
        return doc.slice(HEAD.length, -TAIL.length);
      },
    };
  }],
];

describe('text at the edge of a link goes outside it', () => {
  // the line, with the caret as ^
  const LINES: [string, string][] = [
    [`by ${A}Quay^</a> now`, `by ${A}Quay</a>zed now`],
    [`by ${A}^Quay</a> now`, `by zed${A}Quay</a> now`],
    [`${A}^Quay</a>`, `zed${A}Quay</a>`],
    [`${A}Quay^</a>`, `${A}Quay</a>zed`],
    ['by [[Quay^]] now', 'by [[Quay]]zed now'],
    ['by [[^Quay]] now', 'by zed[[Quay]] now'],
    ['by [[Sea|Quay^]] now', 'by [[Sea|Quay]]zed now'],
    ['by [[Sea|^Quay]] now', 'by zed[[Sea|Quay]] now'],
    ['[[Sea|Quay^]]', '[[Sea|Quay]]zed'],
    // and inside it stays inside
    [`by ${A}Qu^ay</a> now`, `by ${A}Quzeday</a> now`],
    ['by [[Sea|Qu^ay]] now', 'by [[Sea|Quzeday]] now'],
  ];
  for (const [where, put] of PLACES) {
    for (const [how, write] of [['typed', async (at, text) => type(at, text)], ['composed', (at, text) => composeThrough(at, ['z', 'ze', text])]] as [string, (at: Pick<HtmlEditor, 'view'>, text: string) => Promise<void>][]) {
      it(`${how} in ${where}`, async () => {
        for (const [line, gives] of LINES) {
          const { editor, at, words } = put(line.replace('^', ''));
          const caret = line.indexOf('^') + (at === editor ? 3 : 0);
          select(at, caret);
          await write(at, 'zed');
          expect(words()).toBe(gives);
          editor.run('undo');
          expect(words()).toBe(line.replace('^', ''));
          editor.destroy();
        }
      });
    }
  }

  it('and a word composed over a link in a cell goes on after it', async () => {
    for (const [line, gives] of [['by [[Sea|Quay]] now', 'by [[Sea|Quay]]s now'], [`by ${A}Quay</a> now`, `by ${A}Quay</a>s now`]] as const) {
      const editor = within(line);
      const from = line.indexOf('Quay');
      await composeThrough(inCell(editor), ['Quay', 'Quays'], [from, from + 4]);
      expect(editor.getDoc()).toBe(note(gives));
    }
  });
});

/** The links a cell shows: their words, where they lead, and whether that is missing. */
const linksIn = (cell: Element) => [...cell.querySelectorAll('.hne-link')].map((el) => ({
  words: el.textContent, name: el.getAttribute('data-name'), href: el.getAttribute('data-href'), missing: el.classList.contains('hne-link-missing'),
}));

describe('a typed link in a cell', () => {
  // the words of the cell, what is read in it, and its links
  const CELLS: [string, string, ReturnType<typeof linksIn>][] = [
    ['by [[Keeper]] now', 'by Keeper now', [{ words: 'Keeper', name: 'Keeper', href: null, missing: false }]],
    ['by [[Nobody]] now', 'by Nobody now', [{ words: 'Nobody', name: 'Nobody', href: null, missing: true }]],
    ['by [[Keeper|her]] now', 'by her now', [{ words: 'her', name: 'Keeper', href: null, missing: false }]],
    ['by [[Nobody|a | b]]', 'by a | b', [{ words: 'a | b', name: 'Nobody', href: null, missing: true }]],
    ['[[Keeper#Life]]', 'Keeper#Life', [{ words: 'Keeper#Life', name: 'Keeper', href: null, missing: false }]],
    ['[[Salt &amp; Road]] <b>[[Nobody|<i>old</i> one]]</b>', 'Salt & Road old one', [
      { words: 'Salt & Road', name: 'Salt & Road', href: null, missing: false }, { words: 'old one', name: 'Nobody', href: null, missing: true }]],
    [`${A}her</a> and [[Keeper]]`, 'her and Keeper', [
      { words: 'her', name: null, href: 'keeper.html', missing: false }, { words: 'Keeper', name: 'Keeper', href: null, missing: false }]],
    ['a | b, <code>[[Keeper]]</code> and [[', 'a | b, [[Keeper]] and [[', []],
  ];
  for (const [cell, read, links] of CELLS) {
    it(`looks the same with the caret in it and without: ${cell}`, () => {
      const editor = mount(note(cell));
      const el = tableCell(editor, 0, 0);
      const same = () => {
        expect(linksIn(tableCell(editor, 0, 0))).toEqual(links);
        expect(tableCell(editor, 0, 0).textContent!.replace(/[\u200b\ufeff]/g, '')).toBe(read);
      };
      same();
      enter(editor);
      expect(cellWithCaret(editor)).toBe(el);
      same();
      enter(editor, 1);
      expect(cellWithCaret(editor)).toBe(tableCell(editor, 0, 1));
      same();
      expect(editor.getDoc()).toBe(note(cell));
    });
  }

  it('is drawn as its brackets are finished, and after another hand writes it', () => {
    const editor = within('by ');
    select(inCell(editor), 3);
    type(inCell(editor), '[[Nobody|her]]');
    expect(editor.getDoc()).toBe(note('by [[Nobody|her]]'));
    expect(linksIn(tableCell(editor, 0, 0))).toEqual([{ words: 'her', name: 'Nobody', href: null, missing: true }]);
    editor.update(editor.getDoc().replace('>on<', '>on [[Nobody]]<'));
    expect(linksIn(tableCell(editor, 0, 1))).toEqual([{ words: 'Nobody', name: 'Nobody', href: null, missing: true }]);
  });

  it('is drawn where the cell holds blocks, and in a table inside a list', () => {
    const editor = mount('<body>\n<ul><li>x<table><tr><td><p>by [[Keeper]]</p><ul><li>[[Nobody|her]]</li></ul></td><td>on</td></tr></table></li></ul>\n</body>');
    expect(linksIn(tableCell(editor, 0, 0)).map((l) => [l.words, l.name, l.missing])).toEqual([['Keeper', 'Keeper', false], ['her', 'Nobody', true]]);
  });

  /** A host that keeps what it is asked to open. */
  function opening() {
    const asked: unknown[] = [];
    const push = (kind: string) => (to: string, newTab: boolean) => { asked.push([kind, to, newTab]); };
    return { asked, host: { ...host, openName: push('name'), openLink: push('link') } };
  }
  const click = (el: Element, init: MouseEventInit = {}): void => {
    pressOn(el, init);
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init }));
  };

  it('is opened by a press, wherever the caret is', () => {
    const { asked, host: to } = opening();
    const editor = mount(note(`by [[Keeper|her]], ${A}him</a>`), { host: to });
    const links = () => tableCell(editor, 0, 0).querySelectorAll('.hne-link');
    click(links()[1]!, { ctrlKey: true });
    expect(cellWithCaret(editor)).toBe(null);
    click(links()[0]!);
    expect(cellWithCaret(editor)).toBe(tableCell(editor, 0, 0));
    expect(asked.splice(0)).toEqual([['link', 'keeper.html', true], ['name', 'Keeper', false]]);
    click(links()[0]!);
    expect(asked).toEqual([['name', 'Keeper', false]]);
    click(tableCell(editor, 0, 1));
    expect(asked.length).toBe(1);
  });

  it('is opened by Ctrl+Enter, in a cell that is typed into and in one that is only read', () => {
    const { asked, host: to } = opening();
    const editor = within('by [[Keeper|her]]', { host: to });
    select(inCell(editor), 'by [[Keeper|h'.length);
    press(inCell(editor), 'Enter', { ctrlKey: true });
    expect(asked.splice(0)).toEqual([['name', 'Keeper', false]]);
    const read = mount(note('<p>by [[Nobody]]</p>'), { host: to });
    enter(read);
    expect(cellWithCaret(read)!.classList.contains('hne-cell-read')).toBe(true);
    tableCell(read, 0, 0).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(asked).toEqual([['name', 'Nobody', false]]);
  });
});

describe('a link that starts the text below a table', () => {
  const below = (line: string): string => note('by').replace('Below.', line);
  const at = (editor: HtmlEditor, text: string): number => editor.getDoc().indexOf(text);

  it('has its bracket taken back by a Backspace, and only then does one go into the table', () => {
    const editor = mount(below('[Sea]] now'));
    select(editor, at(editor, 'Sea'));
    type(editor, '[');
    expect(editor.getDoc()).toBe(below('[[Sea]] now'));
    press(editor, 'Backspace');
    expect(editor.getDoc()).toBe(below('[Sea]] now'));
    expect(cellWithCaret(editor)).toBe(null);
    press(editor, 'Backspace');
    press(editor, 'Backspace');
    expect(editor.getDoc()).toBe(below('Sea]] now'));
    expect(cellWithCaret(editor)).toBe(tableCell(editor, 0, 1));
  });

  it('is composed over with the caret still in front of it', async () => {
    for (const [link, gives] of [['[[Sea|Quay]]', '[[Sea|Quai]]'], [`${A}Quay</a>`, `${A}Quai</a>`]] as const) {
      const editor = mount(below(`${link} now`));
      select(editor, at(editor, link));
      const from = at(editor, 'Quay');
      await composeThrough(editor, ['Quai'], [from, from + 4]);
      expect(editor.getDoc()).toBe(below(`${gives} now`));
      expect(cellWithCaret(editor)).toBe(null);
    }
  });
});

it('a word composed at a link in a cell is settled before a press takes the caret elsewhere', async () => {
  for (const go of [
    (editor: HtmlEditor) => enter(editor, 1),
    (editor: HtmlEditor) => pressOn(editor.view.contentDOM.querySelector('p, .hne-p')!),
  ]) {
    const line = 'by [[Sea|Quay]] now';
    const editor = within(line);
    const from = line.indexOf('Quay');
    const done = composeThrough(inCell(editor), ['Quays'], [from, from + 4]);
    // the browser has told of the end of it, and nothing has had time to follow
    expect(editor.getDoc()).toBe(note('by [[Sea|Quays]] now'));
    go(editor);
    await done;
    expect(editor.getDoc()).toBe(note('by [[Sea|Quay]]s now'));
  }
});

/**
 * What another hand did above and below goes in, and nothing at the caret is written: the words
 * being composed in the cell are not even spoken of, or the browser would end the composition.
 */
it('a change from outside leaves the word being composed in a cell to go on', async () => {
  const theirs = (doc: string) => doc.replace('Above.', 'Higher up.').replace('<tr><td>by', '<tr><td>x</td><td>y</td></tr>\n<tr><td>by').replace('>on<', '>off<').replace('Below.', 'Lower.');
  for (const [line, caret, gives] of [
    ['by [[Sea|Quay]] now', 'by [[Sea|Quay]]'.length, 'by [[Sea|Quay]]zed now'],
    [`by ${A}Quay</a> now`, `by ${A}Quay</a>`.length, `by ${A}Quay</a>zed now`],
    ['by now', 2, 'byzed now'],
  ] as const) {
    const editor = within(line);
    const { view } = inCell(editor);
    select({ view }, caret);
    const touched: string[] = [];
    await composeThrough({ view }, ['z', 'ze', 'zed'], undefined, (step) => {
      if (step !== 1) return;
      const doc = editor.getDoc();
      const { head } = editor.view.state.selection.main;
      const next = theirs(doc);
      const at = next.indexOf('<td>by') + head - doc.indexOf('<td>by');
      const was = [...view.contentDOM.childNodes];
      const { dispatch } = view;
      // told of its new name, with nothing for the browser to take the composition as over
      view.dispatch = ((...specs: TransactionSpec[]) => {
        for (const s of specs) if (s.changes || s.selection) touched.push(JSON.stringify([s.changes, s.selection]));
        view.update([view.state.update(...specs)]);
      }) as typeof dispatch;
      editor.update(next, { anchor: at, head: at });
      view.dispatch = dispatch;
      expect(editor.getDoc()).toBe(next);
      expect(inCell(editor).view).toBe(view);
      expect([...view.contentDOM.childNodes]).toEqual(was);
      expect(editor.view.state.selection.main.head).toBe(at);
    });
    expect(touched).toEqual([]);
    expect(editor.getDoc()).toBe(theirs(note(line)).replace(line, gives));
  }
});
