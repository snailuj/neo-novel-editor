// What the writer is told of a template picked (src/hoard/wiki/templates.ts): when none goes in, the
// reason is the true one and the note is as it was; and a template that cannot be read is said to be
// that, whether it was to go in the note shown or in one begun for it.
import { afterEach, beforeEach } from 'node:test';
import { undo } from '@codemirror/commands';
import { expect, it, mock } from './note-editor/kit.ts';
import { type as typeIn } from './note-editor/mount.ts';
import { after, Library, linesOf, NeoWindow, note, turns } from './starting-support.ts';
import { pickTemplate, startTemplates } from '../../src/hoard/wiki/templates.ts';
import { editorAtCaret } from '../../src/note-editor/cell-state.ts';
import type { NoteChoice, Reading } from '../../src/palette/choose-list.ts';

const TABLE = '<table>\n<tr><td>plain</td><td><ul><li>oar</li></ul></td></tr>\n</table>';
const LOG = note('Log', TABLE);
const FILES = {
  'inbox/Log.html': LOG,
  'templates/Sign off.html': note('Sign off', '<p>Yours, the keeper</p>'),
  'templates/Bare.html': note('Bare', ''),
};

// jsdom has neither, and a writer back in a note is known by the second
document.queryCommandEnabled = () => false;
Object.defineProperty(HTMLElement.prototype, 'isContentEditable', { configurable: true, get(this: HTMLElement) { return !!this.closest('[contenteditable="true"]'); } });

let library: Library;
let neo: NeoWindow;
let choice: NoteChoice;
let answer: (chosen: { id: string | null }) => void;
let told: string[];

beforeEach(async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: new Date(2026, 11, 24, 22, 47).getTime() });
  library = new Library(FILES);
  neo = new NeoWindow(library);
  await neo.start();
  told = [];
  Object.assign(window, { toast: (text: string) => { told.push(text); }, NeoPalette: { chooseNote: (asked: NoteChoice) => new Promise((resolve) => { [choice, answer] = [asked, resolve]; }) } });
  startTemplates({ invoke: (channel: string, ask: never) => library.answer(channel, ask) } as never, neo.pane, { editor: neo.marks.editor, say: () => {}, line: document.createElement('div') });
});
afterEach(async () => {
  await neo.close(false);
  localStorage.clear();
  Reflect.deleteProperty(window, 'NeoPalette');
  Reflect.deleteProperty(window, 'toast');
  mock.timers.reset();
});

