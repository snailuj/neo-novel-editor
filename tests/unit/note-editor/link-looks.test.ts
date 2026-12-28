// The four looks of a link: to a note with something in it, to one only started, to none yet, and to a page of the web.
import { describe, expect, it } from './kit.ts';
import { noteSigns } from '../../../src/hoard/marks/note-signs.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { cellWithCaret, inCell, select, tableCell } from './mount.ts';
import { hostOf, keys, offered, TOWN, write, type Known, type Town, type Written } from './link-draft.ts';

const NOTES: Known[] = [...TOWN.map((note) => ({ ...note })), { title: 'Ferry Tolls', aliases: ['the tolls'], started: true }];
const town = (): Town => ({ notes: structuredClone(NOTES), told: [], opened: [], asked: 0 });
const open = (doc: string): Written & { town: Town } => {
  const there = town();
  return { ...write(doc, { host: hostOf(there), extensions: [noteSigns('Harbour', () => {})] }), town: there };
};

const LOOK = ['started', 'missing', 'web'];

/** The links drawn in a box: their words, their looks, and what is said of them to a reader and to a pointer. */
const linksIn = (box: Element) => [...box.querySelectorAll('.hne-link')].map((el) => ({
  words: el.textContent!.replace(/[\u200b\ufeff]/g, ''),
  look: LOOK.filter((name) => el.classList.contains(`hne-link-${name}`)).join(' '),
  heard: el.getAttribute('aria-description'), tooltip: el.getAttribute('title'), role: el.getAttribute('role'),
}));

const LINKS: [link: string, words: string, look: string, said: string | null][] = [
  ['<a href="Keeper.html">her lamp</a>', 'her lamp', '', null],
  ['<a href="Keeper.html#dawn">at dawn</a>', 'at dawn', '', null],
  ['[[Keeper]]', 'Keeper', '', null],
  ['<a href="Ferry%20Tolls.html">ferry tolls</a>', 'ferry tolls', 'started', 'only started'],
  ['<a href="Ferry%20Tolls.html#dawn">dawn tolls</a>', 'dawn tolls', 'started', 'only started'],
  ['[[the tolls]]', 'the tolls', 'started', 'only started'],
  ['<a href="Night%20Ferry.html">the night boat</a>', 'the night boat', 'missing', 'no note yet'],
  ['[[Night Ferry|it]]', 'it', 'missing', 'no note yet'],
  ['<a href="https://example.com/">tide tables</a>', 'tide tables', 'web', 'web page'],
  ['<a href="HTTP://example.com/">older tables</a>', 'older tables', 'web', 'web page'],
  // these lead to no note and to no page of the web
  ['<a href="mailto:kay@example.com">write to her</a>', 'write to her', '', null],
  ['<a href="#dawn">below</a>', 'below', '', null],
];

describe('a link looks like what it leads to, and says so to a reader and to a pointer, wherever it stands', () => {
  const PLACES: [string, (link: string) => string][] = [
    ['in the text', (link) => `<p>See ${link} now.</p>`],
    ['in bold', (link) => `<p>See <b>${link}</b> now.</p>`],
    ['in a table', (link) => `<table><tr><td>${link}</td><td>two</td></tr></table>`],
    ['in the heading row of a table', (link) => `<table><tr><th>${link}</th></tr><tr><td>two</td></tr></table>`],
    ['in a block shown whole', (link) => `<p>one</p>\n<div>See ${link} now.</div>`],
  ];
  for (const [where, put] of PLACES) {
    it(where, () => {
      for (const [link, words, look, said] of LINKS) {
        const { editor } = open(put(link));
        // the page draws a typed link of a block with its signs
        const shown = where.endsWith('whole') && link.startsWith('[[') ? link : words;
        expect(linksIn(editor.view.contentDOM)).toEqual([{ words: shown, look, heard: said, tooltip: said, role: 'link' }]);
        editor.destroy();
      }
    });
  }

  it('in the cell with the caret', () => {
    for (const [link, words, look, said] of LINKS) {
      const doc = `<table><tr><td>one ${link}</td></tr></table>`;
      const { editor } = open(doc);
      select(editor, doc.indexOf('one'));
      expect(cellWithCaret(editor)).toBe(tableCell(editor, 0, 0));
      expect(linksIn(inCell(editor).view.dom)).toEqual([{ words, look, heard: said, tooltip: said, role: 'link' }]);
      editor.destroy();
    }
  });

  it('and one that leads where no press may follow says nothing', () => {
    const { editor } = open('<table><tr><td><a href="javascript:x()">none</a></td></tr></table>');
    expect(linksIn(editor.view.contentDOM)).toEqual([{ words: 'none', look: '', heard: null, tooltip: null, role: null }]);
  });

  it("over what the note itself has to say on a pointer", () => {
    const { editor } = open('<div><a href="Night%20Ferry.html" title="soon">one</a> <a href="Keeper.html" title="Kay">two</a></div>');
    expect(linksIn(editor.view.contentDOM).map((l) => l.tooltip)).toEqual(['no note yet', 'Kay']);
  });
});

