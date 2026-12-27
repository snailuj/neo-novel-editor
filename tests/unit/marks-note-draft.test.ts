// A link half typed (note-editor/draft.ts) beside or in a suggestion (marks/note-signs.ts).
// Rules, for every place the caret can stand and every stretch it can select, in the text and
// in a table's cell:
// - what the file would have at any moment has each suggestion whole, or gone, and none of the
//   writer's words lost, but those a key takes out;
// - leaving the link makes the note exactly that, so nothing is saved that the writer never sees;
// - undo takes the link back, and the note is what it was.
import { afterEach, describe, expect, it } from './note-editor/kit.ts';
import { keys, atCaret, write, type Written } from './note-editor/link-draft.ts';
import { press, select } from './note-editor/mount.ts';
import { noteSigns, shownField } from '../../src/hoard/marks/note-signs.ts';
import { settleTyped, typedMarks } from '../../src/librarian/typed-marks.ts';
import { draftField } from '../../src/note-editor/draft.ts';
import { leaveDraft } from '../../src/note-editor/leaving.ts';

afterEach(() => { document.body.textContent = ''; });

const BY = 'author="Quill" ripple="rp_1"';
const LINE = `A {${BY}~~wet~>dry <em>red</em>~~} rope {${BY}==here==}{${BY}&gt;&gt;Why?&lt;&lt;}, <b>so{${BY}++ be++}</b> {${BY}--it--}.`;
const PLACES = {
  'in the text': `<body>\n<p>${LINE}</p>\n<p>End.</p>\n</body>`,
  'in a cell': `<body>\n<table><tr><td>one</td><td>${LINE}</td></tr></table>\n<p>End.</p>\n</body>`,
  'on the first line under a heading not shown': `<body>\n<h1>Harbour</h1>\n<p>${LINE}</p>\n<p>End.</p>\n</body>`,
};

const strays = (doc: string) => typedMarks(doc).reduceRight((text, m) => text.slice(0, m.start) + text.slice(m.end), doc).match(/author=|\{|\}|&gt;&gt;|&lt;&lt;|~~/g) ?? [];
const stuck = (doc: string) => typedMarks(doc).filter((m) => (['accept', 'decline'] as const).some((verdict) => 'why' in settleTyped(doc, m, verdict))).map((m) => m.raw);
const letters = (doc: string) => doc.replace(/<[^>]*>|author="Quill" ripple="rp_1"|&[gl]t;/g, '').replace(/[^A-Za-z.,?]+/g, '');
const holds = (doc: string, was: string) => { let at = 0; for (const c of doc) if (c === was[at]) at += 1; return at === was.length; };

function open(doc: string): Written & { refused: string[] } {
  const refused: string[] = [];
  return { ...write(doc, { extensions: [noteSigns('Harbour', (why) => refused.push(why))] }), refused };
}

/** Each place an arrow brings the caret to, in the line of the suggestions. */
function placesIn(doc: string): number[] {
  const { editor } = open(doc);
  select(editor, doc.indexOf('A {'));
  const places = new Set<number>();
  for (let i = 0; i < 60; i++) {
    const { head } = editor.view.state.selection.main;
    if (head > doc.indexOf(LINE) + LINE.length) break;
    places.add(head);
    press(atCaret(editor), 'ArrowRight');
  }
  const { signs } = editor.view.state.field(shownField);
  return [...new Set([...places, ...signs.flatMap((s) => [s.from, s.to])])].sort((a, b) => a - b);
}

/** Tells what is wrong with the note as its file would have it, and with leaving the link then. */
function wrong({ editor }: Written, was: string): string[] {
  const file = editor.getSettled();
  const out = [
    ...strays(file).map((sign) => `astray ${sign}`), ...stuck(file).map((raw) => `stuck ${raw}`),
    ...(holds(letters(file), letters(was)) ? [] : ['words lost']),
  ];
  leaveDraft(editor.view);
  if (editor.view.state.field(draftField)) out.push('not left');
  if (editor.getDoc() !== file) out.push(`left as ${editor.getDoc()} and not ${file}`);
  return out;
}

const AT_CARET = ['[keep', '[keep|', '[keep|the man', '[zzz|new', '[[keep', '[keep<Enter>', '[keep|the man<Enter>', '[zzz<Enter>', '[keep<Escape>', '<Mod-k>'];
const OVER = ['[', '[keep', '[keep|', '[keep|x', '<Mod-k>zzz', '[keep<Enter>', '[zzz<Enter>', '[keep<Escape>', '[<Backspace>'];

for (const [where, doc] of Object.entries(PLACES)) {
  describe(where, () => {
    it('starts sound', () => {
      expect([...strays(doc), ...stuck(doc)]).toEqual([]);
      expect(typedMarks(doc)).toHaveLength(5);
      expect(placesIn(doc).length).toBeGreaterThan(30);
    });
    it('a link over a part of a suggestion is not begun, and what is typed on goes in place of nothing', () => {
      for (const start of ['[', '<Mod-k>']) {
        const { editor, refused } = open(doc);
        select(editor, doc.indexOf('A {'), doc.indexOf('ry <em>'));
        keys(editor, `${start}keep`);
        expect(refused).toEqual(['format']);
        expect(editor.getDoc()).toBe(doc.replace('dry', 'dkeepry'));
      }
    });
    const places = placesIn(doc);
    // each way of typing one has its own share of them
    const stretches = places.flatMap((a, i) => places.slice(i + 1).map((b) => [a, b] as const));
    const tries = [...AT_CARET.map((typed, nth) => [typed, places.filter((_, i) => i % 2 === nth % 2).map((p) => [p, p] as const)] as const),
      ...OVER.map((typed, nth) => [`over words: ${typed}`, stretches.filter((_, i) => i % (2 * OVER.length) === nth)] as const)];
    for (const [name, spans] of tries) {
      it(name, () => {
        const bad: string[] = [];
        let drafts = 0;
        for (const [from, to] of spans) {
          const at = open(doc);
          select(at.editor, from, to);
          keys(at.editor, name.replace('over words: ', ''));
          drafts += Number(!!at.editor.view.state.field(draftField));
          // where no link was begun a Backspace is one like any other
          const problems = wrong(at, doc).filter((what) => !(what === 'words lost' && at.refused.length && name.includes('<Backspace>')));
          for (let i = 0; i < 6 && at.editor.getDoc() !== doc; i++) press(at.editor, 'z', { ctrlKey: true });
          if (at.editor.getDoc() !== doc) problems.push(`undone to ${at.editor.getDoc()}`);
          if (problems.length) bad.push(`${doc.slice(0, from)}^${doc.slice(from, to)}^${doc.slice(to)}: ${problems.join('; ')}`);
          at.editor.destroy();
        }
        expect(bad.slice(0, 4), `${bad.length} of ${spans.length}`).toEqual([]);
        if (!/<(?:Enter|Escape|Backspace)>/.test(name)) expect(drafts).toBeGreaterThanOrEqual(5);
      });
    }
  });
}