/** Picks a template by the command, as the dialog answers once it has closed; done once it is in, or is not to be. */
async function picking(title: string) {
  const picked = pickTemplate();
  const row = (await (choice.rows as Reading).read()).find((r) => r.title === title)!;
  answer({ id: row.id });
  return { picked };
}
async function pick(title: string, meanwhile = async () => {}) {
  const { picked } = await picking(title);
  await meanwhile();
  await picked;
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

it('one that cannot be read begins no note: the empty one stays, and the writer is told why', async () => {
  await neo.pane.start();
  await turns();
  const [empty, was] = [neo.shown, neo.text];
  library.broken.add('pages.read');
  await pick('Sign off');
  expect(told).toEqual(['“Sign off” could not be read, so nothing went in: the server does not answer.']);
  expect([neo.shown, neo.text]).toEqual([empty, was]);
  expect([...library.files.keys()]).toEqual(Object.keys(FILES));
  expect(neo.view.hasFocus).toBe(true);

  library.broken.clear();
  await pick('Sign off');
  expect(neo.shown).toBe('inbox/Sign off 2026-12-24.html');
  expect(linesOf(neo.text!)).toEqual(['Sign off 2026-12-24', 'Yours, the keeper']);
  expect(told.length).toBe(1);
});

it('nor is one read into the note shown, by the same words', async () => {
  await neo.pane.open('inbox/Log.html');
  await turns();
  caretAfter('plain');
  library.broken.add('pages.read');
  await pick('Sign off');
  expect(told).toEqual(['“Sign off” could not be read, so nothing went in: the server does not answer.']);
  expect(neo.text).toBe(LOG);
});

it('what was typed while one that cannot be read was waited for is in a note of its own, not in the empty one', async () => {
  await neo.pane.start();
  await turns();
  const [empty, was] = [neo.shown, neo.text];
  const go = library.hold('pages.read');
  await pick('Sign off', async () => {
    document.querySelector<HTMLTextAreaElement>('.typed-ahead')!.value = 'Oars';
    library.broken.add('pages.read');
    await go();
  });
  expect(told).toEqual(['“Sign off” could not be read, so nothing went in: the server does not answer. What you typed is in a new note, “Sign off 2026-12-24”, in inbox.']);
  expect([neo.shown, neo.text]).toEqual([empty, was]);
  expect(linesOf(library.files.get('inbox/Sign off 2026-12-24.html')!)).toEqual(['Sign off 2026-12-24', 'Oars']);
});

it('one that no end tag closes goes in no note, and begins none', async () => {
  library.files.set('templates/Half.html', note('Half', '<p>oar</p>\n<!-- mast'));
  const why = 'Nothing went in: something in the template has no end, a comment say, and would take in your own words. Mend the template\'s HTML first.';
  await neo.pane.start();
  await turns();
  const [empty, was, files] = [neo.shown, neo.text, [...library.files.keys()]];
  await pick('Half');
  expect([neo.shown, neo.text, [...library.files.keys()]]).toEqual([empty, was, files]);
  await neo.pane.open('inbox/Log.html');
  await turns();
  caretAfter('plain');
  await pick('Half');
  expect(neo.text).toBe(LOG);
  expect(told).toEqual([why, why]);
});

it('{{title}} is the heading as the writer typed it, and the name of the note where there is none', async () => {
  library.files.set('templates/Bags.html', note('Bags', '<h2>Bags for {{title}}</h2>'));
  const HEADED = 'Night & "boat": out/back?';
  await neo.pane.start();
  await turns();
  neo.type(HEADED);
  expect(neo.pane.shown()!.title).toBe('New note'); // it is not named yet
  neo.view.dispatch({ selection: { anchor: neo.text!.lastIndexOf('</p>') } });
  await pick('Bags');
  expect(neo.text).toContain('<h1>Night &amp; "boat": out/back?</h1>\n<h2>Bags for Night &amp; "boat": out/back?</h2>');

  library.files.set('inbox/Bare head.html', note('Bare head', '<p>x</p>').replace('<h1>Bare head</h1>', '<h1> </h1>'));
  await neo.pane.open('inbox/Bare head.html');
  await turns();
  caretAfter('<p>x');
  await pick('Bags');
  expect(neo.text).toContain('<h2>Bags for Bare head</h2>');
  expect(told).toEqual([]);
});

const HARBOUR = note('Harbour', '<p>bee ant</p>\n<p>last</p>');
const BAGS = '<h2>Bags</h2>\n<ul>\n<li>Socks</li>\n</ul>';
/** The note open with a slow template picked for a place in it, the writer's doings while it is read, and then the template. */
async function slowly(choose: () => void, meanwhile: () => void | Promise<void>) {
  library.files.set('templates/Bags.html', note('Bags', BAGS));
  library.files.set('inbox/Harbour.html', HARBOUR);
  await neo.pane.open('inbox/Harbour.html');
  await turns();
  choose();
  const go = library.hold('pages.read', 'templates/Bags.html');
  await pick('Bags', async () => {
    await turns();
    await meanwhile();
    await go();
  });
}
const chosen = () => { const { from, to } = neo.view.state.selection.main; return neo.text!.slice(from, to); };
const choose = (words: string) => { const at = neo.text!.indexOf(words); neo.view.dispatch({ selection: { anchor: at, head: at + words.length } }); };

it('a slow one goes where it was picked, and what is typed and chosen meanwhile is as it was left', async () => {
  await slowly(() => { caretAfter('bee'); }, () => {
    neo.type(' more words');
    choose(' more words');
  });
  expect(neo.text).toBe(HARBOUR.replace('<p>bee ant</p>', `<p>bee</p>\n${BAGS}\n<p> more words ant</p>`));
  expect(chosen()).toBe(' more words');
  undo(neo.view);
  expect(neo.text).toBe(HARBOUR.replace('bee ant', 'bee more words ant'));
  expect(chosen()).toBe(' more words');
});

it('a slow one goes along with what is typed before it, and leaves the caret where the writer has it', async () => {
  await slowly(() => { caretAfter('last'); }, () => {
    caretAfter('<p>');
    neo.type('two ');
  });
  expect(neo.text).toBe(HARBOUR.replace('<p>bee', '<p>two bee').replace('<p>last</p>', `<p>last</p>\n${BAGS}`));
  expect(neo.view.state.selection.main.head).toBe(neo.text!.indexOf('two ') + 4);
});

it('words chosen when a slow one was picked go, and stay once any of them has changed', async () => {
  await slowly(() => { choose('last'); }, () => { caretAfter('bee'); });
  expect(neo.text).toBe(HARBOUR.replace('<p>last</p>', BAGS));
  expect(neo.view.state.selection.main.head).toBe(neo.text!.indexOf('bee') + 3);
  await slowly(() => { choose('bee ant'); }, () => { neo.type('cow'); });
  expect(neo.text).toContain(`<p>cow</p>\n${BAGS}\n`);
  await slowly(() => { choose('cow'); }, () => {
    caretAfter('co');
    neo.type('s');
  });
  expect(neo.text).toContain(`<p>cosw</p>\n${BAGS}\n`);
});

it('with nothing done meanwhile the caret is after the template, as after a quick one', async () => {
  await slowly(() => { caretAfter('last'); }, () => {});
  expect(neo.view.state.selection.main.head).toBe(neo.text!.indexOf('Socks') + 5);
  expect(told).toEqual([]);
});

it('one that takes over half a second says that it is on its way, and then that it is in', async () => {
  const reading = 'Reading “Bags”… It goes in where you picked it. You can keep typing.';
  await slowly(() => { caretAfter('last'); }, async () => {
    await after(490);
    expect(told).toEqual([]);
    await after(20);
    expect(told).toEqual([reading]);
  });
  expect(told).toEqual([reading, '“Bags” is in the note.']);
});

it('in a note begun for it, it is before what was typed too, and says so where it is slow', async () => {
  await neo.pane.start();
  await turns();
  const go = library.hold('pages.read');
  await pick('Sign off', async () => {
    await after(600);
    expect(told).toEqual(['Reading “Sign off”… What you type goes after it.']);
    document.querySelector<HTMLTextAreaElement>('.typed-ahead')!.value = ' Oars';
    await go();
  });
  expect(linesOf(neo.text!)).toEqual(['Sign off 2026-12-24', 'Yours, the keeper Oars']);
  expect(told.at(-1)).toBe('“Sign off” is in the note.');
});

it('a slow one lets the word being composed end first, and leaves the keyboard in a text the writer went to', async () => {
  const other = document.body.appendChild(document.createElement('input'));
  let composing = true;
  const gone = slowly(() => { caretAfter('bee'); }, () => {
    neo.type('s');
    Object.defineProperty(editorAtCaret(neo.marks.editor()!.view), 'compositionStarted', { get: () => composing, configurable: true });
    setTimeout(() => {
      expect(neo.text).toContain('<p>bees ant</p>');
      composing = false;
      other.focus();
    }, 250);
  });
  await turns(60);
  expect(neo.text).not.toContain(BAGS);
  await after(1000);
  await gone;
  expect(neo.text).toContain(`<p>bee</p>\n${BAGS}\n<p>s ant</p>`);
  expect(document.activeElement).toBe(other);
  expect(told).toEqual([]);
  other.remove();
});

it('a slow one goes in the cell it was picked in, before what was typed there since', async () => {
  await neo.pane.open('inbox/Log.html');
  await turns();
  caretAfter('plain');
  const go = library.hold('pages.read');
  await pick('Sign off', async () => {
    await turns();
    typeIn({ view: editorAtCaret(neo.view) }, ' day');
    await go();
  });
  expect(neo.text).toBe(LOG.replace('plain', 'plainYours, the keeper day'));
  expect(told).toEqual([]);
});

it('a slow one goes in no link that is being typed', async () => {
  await slowly(() => { caretAfter('bee'); }, () => {
    neo.type(' [[Har');
  });
  expect(neo.text).toBe(HARBOUR.replace('bee', 'bee [[Har'));
  expect(told).toEqual(['Finish the link you are typing first. Nothing went in.']);
});

it('a slow one goes nowhere once its editor has another text', async () => {
  const now = HARBOUR.replace('last', 'other');
  await slowly(() => { caretAfter('last'); }, () => { neo.marks.editor()!.setDoc(now); });
  expect(neo.text).toBe(now);
  expect(told).toEqual(['The note changed, so “Bags” did not go in.']);
});

it('a slow one goes in the note it was picked for when that has got its name and its file meanwhile', async () => {
  library.files.set('templates/Bags.html', note('Bags', '<h2>Bags for {{title}}</h2>'));
  await neo.pane.start();
  await turns();
  neo.type('Night boat');
  neo.view.dispatch({ selection: { anchor: neo.text!.lastIndexOf('</p>') } });
  const go = library.hold('pages.read');
  await pick('Bags', async () => {
    await turns();
    neo.type('Oars');
    await after(5000);
    expect(neo.shown).toBe('inbox/Night boat.html');
    await go();
  });
  expect(neo.text).toContain('<h1>Night boat</h1>\n<h2>Bags for Night boat</h2>\n<p>Oars</p>');
});

// ---- one at a time, and what is said last ----

const COMING = '“Bags” is still on its way in. Pick again once it is in.';
const LEFT = '“Bags” did not go in.';
const closing = () => told.filter((words) => !words.startsWith('Reading') && words !== COMING);

it('a second one picked while one is on its way into the note goes nowhere, says so, and goes in once the first has', async () => {
  await slowly(() => { caretAfter('bee'); }, async () => {
    await pick('Sign off');
    expect(told).toEqual([COMING]);
    caretAfter('last');
    await pick('Bags');
    expect(told).toEqual([COMING, COMING]);
  });
  expect(neo.text).toBe(HARBOUR.replace('<p>bee ant</p>', `<p>bee</p>\n${BAGS}\n<p> ant</p>`));
  caretAfter('last');
  await pick('Sign off');
  expect(neo.text).toContain('<p>lastYours, the keeper</p>');
  // told to wait for it, the writer is told when it is in, however quick it was
  expect(told).toEqual([COMING, COMING, '“Bags” is in the note.']);
});

it('nor does one picked while a note is being begun for another', async () => {
  library.files.set('templates/Bags.html', note('Bags', BAGS));
  await neo.pane.start();
  await turns();
  const go = library.hold('pages.read', 'templates/Bags.html');
  const { picked: first } = await picking('Bags');
  await turns();
  for (const title of ['Sign off', 'Bags']) await (await picking(title)).picked;
  expect(told).toEqual([COMING, COMING]);
  await go();
  await first;
  await turns();
  expect(told).toEqual([COMING, COMING, '“Bags” is in the note.']);
  expect(neo.shown).toBe('inbox/Bags 2026-12-24.html');
  expect(neo.text).toContain(`<h1>Bags 2026-12-24</h1>\n${BAGS}\n`);
  expect(neo.text).not.toContain('keeper');
  caretAfter('Socks');
  await pick('Sign off');
  expect(neo.text).toContain('<li>SocksYours, the keeper</li>');
});

it('a second one refused before the first is said to be slow is the last thing said until the first is in, in a note shown and in one begun', async () => {
  await slowly(() => { caretAfter('bee'); }, async () => {
    await pick('Sign off');
    await after(600);
    expect(told).toEqual([COMING]);
  });
  expect(told).toEqual([COMING, '“Bags” is in the note.']);
  told = [];
  await begunSlowly(0, async () => {
    await (await picking('Sign off')).picked;
    await after(600);
    expect(told).toEqual([COMING]);
  });
  expect(told).toEqual([COMING, '“Bags” is in the note.']);
});

it('one can be picked again after one that could not be read or was refused, and in another note while the first is read', async () => {
  library.files.set('templates/Half.html', note('Half', '<p>oar</p>\n<!-- mast'));
  await slowly(() => { caretAfter('bee'); }, () => { library.broken.add('pages.read'); });
  library.broken.clear();
  await pick('Half');
  expect(told.length).toBe(2);
  await pick('Sign off');
  expect(neo.text).toContain('<p>beeYours, the keeper ant</p>');
  await neo.pane.start();
  await turns();
  library.broken.add('pages.read');
  await pick('Sign off');
  library.broken.clear();
  await pick('Sign off');
  expect(neo.shown).toBe('inbox/Sign off 2026-12-24.html');

  told = [];
  await slowly(() => { caretAfter('bee'); }, async () => {
    await neo.pane.open('inbox/Log.html');
    await turns();
    caretAfter('plain');
    await pick('Sign off');
  });
  await turns();
  expect(neo.text).toBe(LOG.replace('plain', 'plainYours, the keeper'));
  expect(library.files.get('inbox/Harbour.html')).toBe(HARBOUR);
  expect(told).toEqual([`The note changed, so ${LEFT}`]);
});

/** A note begun with no name, a slow template picked for it that the writer was told of, and what they do then. */
async function begunSlowly(ms: number, meanwhile: () => Promise<unknown>) {
  library.files.set('templates/Bags.html', note('Bags', BAGS));
  library.files.set('inbox/Harbour.html', HARBOUR);
  await neo.pane.start();
  await turns();
  const go = library.hold('pages.read', 'templates/Bags.html');
  await pick('Bags', async () => {
    await after(ms);
    await meanwhile();
    await turns();
    await go();
  });
}
const CHANGED = `The note changed, so ${LEFT}`;
const typeInOld = async () => {
  neo.view.focus();
  neo.type('Oars');
};

it('in a note begun for it, one the writer went on from says so, once, wherever they went and however long they waited', async () => {
  for (const ms of [600, 4000]) {
    await begunSlowly(ms, () => neo.pane.open('inbox/Log.html'));
    expect(neo.text).toBe(LOG);
    expect(closing().filter((words) => !words.startsWith('The note is taking a while'))).toEqual([CHANGED]);
    told = [];
    await begunSlowly(ms, typeInOld);
    expect(neo.text).toContain('Oars');
    expect(neo.text).not.toContain('Socks');
    expect(closing().filter((words) => !words.startsWith('The note is taking a while'))).toEqual([CHANGED]);
    told = [];
    await neo.pane.open('inbox/Log.html');
    await after(2000);
  }
  // one that took no time to speak of was not said to be on its way
  await begunSlowly(100, () => neo.pane.open('inbox/Log.html'));
  expect(told).toEqual([]);
});

it('and what was typed for it is in a note of its own, which the same words say', async () => {
  await begunSlowly(600, async () => {
    document.querySelector<HTMLTextAreaElement>('.typed-ahead')!.value = 'Oars';
    await neo.pane.open('inbox/Log.html');
  });
  expect(closing()).toEqual([`${CHANGED} What you typed is in a new note, “Bags 2026-12-24”, in inbox.`]);
  expect(linesOf(library.files.get('inbox/Bags 2026-12-24.html')!)).toEqual(['Bags 2026-12-24', 'Oars']);
});

it('a writer back in the empty note may pick again, and only the second goes in', async () => {
  library.files.set('templates/Bags.html', note('Bags', BAGS));
  await neo.pane.start();
  await turns();
  const go = library.hold('pages.read', 'templates/Bags.html');
  let second: void | Promise<unknown>;
  await pick('Bags', async () => {
    await after(600);
    await typeInOld();
    second = (await picking('Sign off')).picked;
    await turns();
    (document.activeElement as HTMLElement).blur(); // the first must not take this for waiting
    await go();
  });
  await second!;
  await turns();
  expect(neo.text).toContain('<h1>Oars</h1>\n<p>Yours, the keeper</p>');
  expect(neo.text).not.toContain('Socks');
  expect(closing()).toEqual([CHANGED]);
});

it('{{title}} is no heading in a comment', async () => {
  library.files.set('templates/Bags.html', note('Bags', '<h2>Bags for {{title}}</h2>'));
  library.files.set('inbox/Remarked.html', note('Remarked', '<p>x</p>').replace('<h1>', '<!-- was <h1>Old name</h1> -->\n<h1>New <!-- <b> --> '));
  await neo.pane.open('inbox/Remarked.html');
  await turns();
  caretAfter('<p>x');
  await pick('Bags');
  expect(neo.text).toContain('<h2>Bags for New Remarked</h2>');
});

it('a note begun for something, as a hub is for its book, takes the template itself, and keeps what it was begun with', async () => {
  const filed: string[] = [];
  neo.pane.onFiled((id) => { filed.push(id); });
  await neo.pane.start({ type: 'project', folder: 'projects' });
  await turns();
  const begun = neo.shown;
  await pick('Sign off');
  expect([neo.shown, told]).toEqual([begun, []]);
  await after(800);
  expect(filed.length).toBe(1);
  const file = library.files.get(filed[0]!)!;
  expect(file).toContain('<meta name="type" content="project">');
  expect(file).toContain('Yours, the keeper');
});

// ---- beside what is said of the note's saving ----

const seen = (selector: string) => {
  const at = document.querySelector<HTMLElement>(selector);
  return at && !at.closest('[hidden]') ? at.textContent! : '';
};
const saving = () => seen('.hoard-note-save');
const inFile = (id: string) => library.files.get(id) ?? '';

it('a note is said to be saved only once the template in it is in the file too', async () => {
  await neo.pane.open('inbox/Log.html');
  await turns();
  caretAfter('plain');
  await pick('Sign off');
  expect([saving(), inFile('inbox/Log.html')]).toEqual(['Editing', LOG]);
  await after(800);
  expect(saving()).toMatch(/^Saved/);
  expect(inFile('inbox/Log.html')).toBe(neo.text);
  expect(neo.text).toContain('keeper');
});

it('while a slow one is read the words typed are saved and said to be, and again once it is in', async () => {
  await slowly(() => { caretAfter('last'); }, async () => {
    neo.type(' oar');
    expect(saving()).toBe('Editing');
    await after(800);
    expect(told.length).toBe(1);
    expect(saving()).toMatch(/^Saved/);
    expect(inFile('inbox/Harbour.html')).toBe(HARBOUR.replace('last', 'last oar'));
  });
  expect(told.at(-1)).toBe('“Bags” is in the note.');
  expect(saving()).toBe('Editing');
  await after(800);
  expect(saving()).toMatch(/^Saved/);
  expect(inFile('inbox/Harbour.html')).toContain('Socks');
  expect(inFile('inbox/Harbour.html')).toBe(neo.text);
});

it('one that does not go in takes nothing from what is said of the words typed meanwhile', async () => {
  await slowly(() => { caretAfter('last'); }, async () => {
    neo.type(' oar');
    await after(800);
    library.broken.add('pages.read');
  });
  expect(told.at(-1)).toMatch(/so nothing went in/);
  expect(saving()).toMatch(/^Saved/);
  expect(inFile('inbox/Harbour.html')).toBe(neo.text);
  expect(neo.text).toBe(HARBOUR.replace('last', 'last oar'));
});

it('where the save is refused, the card says so with the template in the note and not in the file', async () => {
  library.broken.add('pages.edit');
  await neo.pane.open('inbox/Log.html');
  await turns();
  caretAfter('plain');
  await pick('Sign off');
  await after(800);
  expect(saving()).toBe('Not saved');
  expect(seen('.hoard-note-card')).toContain('Your change was not saved');
  expect(inFile('inbox/Log.html')).toBe(LOG);
  library.broken.clear();
  await neo.press('Save again');
  expect(inFile('inbox/Log.html')).toContain('keeper');
  expect(saving()).toMatch(/^Saved/);
});

it('a note begun for one is said not to be made until its file is, and then to be saved', async () => {
  await neo.pane.start();
  await turns();
  library.broken.add('pages.create');
  await pick('Sign off');
  expect(neo.line).toBe('Making this note in inbox…');
  await after(800);
  expect([saving(), neo.alert]).toEqual(['Not saved', 'This note was not made: the server does not answer. Your words are kept on this computer.']);
  expect(inFile(neo.shown!)).toBe('');
  library.broken.clear();
  neo.typeAtEnd(' Oars');
  for (let n = 0; n < 3; n++) await after(1000); // made first, and then the words typed since
  expect(inFile(neo.shown!)).toBe(neo.text);
  expect(neo.text).toContain('keeper Oars');
  expect([saving(), seen('.hoard-note-card')]).toEqual([expect.stringMatching(/^Saved/), '']);
});

it('where the words typed for one that did not go in get no file either, both are said', async () => {
  await neo.pane.start();
  await turns();
  const go = library.hold('pages.read');
  await pick('Sign off', async () => {
    document.querySelector<HTMLTextAreaElement>('.typed-ahead')!.value = 'Oars';
    library.broken.add('pages.read');
    library.broken.add('pages.create');
    await go();
  });
  expect(told).toEqual(['“Sign off” could not be read, so nothing went in: the server does not answer. The new note, “Sign off 2026-12-24”, was not made: the server does not answer. What you typed is kept. Choose Open it, beside your notes, to go on with it.']);
});