describe('a note that is filled in or emptied changes the look of the links to it, and no letter', () => {
  for (const [where, doc] of [['in the text', '<p>[[Keeper]]</p>'], ['in a table', '<table><tr><td>[[Keeper]]</td></tr></table>']] as const) {
    it(where, () => {
      const { editor, town: there } = open(doc);
      const look = () => linksIn(editor.view.contentDOM).map((l) => l.look);
      expect(look()).toEqual(['']);
      const keeper = there.notes.find((n) => n.title === 'Keeper')!;
      keeper.started = true;
      editor.notesChanged();
      expect(look()).toEqual(['started']);
      delete keeper.started;
      editor.notesChanged();
      expect(look()).toEqual(['']);
      expect(editor.getDoc()).toBe(doc);
    });
  }
});

/** What each arrow drawn in a box stands after, past the signs of a suggestion, which are hidden. */
const arrowsIn = (box: Element) => [...box.querySelectorAll('.hne-link-arrow')].map((el) => {
  const shown = el.cloneNode(true) as Element;
  for (const sign of shown.querySelectorAll('.hoard-typed-sign')) sign.remove();
  return shown.textContent!.replace(/[\u200b\ufeff]/g, '');
});

describe('a link to a page of the web has one arrow, right after the last thing it shows', () => {
  const web = (words: string) => `<a href="https://example.com/">${words}</a>`;
  const CASES: [string, string[]][] = [
    [web('tide tables'), ['tide tables']],
    [web('tide<br>tables'), ['tables']],
    [web('the <b>tide</b> tables'), ['tables']],
    [web('the tide <b>tables</b>'), ['tables']],
    [web('tide tables '), ['tables']],
    [web('tide <b>tables </b><br>'), ['tables']],
    [web('one') + web('two'), ['one', 'two']],
    [web('tide &amp;'), ['&']],
    [web('the <code>tide</code>'), ['tide']],
    [web('the {++tide++} tables'), ['tables']],
    [web('the {++tide++}'), ['tide']],
    [web('the {~~tide~>ebb~~}'), ['ebb']],
    ['<a href="Keeper.html">Keeper</a> [[Ferry Tolls]] [[Nobody]] <a href="mailto:kay@example.com">Kay</a>', []],
    [web(''), []],
  ];
  const PLACES: [string, (words: string) => string, (editor: HtmlEditor) => Element][] = [
    ['in the text', (words) => `<p>see ${words} now</p>`, (editor) => editor.view.contentDOM],
    ['in a table at rest', (words) => `<table><tr><td>see ${words} now</td><td></td></tr></table>`, (editor) => tableCell(editor, 0, 0)],
    ['in the cell with the caret', (words) => `<table><tr><td>see ${words} now</td></tr></table>`, (editor) => {
      select(editor, editor.getDoc().indexOf('see'));
      return inCell(editor).view.dom;
    }],
  ];
  for (const [where, put, box] of PLACES) {
    it(where, () => {
      for (const [link, after] of CASES) {
        const { editor } = open(put(link));
        const arrows = arrowsIn(box(editor));
        for (const code of box(editor).querySelectorAll('code, .hne-code')) expect(code.querySelector('.hne-link-arrow')).toBeNull();
        expect([link, arrows.length, ...arrows.map((words, i) => words.endsWith(after[i]!.at(-1)!) && words === words.trimEnd())]).toEqual([link, after.length, ...after.map(() => true)]);
        editor.destroy();
      }
    });
  }
});

describe('a note only started says so where a link is chosen and where one leads', () => {
  it('in the list, and one with something in it does not', () => {
    const { editor } = open('<p>by </p>');
    select(editor, 6);
    keys(editor, '[[');
    const rows = [...editor.view.dom.ownerDocument.querySelectorAll('.hne-chooser .hne-row')].map((el) => el.querySelector('.hne-row-detail')!.textContent);
    expect(offered(editor).map((title, i) => [title.replace('*', ''), rows[i]])).toEqual(NOTES.map(({ title, started }) => [title, started ? 'wiki, only started' : 'wiki']));
  });

  it('and in the strip under a finished link', () => {
    for (const [link, says] of [['[[Ferry Tolls]]', 'Leads to Ferry Tolls, wiki, only started'], ['[[Keeper]]', 'Leads to Keeper, wiki']] as const) {
      const { editor } = open(`<p>by ${link}</p>`);
      select(editor, 9);
      expect(editor.view.dom.ownerDocument.querySelector('.hne-link-strip .hne-strip-lead')!.textContent).toBe(says);
      editor.destroy();
    }
  });
});

it('a name that finds no note is not said to have none until the notes are known by all their names', () => {
  const there = town();
  let known = false;
  const { editor } = write('<p>by [[Night Ferry]] and <a href="Gone.html">gone</a></p>', { host: { ...hostOf(there), namesKnown: () => known }, extensions: [noteSigns('Harbour', () => {})] });
  select(editor, 9);
  const lead = () => editor.view.dom.ownerDocument.querySelector('.hne-link-strip .hne-strip-lead')!.textContent;
  // an address needs no name
  expect([linksIn(editor.view.contentDOM).map((l) => l.look), lead()]).toEqual([['', 'missing'], 'Leads to Night Ferry']);
  known = true;
  editor.notesChanged();
  expect([linksIn(editor.view.contentDOM).map((l) => l.look), lead()]).toEqual([['missing', 'missing'], 'Leads to Night Ferry, no note yet']);
});
