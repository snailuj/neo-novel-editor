// The suggestions typed in a note, in its editor (marks/note-signs.ts). Rules, each for every
// place the caret can stand and every stretch it can select:
// - an edit leaves each suggestion one that can be settled, or takes it out signs and all;
// - each press of an arrow passes one letter the writer sees, and the caret stands in no sign;
// - no edit changes a heading that is not shown because it only says the page's title.
import { afterEach, describe, expect, it } from './note-editor/kit.ts';
import { EditorView } from '@codemirror/view';
import { copy, mount, paste, press, select, type } from './note-editor/mount.ts';
import { cellEditors } from '../../src/note-editor/cell-state.ts';
import { noteSigns, shownField } from '../../src/hoard/marks/note-signs.ts';
import { settleTyped, typedMarks } from '../../src/librarian/typed-marks.ts';
import { textOf } from '../../src/librarian/html-note.ts';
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

/** The words a piece of a note's source shows. */
const seenIn = (html: string) => html.replace(/<[^>]*>/g, '').replace(/\{author="Quill" ripple="rp_1"|&[gl]t;/g, '').replace(/[+~=>{}-]+/g, '');

/** The suggestions of a note that cannot be accepted, or cannot be declined. */
const stuck = (doc: string) => typedMarks(doc).filter((m) => (['accept', 'decline'] as const).some((verdict) => 'why' in settleTyped(doc, m, verdict))).map((m) => m.raw);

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

/** Each place the caret comes to from where it is, by one arrow. */
function stops({ editor, caret }: Opened, arrow = 'ArrowRight'): number[] {
  const seen = [caret()];
  for (;;) {
    press(editor, arrow);
    if (caret() === seen.at(-1)) return seen;
    seen.push(caret());
  }
}

/** Each place the caret can stand: by either arrow, and by a click on either side of a sign. */
function reached(doc = NOTE): number[] {
  const opened = open(doc);
  const { view } = opened.editor;
  const places = new Set([...stops(opened), ...stops(opened, 'ArrowLeft')]);
  for (const pos of view.state.field(shownField).signs.flatMap((s) => [s.from, s.to])) {
    select(opened.editor, pos);
    places.add(opened.caret());
  }
  return [...places].sort((a, b) => a - b);
}

type Typed = { view: EditorView };
/** The editor of the cell that holds a place. */
function inCell(doc: string, pos: number): Typed {
  const { editor } = open(doc);
  select(editor, pos);
  return { view: cellEditors.get(editor.view)! };
}
const shownIn = ({ view }: Typed) => [...view.contentDOM.querySelectorAll('.cm-line')].map((line) => line.textContent).join('\n');

/** Each place the caret can stand in one editor: by either arrow from its first letter or its last, and by a click on either side of a sign. */
function placesIn(start: () => Typed): number[] {
  const places = new Set<number>();
  const count = shownIn(start()).length;
  for (const [arrow, first] of [['ArrowRight', true], ['ArrowLeft', false]] as const) {
    const typed = start();
    const { view } = typed;
    if (!first) for (let i = 0; i < count; i++) press(typed, 'ArrowRight');
    for (let i = 0; i <= count; i++) {
      places.add(view.state.selection.main.head);
      if (i < count) press(typed, arrow);
    }
  }
  const { view } = start();
  for (const pos of view.state.field(shownField).signs.flatMap((s) => [s.from, s.to])) {
    view.dispatch({ selection: { anchor: pos } });
    places.add(view.state.selection.main.head);
  }
  return [...places];
}

/** What a key at a place does, where that is not to take the one letter beside it, a line end being one. */
function notOneLetter(typed: Typed, pos: number, key: string): string[] {
  const { view } = typed;
  const before = shownIn(typed);
  const source = view.state.sliceDoc();
  const off = seenIn(source.slice(0, pos).replace(/^[^]*<\/h1>\n/, '')).replace(/\n+/g, '\n').length;
  const taken = key === 'Backspace' ? off - 1 : off;
  view.dispatch({ selection: { anchor: pos } });
  press(typed, key);
  const got = shownIn(typed);
  // an item of a list becomes a paragraph first
  const unlisted = got === before && source.includes('<li>') && !view.state.sliceDoc().includes('<li>');
  return got === before.slice(0, Math.max(taken, 0)) + before.slice(taken + 1) || unlisted ? [] : [`${key} at ${source.slice(pos - 8, pos)}|${source.slice(pos, pos + 8)}: ${got}`];
}

describe('a note with suggestions typed in it', () => {
  it('loses as much to a word key with bold in the way as without, and gets it back in one undo', () => {
    const cases: [string, string, string, string][] = [
      ['Backspace', `<b>x{${BY}++cd++}</b> ^ef`, `<b>x</b>ef`, 'xef'],
      ['Backspace', `<b>x cd{${BY}++gh++}</b> ^ef`, '', 'x cdef'],
      ['Delete', `ab^ <b>{${BY}++cd++} x</b>`, '', 'abcd x'],
      ['Backspace', `x{${BY}++cd++} ^ef`, 'xef', 'xef'],
    ];
    for (const [key, marked, source, seen] of cases) {
      const doc = note(`<p>${marked.replace('^', '')}</p>`);
      const { editor, told } = open(doc);
      select(editor, note(`<p>${marked}</p>`).indexOf('^'));
      press(editor, key, { ctrlKey: true });
      const line = /<p>(.*)<\/p>/.exec(editor.getDoc())![1]!;
      expect(told, marked).toEqual([]);
      if (source) expect(line, marked).toBe(source);
      expect(seenIn(line), marked).toBe(seen);
      expect(strays(editor.getDoc()), marked).toEqual([]);
      press(editor, 'z', { ctrlKey: true });
      expect(editor.getDoc(), marked).toBe(doc);
    }
  });

  it('starts with none of its signs astray, and shows words and no signs', () => {
    expect(strays(NOTE)).toEqual([]);
    expect(stuck(NOTE)).toEqual([]);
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
    ['Ctrl+X', ({ editor }: Opened) => { copy(editor, 'cut'); }] as const, ['two paragraphs pasted', ({ editor }: Opened) => paste(editor, { text: 'One\n\nTwo' })] as const,
    ...['b', 'i', 'e'].map((key) => [`Ctrl+${key.toUpperCase()}`, ({ editor }: Opened) => press(editor, key, { ctrlKey: true })] as const),
    ...[['a heading', '2', { altKey: true, code: 'Digit2', keyCode: 50 }], ['a list', '*', { shiftKey: true, code: 'Digit8', keyCode: 56 }]].map(([name, key, mods]) => [name as string, ({ editor }: Opened) => press(editor, key as string, { ctrlKey: true, ...mods as KeyboardEventInit })] as const)];
  const HEAD = NOTE.slice(0, NOTE.indexOf('</h1>') + 5);
  /** Whether nothing the writer sees is between two places, a line end among them. */
  const none = (from: number, to: number) => !/<\/(?:p|li)>/.test(NOTE.slice(from, to)) && !seenIn(NOTE.slice(from, to)).trim();
  /** Whether a key has nothing to do: it goes past an end of the note, acts on nothing the writer sees, or waits for the letter it is to format; or has only a line end to put a line end in place of, or to format. */
  const idle = (name: string, from: number, to: number) => (from < to
    ? none(from, to) || (/^(?:Enter|Ctrl\+[BIE])$/.test(name) && /^(?:[+=~-]+\}|<[^>]*>|\s)*$/.test(NOTE.slice(from, to)))
    : /^Ctrl\+[XBIE]$/.test(name) || (/Backspace/.test(name) && none(HEAD.length, from)) || (/Delete/.test(name) && none(from, NOTE.lastIndexOf('</li>'))));
  for (const [name, edit] of EDITS) {
    it(`${name}, at every place and over every stretch, leaves each suggestion one that can be settled, or gone, or says why not`, () => {
      const places = reached();
      const seen = { changed: 0, told: 0 };
      const wrong: string[] = [];
      for (const [i, from] of places.entries()) {
        for (const to of [from, ...places.slice(i + 1).filter((_, n) => n % 11 === 0)]) {
          const opened = open();
          select(opened.editor, from, to);
          edit(opened);
          const doc = opened.editor.getDoc();
          const { told } = opened;
          const words = (html: string) => typedMarks(html).length * 1000 + html.replace(/<[^>]*>|\{author="Quill" ripple="rp_1"|&\w+;/g, '').replace(/[+~=>{}-]{2,}/g, '').length;
          for (const [what, so] of Object.entries({
            'signs astray': strays(doc).length === 0,
            'tags unpaired': defects(doc) === defects(NOTE),
            'the heading changed': doc.startsWith(HEAD),
            'a suggestion that cannot be settled': stuck(doc).length === 0,
            'refused, and nothing said': doc !== NOTE || told.length === 1 || idle(name, from, to),
            'done, and said not to be': doc === NOTE || !told.length || / and /.test(name),
            'more than a letter gone': from !== to || !/^(?:Backspace|Delete)$/.test(name) || words(NOTE) - words(doc) < 1100,
          })) if (!so) wrong.push(`${what}: ${JSON.stringify(NOTE.slice(from, to))} at ${from}`);
          seen.changed += Number(doc !== NOTE);
          seen.told += told.length;
          opened.editor.destroy();
          document.body.textContent = '';
        }
      }
      expect(wrong).toEqual([]);
      expect(seen.changed).toBeGreaterThan(90);
      // only what begins a line, or formats, has any it cannot make
      expect(seen.told > 0).toBe(/^(?:Enter|two paragraphs|Ctrl\+[BIE]\b)/.test(name));
    });
  }

  // in the text, and in a cell with the caret, which has an editor of its own
  const CELL = note(`<p>One.</p>\n<table>\n<tr><td>Dup {${BY}~~there~>here~~}{${BY}++ now++}</td><td>two</td></tr>\n</table>`);
  for (const [where, doc] of [['the text', NOTE], ['a table\'s cell', CELL]] as const) {
    it(`Backspace and Delete in ${where} take the one letter beside the caret, at every place it can stand`, () => {
      const start = () => (doc === NOTE ? open(doc).editor : inCell(doc, doc.indexOf('Dup')));
      const places = placesIn(start);
      expect(places.length).toBeGreaterThan(shownIn(start()).length);
      expect(places.flatMap((pos) => ['Backspace', 'Delete'].flatMap((key) => notOneLetter(start(), pos, key)))).toEqual([]);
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

  it('is not selected by its hidden signs alone', () => {
    const opened = open();
    select(opened.editor, NOTE.indexOf('{'), NOTE.indexOf('timber'));
    expect(opened.editor.view.state.selection.main.empty).toBe(true);
    typeOver(opened, 'x');
    expect(opened.editor.getDoc()).toBe(NOTE.replace('The {', 'The x{'));
  });

  it('leaves the words selected in one as they were when what would go in their place cannot', () => {
    for (const put of [({ editor }: Opened) => press(editor, 'Enter'), ({ editor }: Opened) => paste(editor, { text: 'One\n\nTwo' }), ({ editor }: Opened) => paste(editor, { html: '<h2>One</h2>' })]) {
      const opened = open();
      select(opened.editor, NOTE.indexOf('bell'), NOTE.indexOf('ell.'));
      put(opened);
      expect(opened.editor.getDoc()).toBe(NOTE);
      expect(opened.told).toEqual(['split']);
      // words with no line end go in
      paste(opened.editor, { text: 'w' });
      expect(opened.editor.getDoc()).toBe(NOTE.replace('bell', 'well'));
    }
  });

  it('is formatted whole, or in words all inside it, and says why it is not across an end', () => {
    const word = (words: string) => NOTE.indexOf(words) + words.length;
    const [all, end] = [NOTE.slice(NOTE.indexOf('{'), word('~~}')), word('~~} wall')];
    for (const [from, to, want] of [
      // with the caret on either side of its hidden signs, which look the same
      [NOTE.indexOf('timber'), end, NOTE.replace(`${all} wall`, `<strong>${all} wall</strong>`)],
      [NOTE.indexOf('{'), end, NOTE.replace(`${all} wall`, `<strong>${all} wall</strong>`)],
      [NOTE.indexOf('{'), word('timber'), NOTE.replace('timber', '<strong>timber</strong>')],
      [NOTE.indexOf('timber') + 2, end, null],
      [NOTE.indexOf('The {'), word('timb'), null],
    ] as const) {
      const opened = open();
      select(opened.editor, from, to);
      press(opened.editor, 'b', { ctrlKey: true });
      const where = NOTE.slice(from, to);
      expect(opened.editor.getDoc(), where).toBe(want ?? NOTE);
      expect(opened.told, where).toEqual(want ? [] : ['format']);
    }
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

// Rule: what is copied is the words as shown. A suggestion selected with all its words goes whole
// into another place in NEO, and as its words into plain text; part of one goes as words.
describe('words copied from a note with suggestions', () => {
  const at = (words: string) => NOTE.indexOf(words);
  const end = (words: string) => at(words) + words.length;
  const all = NOTE.slice(at('{'), end('~~}'));
  for (const [what, from, to, text, html] of [
    ['from the midst of one to words after it', at('stone'), end('~~} wall'), 'stone red wall', 'stone <em>red</em> wall'],
    ['from words before one into it', at('The {'), end('timb'), 'The timb', 'The timb'],
    ['over its words, from inside its signs', at('timber'), at('~~} wall'), 'timberstone red', all],
    ['over the first half of one', at('timber'), end('timber'), 'timber', 'timber'],
    ['over all of one and more', at('The {'), end('~~} wall'), 'The timberstone red wall', `The ${all} wall`],
    ['from one into another', at('stone'), at(' leans'), 'stone red wall. It', 'stone <em>red</em> wall. It'],
  ] as const) {
    it(`${what}, are those shown, and a sign goes only with all of its suggestion`, () => {
      const opened = open();
      select(opened.editor, from, to);
      const got = copy(opened.editor);
      expect(got).toEqual({ 'text/html': html, 'text/plain': text });
      // put back at the end of another line, nothing of a sign is left over
      const { editor } = open(note('<p>Here: </p>'));
      select(editor, editor.getDoc().indexOf('</p>'));
      paste(editor, { html: got['text/html'], text: got['text/plain'] });
      expect(strays(editor.getDoc())).toEqual([]);
      expect(typedMarks(editor.getDoc())).toHaveLength(html.includes('{') ? 1 : 0);
      expect(textOf(editor.getDoc().slice(0, editor.getDoc().indexOf('</p>'))).trim().endsWith(textOf(html).trim())).toBe(true);
    });
  }

  it('leave no half sign from any place to any other, cut or copied', () => {
    const places = stops(open());
    const signs = /author=|ripple=|\{|\}|[+~=-]{2}|>>|<</;
    let copies = 0;
    for (const [i, from] of places.entries()) {
      for (const to of places.slice(i + 1).filter((_, n) => n % 5 === 0)) {
        const opened = open();
        select(opened.editor, from, to);
        const got = copy(opened.editor, 'cut');
        const where = JSON.stringify(NOTE.slice(from, to));
        expect(strays(got['text/html']!), where).toEqual([]);
        expect(got['text/plain'], where).not.toMatch(signs);
        copies++;
        opened.editor.destroy();
        document.body.textContent = '';
      }
    }
    expect(copies).toBeGreaterThan(300);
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
    expect([...editor.view.contentDOM.querySelectorAll('[data-name]')].map((a) => [a.textContent, a.getAttribute('data-name')])).toEqual([['the wall', 'Old Wall']]);
  });

  it('in a cell with no caret and in a block shown whole, a suggestion after a link by name is drawn on its own words', () => {
    const words = 'See [[Old Wall|the {++high ++}wall]] {--here --}now.';
    const { editor } = open(note(`<p>One.</p>\n<table>\n<tr><td>${words}</td></tr>\n</table>\n<div>${words}</div>`));
    const typed = (box: string) => [...editor.view.contentDOM.querySelectorAll(`${box} :is(ins, del).hoard-typed`)].map((el) => el.textContent);
    expect(typed('.hne-table')).toEqual(['high ', 'here ']);
    expect(typed('.hne-block')).toEqual(['high ', 'here ']);
    expect([...editor.view.contentDOM.querySelectorAll('.hne-table [data-name]')].map((a) => a.textContent)).toEqual(['the {++high ++}wall']);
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

// Rule: an edit of the first line does what it does to a second line, and the heading over it, not
// shown, stays whole. The same note under another title shows its heading, so that line is its second.
describe('the first line under a heading that is not shown', () => {
  const FIRST: Record<string, [body: string, words: string]> = {
    'a paragraph': ['<p>First line.</p>\n<p>Next.</p>', 'First line.'],
    'an empty paragraph': ['<p></p>\n<p>Next.</p>', ''],
    'a new note\'s only line': ['<p></p>', ''],
    'an item of a list': ['<ul>\n<li>First line.</li>\n<li>Next.</li>\n</ul>', 'First line.'],
    'a paragraph that starts with a suggestion': [`<p>{${BY}++First++} line.</p>\n<p>Next.</p>`, ''],
  };
  const key = (name: string, mods?: KeyboardEventInit) => ({ editor }: Opened) => press(editor, name, mods);
  const chord = (name: string, code: string, keyCode: number, mods: KeyboardEventInit) => key(name, { ctrlKey: true, code, keyCode, ...mods } as KeyboardEventInit);
  const typing = (text: string) => ({ editor }: Opened) => type(editor, text);
  const COMMANDS: Record<string, (opened: Opened) => void> = {
    'Enter': key('Enter'),
    'Shift+Enter': key('Enter', { shiftKey: true }),
    'Delete': key('Delete'),
    'Ctrl+Delete': key('Delete', { ctrlKey: true }),
    'Backspace': key('Backspace'),
    'Ctrl+Backspace': key('Backspace', { ctrlKey: true }),
    'a letter': typing('x'),
    '## ': typing('## '),
    '- ': typing('- '),
    '> ': typing('> '),
    'a heading': chord('2', 'Digit2', 50, { altKey: true }),
    'a list': chord('*', 'Digit8', 56, { shiftKey: true }),
    'a quotation': chord('>', 'Period', 190, { shiftKey: true }),
    'Ctrl+B': key('b', { ctrlKey: true }),
    'two paragraphs pasted': ({ editor }) => paste(editor, { text: 'One\n\nTwo' }),
    'a page\'s paragraphs pasted': ({ editor }) => paste(editor, { html: '<h2>One</h2><p>Two</p>' }),
    'Ctrl+X': ({ editor }) => { copy(editor, 'cut'); },
  };
  for (const [what, [body, words]] of Object.entries(FIRST)) {
    it(`is edited as any other, where it is ${what}`, () => {
      const doc = note(body);
      const head = doc.slice(0, doc.indexOf('</h1>') + 5);
      const start = open(doc).caret();
      const end = body.includes('Next') ? doc.indexOf('Next.') + 5 : start;
      const after = (title: string, text: string, edit: (opened: Opened) => void, from: number, to: number) => {
        const opened = open(text, title);
        select(opened.editor, from, to);
        edit(opened);
        return { doc: opened.editor.getDoc(), told: opened.told, caret: opened.caret() };
      };
      let changed = 0;
      // the caret after a hidden sign is where the one before it is on the screen
      const past = start + (/^\{.*?\+\+/.exec(doc.slice(start))?.[0].length ?? 0);
      for (const [name, edit] of Object.entries(COMMANDS)) {
        for (const [from, to] of [[start, start], [past, past], [start + words.length, start + words.length], [start, start + words.length], [start, end]] as const) {
          const got = after('Harbour', doc, edit, from, to);
          // a key that goes back from the first line has no line to go to, as in a note with no heading
          const back = name.endsWith('Backspace') && from === to;
          const bare = after('', doc.replace(/<h1>.*<\/h1>/, ''), edit, from - 16, to - 16);
          const want = back ? { doc: bare.doc.replace('<body>\n', '<body>\n<h1>Harbour</h1>'), caret: bare.caret + 16, told: bare.told } : after('Quay', doc, edit, from, to);
          const where = `${name} from ${from - start} to ${to - start}`;
          expect(got, where).toEqual(want);
          expect(got.doc.startsWith(head), where).toBe(true);
          expect(got.told, where).not.toContain('title');
          if (got.doc !== doc) changed++;
        }
      }
      expect(changed).toBeGreaterThan(Object.keys(COMMANDS).length);
    });
  }

  // what the writer does with the caret above the first thing of a note that has no line there
  const ABOVE: [string, (opened: Opened) => void, string][] = [
    ['two letters', (opened) => { typeOver(opened, 'x'); typeOver(opened, 'y'); }, '<p>xy</p>'],
    ['Enter and a letter', (opened) => { press(opened.editor, 'Enter'); typeOver(opened, 'x'); }, '<p>x</p>'],
    ['words pasted', ({ editor }) => paste(editor, { text: 'One' }), '<p>One</p>'],
  ];
  const TABLE = '<table>\n<tr><td>Tide</td><td>Noon</td></tr>\n</table>';
  for (const [what, body] of [['a table and then a line', `${TABLE}\n<p>After.</p>`], ['nothing but a table', TABLE], ['a rule', '<hr>\n<p>After.</p>']]) {
    for (const [name, act, line] of ABOVE) {
      it(`${name} above ${what} make a new line there`, () => {
        for (const key of body!.startsWith('<hr>') ? ['ArrowLeft'] : ['ArrowUp', 'ArrowLeft', 'Shift-Tab']) {
          const doc = note(body!);
          const opened = open(doc);
          const [, bare, shift] = [key, key.replace('Shift-', ''), key.startsWith('Shift-')];
          select(opened.editor, body!.startsWith('<hr>') ? doc.indexOf('After.') : doc.indexOf('Tide'));
          press(opened.editor, bare, { shiftKey: shift });
          expect(opened.editor.getDoc()).toBe(doc);
          act(opened);
          expect(opened.editor.getDoc(), key).toBe(note(`${line}\n${body!}`));
          expect(opened.told).toEqual([]);
          for (let i = 0; i < 3 && opened.editor.getDoc() !== doc; i++) press(opened.editor, 'z', { ctrlKey: true });
          expect(opened.editor.getDoc(), `${key} undone`).toBe(doc);
        }
      });
    }
  }

  it('says why when an edit would reach the heading', () => {
    const doc = note('<p>First line.</p>');
    const { editor, told } = open(doc);
    editor.view.dispatch({ changes: { from: 0, insert: 'Dropped' }, userEvent: 'move.drop' });
    expect(editor.getDoc()).toBe(doc);
    expect(told).toEqual(['title']);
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
