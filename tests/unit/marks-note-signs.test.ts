// The suggestions typed in a note, in its editor (marks/note-signs.ts). Rules, each for every
// place the caret can stand and every stretch it can select:
// - an edit leaves each suggestion one that can be settled, or takes it out signs and all;
// - each press of an arrow passes one letter the writer sees, and the caret stands in no sign;
// - no edit changes a heading that is not shown because it only says the page's title.
import { afterEach, describe, expect, it } from './note-editor/kit.ts';
import { EditorView } from '@codemirror/view';
import { copy, mount, paste, press, select, type } from './note-editor/mount.ts';
import { noteSigns, shownField } from '../../src/hoard/marks/note-signs.ts';
import { typedMarks } from '../../src/librarian/typed-marks.ts';
import { defects } from '../../src/note-editor/balance.ts';

afterEach(() => { document.body.textContent = ''; });

const BY = 'author="Quill" ripple="rp_1"';
const note = (body: string, title = 'Harbour') => `<!doctype html>\n<title>${title}</title>\n<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;
const NOTE = note(`<p>The {${BY}~~timber~>stone <em>red</em>~~} wall.{${BY}++ It leans.++}</p>
<p>{${BY}++The bell.++}</p>
<ul>
<li>A {${BY}--wet --}rope {${BY}==here==}{${BY}&gt;&gt;Why?&lt;&lt;}.</li>
</ul>`);

function open(doc = NOTE, title = 'Harbour') {
  const told: string[] = [];
  const editor = mount(doc, { extensions: [noteSigns(title, (why) => told.push(why))] });
  return { editor, told, caret: () => editor.view.state.selection.main.head };
}
type Opened = ReturnType<typeof open>;

/** The note without its suggestions: any sign left in it belongs to none. */
const strays = (doc: string) => typedMarks(doc).reduceRight((text, m) => text.slice(0, m.start) + text.slice(m.end), doc).match(/author=|ripple=|[+~=-]{2}|\{|\}|&gt;&gt;|&lt;&lt;/g) ?? [];

/** The suggestions' words as drawn on each line, a link or bold inside one or not. */
const drawn = (editor: Opened['editor']): string[] => [...editor.view.contentDOM.querySelectorAll('.cm-line')].flatMap((line) => {
  const out: { of: string; text: string }[] = [];
  const texts = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const of = node.parentElement!.closest('.hoard-typed')?.tagName ?? '';
    if (out.at(-1)?.of === of) out.at(-1)!.text += node.textContent;
    else out.push({ of, text: node.textContent ?? '' });
  }
  return out.flatMap(({ of, text }) => (of ? [`${of} ${text}`] : []));
});

/** Letters typed as the browser hands them over, a selection and all. */
function typeOver({ editor: { view } }: Opened, text: string) {
  const { from, to } = view.state.selection.main;
  if (!view.state.facet(EditorView.inputHandler).some((handle) => handle(view, from, to, text, () => view.state.update({})))) {
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent: 'input.type' });
  }
}

/** Each place the caret comes to from the note's first letter to its last. */
function stops({ editor, caret }: Opened): number[] {
  const seen = [caret()];
  for (;;) {
    press(editor, 'ArrowRight');
    if (caret() === seen.at(-1)) return seen;
    seen.push(caret());
  }
}

describe('a note with suggestions typed in it', () => {
  it('starts with none of its signs astray, and shows words and no signs', () => {
    expect(strays(NOTE)).toEqual([]);
    expect(typedMarks(NOTE)).toHaveLength(6);
    const { editor } = open();
    const lines = [...editor.view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent);
    expect(lines).toEqual(['The timberstone red wall. It leans.', 'The bell.', 'A wet rope hereWhy?.']);
    expect(drawn(editor)).toEqual(['DEL timber', 'INS stone red', 'INS  It leans.', 'INS The bell.', 'DEL wet ', 'MARK here', 'SPAN Why?']);
    expect(editor.view.contentDOM.querySelectorAll('.hoard-typed-added')).toHaveLength(1);
  });

  it('is passed one letter a press each way, a line end being one, and the caret stands in no sign', () => {
    const opened = open();
    const right = stops(opened);
    // every letter shown, and each of the three lines' own first place
    const letters = 'The timberstone red wall. It leans.'.length + 'The bell.'.length + 'A wet rope hereWhy?.'.length;
    expect(right).toHaveLength(letters + 3);
    const left = [opened.caret()];
    for (let i = 1; i < letters + 3; i++) {
      press(opened.editor, 'ArrowLeft');
      left.push(opened.caret());
    }
    expect(new Set(left).size).toBe(letters + 3);
    press(opened.editor, 'ArrowLeft');
    expect(opened.caret()).toBe(left.at(-1));
    const { signs } = opened.editor.view.state.field(shownField);
    expect(signs.length).toBeGreaterThan(11);
    for (const pos of [...right, ...left]) expect(signs.filter((s) => s.from < pos && pos < s.to)).toEqual([]);
  });

  const KEYS: [string, KeyboardEventInit?][] = [['Backspace'], ['Delete'], ['Backspace', { ctrlKey: true }], ['Delete', { ctrlKey: true }], ['Enter']];
  const EDITS = [...KEYS.map(([key, mods]) => [`${mods ? 'Ctrl+' : ''}${key}`, ({ editor }: Opened) => press(editor, key, mods)] as const),
    ['a letter', (opened: Opened) => typeOver(opened, 'x')] as const, ['Ctrl+B and a letter', (opened: Opened) => { press(opened.editor, 'b', { ctrlKey: true }); typeOver(opened, 'x'); }] as const,
    ['Ctrl+X', ({ editor }: Opened) => { copy(editor, 'cut'); }] as const, ['two paragraphs pasted', ({ editor }: Opened) => paste(editor, { text: 'One\n\nTwo' })] as const];
  const HEAD = NOTE.slice(0, NOTE.indexOf('<p>'));
  for (const [name, edit] of EDITS) {
    it(`${name}, at every place and over every stretch, leaves each suggestion whole or gone`, () => {
      const places = stops(open());
      let changed = 0;
      for (const [i, from] of places.entries()) {
        for (const to of [from, ...places.slice(i + 1).filter((_, n) => n % 11 === 0)]) {
          const opened = open();
          select(opened.editor, from, to);
          edit(opened);
          const doc = opened.editor.getDoc();
          const where = `${name} over ${JSON.stringify(NOTE.slice(from, to))} at ${from}`;
          expect(strays(doc), where).toEqual([]);
          expect(defects(doc), where).toBe(defects(NOTE));
          expect(doc.startsWith(HEAD), where).toBe(true);
          if (doc !== NOTE) changed++;
          // one letter goes for one press, wherever the signs are
          if (from === to && /^(?:Backspace|Delete)$/.test(name)) {
            const words = (html: string) => typedMarks(html).length * 1000 + html.replace(/<[^>]*>|\{author="Quill" ripple="rp_1"|&\w+;/g, '').replace(/[+~=>{}-]{2,}/g, '').length;
            expect(words(NOTE) - words(doc), where).toBeLessThan(1100);
          }
          opened.editor.destroy();
          document.body.textContent = '';
        }
      }
      expect(changed).toBeGreaterThan(places.length);
    });
  }

  it('says why when a new paragraph would cut a suggestion in two, and leaves the note as it was', () => {
    const opened = open();
    const at = NOTE.indexOf('bell');
    select(opened.editor, at);
    press(opened.editor, 'Enter');
    expect(opened.editor.getDoc()).toBe(NOTE);
    expect(opened.told).toEqual(['split']);
    // right after it, and in words that are in none, it is made
    select(opened.editor, NOTE.indexOf('</p>', at));
    press(opened.editor, 'Enter');
    expect(opened.editor.getDoc()).not.toBe(NOTE);
    expect(opened.told).toEqual(['split']);
  });

  it('is undone to the letter', () => {
    const opened = open();
    select(opened.editor, NOTE.indexOf('The bell'), NOTE.indexOf('++}</p>\n<ul>'));
    press(opened.editor, 'Backspace');
    expect(typedMarks(opened.editor.getDoc())).toHaveLength(5);
    press(opened.editor, 'z', { ctrlKey: true });
    expect(opened.editor.getDoc()).toBe(NOTE);
    expect(opened.editor.view.contentDOM.querySelectorAll('.hoard-typed-added')).toHaveLength(1);
  });
});

describe('what is typed', () => {
  it('is drawn as a suggestion from the letter that ends it, and as text again without', () => {
    const doc = note('<p>One.</p>');
    const { editor } = open(doc);
    select(editor, doc.indexOf('</p>'));
    type(editor, ' {++Two.++');
    expect(editor.view.contentDOM.querySelectorAll('ins')).toHaveLength(0);
    type(editor, '}');
    expect(drawn(editor)).toEqual(['INS Two.']);
    editor.setMode('source');
    expect(editor.view.contentDOM.querySelectorAll('ins')).toHaveLength(0);
    expect(editor.view.contentDOM.textContent).toContain('{++Two.++}');
    editor.setMode('live');
    expect(editor.view.contentDOM.querySelector('ins')?.textContent).toBe('Two.');
  });

  it('in a suggestion is part of it, letter by letter, and what is drawn is what a fresh reading draws', () => {
    const { editor } = open();
    select(editor, NOTE.indexOf(' It leans.') + 3);
    type(editor, ' really');
    expect(drawn(editor)[2]).toBe('INS  It really leans.');
    const { marks, signs, first } = editor.view.state.field(shownField);
    const again = open(editor.getDoc()).editor.view.state.field(shownField);
    expect({ marks, signs, first }).toEqual({ marks: again.marks, signs: again.signs, first: again.first });
  });

  it('as a link by name can be followed by its name', () => {
    const doc = note('<p>See [[Old Wall|the wall]] now.</p>');
    const { editor } = open(doc);
    expect([...editor.view.contentDOM.querySelectorAll('[data-href]')].map((a) => [a.textContent, a.getAttribute('data-href')])).toEqual([['[[Old Wall|the wall]]', '[[Old Wall]]']]);
  });
});

describe('the note\'s own first heading', () => {
  const lines = ({ editor }: Opened) => [...editor.view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent);

  it('is not shown where it only says the title, and the caret starts after it', () => {
    const doc = note('<p>One.</p>', 'Salt &amp; Tar');
    const opened = open(doc, 'Salt & Tar');
    expect(lines(opened)).toEqual(['One.']);
    expect(opened.caret()).toBe(doc.indexOf('One.'));
    // nothing the caret or a key does there reaches it
    press(opened.editor, 'ArrowLeft');
    press(opened.editor, 'Backspace');
    press(opened.editor, 'a', { ctrlKey: true });
    press(opened.editor, 'Backspace');
    const head = doc.slice(0, doc.indexOf('One.'));
    expect(opened.editor.getDoc().trimEnd()).toBe(`${head}</p></body>`);
    type(opened.editor, 'Two');
    expect(opened.editor.getDoc().trimEnd()).toBe(`${head}Two</p></body>`);
    expect(lines(opened)).toEqual(['Two']);
  });

  it('is shown where it says something else, is all the note has, or in the raw HTML', () => {
    expect(lines(open(note('<p>One.</p>'), 'Quay'))).toEqual(['Harbour', 'One.']);
    expect(lines(open(note('')))).toEqual(['Harbour']);
    const opened = open(note('<p>One.</p>'));
    opened.editor.setMode('source');
    expect(lines(opened)).toContain('<h1>Harbour</h1>');
  });

  it('does not go while the writer types it, though it comes to say the title', () => {
    const doc = note('<p>One.</p>', 'Harbou');
    const opened = open(doc);
    select(opened.editor, doc.indexOf('</h1>'));
    type(opened.editor, 'r');
    expect(lines(opened)).toEqual(['Harbour', 'One.']);
  });
});

// The phone shows a note only to read until its writer presses Edit.
describe('a note shown only to read', () => {
  it('draws its suggestions, takes no caret and no edit, and is typed in once it may be', () => {
    const [free, read] = [open(), { editor: mount(NOTE, { readOnly: true, extensions: [noteSigns('Harbour', () => {})] }) }];
    expect(drawn(read.editor)).toEqual(drawn(free.editor));
    expect(read.editor.view.contentDOM.getAttribute('contenteditable')).toBe('false');
    select(read.editor, NOTE.indexOf('The bell'), NOTE.indexOf(' wall'));
    for (const key of ['Backspace', 'Delete', 'Enter']) press(read.editor, key);
    paste(read.editor, { text: 'New.' });
    expect(read.editor.getDoc()).toBe(NOTE);
    read.editor.setReadOnly(false);
    select(read.editor, NOTE.indexOf('The bell'));
    type(read.editor, 'X');
    expect(read.editor.getDoc()).toBe(NOTE.replace('The bell', 'XThe bell'));
  });
});
