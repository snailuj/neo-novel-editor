// Where a template goes whose file was being read while the writer, their undo, or another hand went
// on in the note (src/note-editor/held-place.ts). Every expected note is written out by hand; "|" is
// where the template was picked, or two of them what was chosen. The random test is held to rules.
import { afterEach, describe, expect, it } from './kit.ts';
import { redo, undo } from '@codemirror/commands';
import { EditorSelection } from '@codemirror/state';
import type { Template } from '../../../src/note-editor/insert-template.ts';
import type { HtmlEditor } from '../../../src/note-editor/index.ts';
import { marked } from './marked.ts';
import { mount, paste, select, type } from './mount.ts';
import { random } from './random.ts';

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

  it('and so do words typed since that are taken out all at once and given back', () => {
    const meanwhile = (editor: HtmlEditor) => {
      type(editor, ' more words');
      const { head } = editor.view.state.selection.main;
      select(editor, head - ' more words'.length, head);
      editor.view.dispatch({ ...editor.view.state.replaceSelection(''), userEvent: 'delete.selection' });
      expect(editor.getDoc()).not.toContain('more');
      undo(editor.view);
    };
    expect(read('<p>We sail| soon.</p>', meanwhile, BAGS, aye)).toBe(note(`<p>We sail Aye</p>\n${BAGS}\n<p> more words soon.</p>`));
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

// ---- at random ----

const wordsOf = (html: string): string[] => html.slice(html.indexOf('<body>')).replace(/<[^>]*>/g, ' ').match(/[\p{L}\p{N}]+/gu) ?? [];
/** With a space at each end, so that words beside it stay words of their own. */
const SPACED = '<p> signed <em>off</em> </p>';
const TEMPLATES: [string, string[]][] = [[BAGS, ['Bags', 'Socks']], [SPACED, ['signed', 'off']]];
const BODIES = [
  '<p>ant bee</p>\n<p>cat dog</p>\n<p></p>\n<p>elk fox</p>', '<p>ant bee cat</p>\n<h2>dog</h2>\n<p>elk</p>\n<p></p>',
  '<p></p>\n<p>ant bee</p>\n<ul>\n<li>cat</li>\n<li>dog</li>\n</ul>\n<p>elk fox</p>',
];

/** Whether a browser reads the note's tags as they are written. */
const reads = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.innerHTML.trim() === html.slice(html.indexOf('<body>') + 6, html.indexOf('</body>')).trim();
const ONE_WORD = /^(?:Trip|ant|bee|cat|dog|elk|fox|w\d+)$/;
const READS = Number(process.env['HELD_READS'] ?? 500);

/** The ends of words and the empty lines, where words put in run into no other; in a list what is pasted does. */
const spots = (doc: string) => [...doc.matchAll(/(?<=[\p{L}\p{N}])(?=[ <])|(?<=<p>)(?=<\/p>)/gu)].map((m) => m.index)
  .filter((at) => at > doc.indexOf('</h1>') && !/<li>[^<]*$/.test(doc.slice(0, at)));

/** The word that ends at a place. */
const wordAt = (doc: string, to: number) => [to - /[\p{L}\p{N}]*$/u.exec(doc.slice(0, to))![0].length, to] as const;

function oneRead(seed: number) {
  const { int, pick, next } = random(seed);
  let made = 0;
  const word = () => `w${++made}`;
  const editor = mount(note(pick(BODIES)));
  const doc = () => editor.getDoc();
  select(editor, pick(spots(doc())));
  const log: string[] = [];
  const caret = () => { if (next() < 0.6) select(editor, pick(spots(doc()))); };
  const doings: Record<string, () => void> = {
    type: () => { caret(); type(editor, ` ${word()}`); },
    paste: () => { caret(); paste(editor, { html: `<h2>${word()}</h2><p>${word()} ${word()}</p>`, text: '' }); },
    'paste words': () => { caret(); paste(editor, { text: ` ${word()} ${word()}` }); },
    undo: () => { undo(editor.view); },
    redo: () => { redo(editor.view); },
    'type over': () => {
      const [from, to] = wordAt(doc(), pick(spots(doc())));
      select(editor, from, to);
      type(editor, word());
    },
    'outside word': () => { const at = pick(spots(doc())); editor.update(`${doc().slice(0, at)} ${word()}${doc().slice(at)}`); },
    'outside line': () => { editor.update(doc().replace(pick(['</h1>\n', '</p>\n']), (end) => `${end}<p>${word()}</p>\n`)); },
    'outside gone': () => { const gone = wordsOf(doc()).slice(1); if (gone.length) editor.update(doc().replace(new RegExp(` ?\\b${pick(gone)}\\b`), '')); },
  };
  const go = (n: number) => {
    for (let i = 0; i < n; i++) {
      const name = pick(Object.keys(doings));
      log.push(name);
      doings[name]!();
    }
  };
  // before the pick
  for (let i = int(3); i > 0; i--) doings['type']!();
  select(editor, pick(spots(doc())));
  if (next() < 0.5) type(editor, ` ${word()}`);
  const picked = editor.view.state.selection.main.head;
  const [wordFrom] = wordAt(doc(), picked);
  if (next() < 0.2) select(editor, wordFrom, picked);
  const { from, to } = editor.view.state.selection.main;
  const chosen = doc().slice(from, to);
  const [before, after]: string[][] = [wordsOf(doc().slice(0, picked)), wordsOf(`<body>${doc().slice(picked)}`)];
  const line = doc().slice(doc().lastIndexOf('<p>', picked), picked);
  const inEmpty = line === '<p>' && doc().startsWith('</p>', picked);
  const place = editor.holdPlace();
  const start = doc();
  go(1 + int(9));
  const was = doc();
  const [given, own] = pick(TEMPLATES);
  const goes = place.from < place.to;
  const refused = editor.insertTemplate(template(given), place);
  return { editor, seed, log, start, picked, was, now: doc(), given, own, refused, before, after, inEmpty, chosen, goes };
}

describe('at random: typing, pasting, undo, redo and another hand while a template is read', () => {
  it('keep every word once and in its order, the template whole, and what stood before the place before it', () => {
    const seen = new Set<string>();
    const went = new Set<boolean>();
    let [filled, back, runIn, sound] = [0, 0, 0, 0];
    for (let seed = 1; seed <= READS; seed++) {
      const { editor, log, start, picked, was, now, given, own, refused, before, after, inEmpty, chosen, goes } = oneRead(seed);
      const about = JSON.stringify({ seed, log, start: `${start.slice(0, picked)}|${start.slice(picked)}`, was, now }, null, 1);
      expect(refused, about).toBe(null);
      const all = wordsOf(now);
      const at = all.indexOf(own[0]!);
      expect(all.slice(at, at + own.length), about).toEqual([...own]);
      const rest = [...all.slice(0, at), ...all.slice(at + own.length)];
      const kept = wordsOf(was).filter((w) => !goes || w !== chosen);
      // an undo can take the space from between two words, and the template go in where it was
      const isRunIn = kept.some((w) => !ONE_WORD.test(w));
      runIn += Number(isRunIn);
      expect(isRunIn ? rest.join('') : rest, about).toEqual(isRunIn ? kept.join('') : kept);
      if (chosen) went.add(goes);
      expect(now, about).toContain(given === SPACED ? ' signed <em>off</em> ' : given);
      // a browser reads the same tags: none was put in another that can't hold it
      const isSound = reads(was);
      if (isSound) expect(reads(now), about).toBe(true);
      sound += Number(isSound);
      expect(before.filter((w) => all.indexOf(w) > at), about).toEqual([]);
      // but in a heading, which a template goes after whole
      const headed = wordsOf(`<body>${was.match(/<h2>.*<\/h2>/g)?.join('') ?? ''}`);
      expect(after.filter((w) => all.includes(w) && !headed.includes(w) && all.indexOf(w) < at), about).toEqual([]);
      if (inEmpty && given === SPACED) {
        expect(now, about).toContain(SPACED);
        filled++;
      }
      if (log.includes('undo') && log.includes('redo')) back++;
      for (const name of log) seen.add(name);
      undo(editor.view);
      expect(editor.getDoc(), about).toBe(was);
      redo(editor.view);
      expect(editor.getDoc(), about).toBe(now);
      editor.destroy();
      document.body.textContent = '';
    }
    // each kind of doing came about, and the cases that are looked at more closely
    expect(seen.size).toBe(9);
    expect(went.size).toBe(2);
    expect(filled).toBeGreaterThan(READS / 40);
    expect(back).toBeGreaterThan(READS / 10);
    expect(sound).toBeGreaterThan(READS * 0.95);
    expect(runIn).toBeLessThan(READS / 50);
  });
});
