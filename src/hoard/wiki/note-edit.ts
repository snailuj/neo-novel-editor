// An ordinary HTML note in the page column: the note editor (src/note-editor) holds it from
// the moment it is shown, reads as the page does, and changes only the bytes the writer edits.
// What is typed is saved a moment later as the writer's, on the librarian's notes too: a note
// says whose it is above its text, and a change typed there is the writer's choice. Its
// comments and suggestions stand in the same text (marks/note-words.ts, marks/note-signs.ts).
//
//   the note is      | typing    | a save      | changed elsewhere | raw HTML  | another page
//   live preview     | saved     | stays       | merged in, or     | raw       | saved, closed
//                    | in 0.8 s  |             | waits for a choice|           |
//   raw HTML         | the same  | stays       | the same          | live      | saved, closed;
//                    |           |             |                   |           | next opens live
//   waiting, choice  | kept      | none until  | the choice is of  | either    | words kept,
//                    |           | it is made  | the newest text   |           | asked again
//   not saved        | tried     | why is said,| the same as live  | either    | words kept
//                    | again     | words stay  |                   |           |
//   cannot be shown  | in raw HTML from the start, and why is said                      | as raw HTML
//
// Read first on a phone (held upright and touched, PHONE_READS): a note in live preview opens with
// no caret and no keyboard. Wider, or with a pointer, it is typed in as above.
//
//   the note is | Edit     | Done          | window widens | window narrows       | another note
//   read        | typed in | -             | typed in      | -                    | opens read
//   typed in    | -        | read, saved   | stays         | stays if Edit was    | opens read
//               |          |               |               | pressed or the       |
//               |          |               |               | keyboard is in it    |
//   raw HTML    | typed in, and the note stays so when it is shown as it reads again
//
// Rules:
// - Turning-Takes-No-Keyboard: a note that someone is typing in is never turned to reading;
// - Nothing-Typed-Is-Lost: a save that cannot be made leaves the words in the editor, or
//   kept for the note until it is next shown (on this computer, past a restart), and says why;
// - Never-Write-Over: a change made to the file elsewhere is merged in when it is in
//   another place (note-merge.ts), and otherwise waits for the writer to choose;
// - Sent-Is-Not-Unsaved: words whose save was sent as NEO closed, with no answer, may be in the
//   file or have been and gone since. Found there they are done with. Gone, they are put back
//   only if the writer says so. Where that cannot be told, or both changes cannot be had, the
//   note stays as its file has it and the words stand beside it until the writer removes them;
// - Half-A-Link-Is-Not-Saved: while a link is being typed, the file has the note as it would be
//   were that left now (getSettled), and the editor keeps it as it is typed (getDoc);
// - Found-Or-Offered: a line typed in one of NEO's own pages is let go only when that very line is
//   in the page's file, and two alike only when two are. Nothing is concluded from another line, or
//   from the save it went with. A line that was saved and then changed elsewhere may be offered
//   again, which does no harm, and the words above the page are true of it too;
// - Opened-Is-Not-Changed: a note opened and left untouched is not written, and opening it takes no
//   focus and moves nothing on the page.
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { hrefTo, isHtmlNote, noteHref, pathFrom } from '../../librarian/html-note.ts';
import { key } from '../../librarian/links.ts';
import { createHtmlEditor, type HtmlEditor, type Mode, type NoteHost, type NoteRef } from '../../note-editor/index.ts';
import { leaveDraft } from '../../note-editor/leaving.ts';
import { onPress } from '../../note-editor/press.ts';
import { readText, spotAt } from '../marks/note-places.ts';
import { noteSigns, titled, type Refused } from '../marks/note-signs.ts';
import { noteWords, type Chosen, type Placed } from '../marks/note-words.ts';
import { match } from '../names/match.ts';
import type { KnownProperties, NameRow, NamesAnswer } from '../names/types.ts';
import { titleOf } from '../pages/identity.ts';
import { t } from '../say.ts';
import { openOutside } from '../web-link.ts';
import type { Spot } from './edit.ts';
import { onLeaving } from './leaving.ts';
import { resolverOf } from './links.ts';
import type { Listed } from './tree.ts';
import { followed } from './note-lines.ts';
import { merge, pickUp, standing } from './note-merge.ts';
import { noteProperties } from './note-properties.ts';
import { asksUndo, showChange } from './page-undo.ts';
import type { ShownPage } from './pane.ts';
import { saveWarning, type Warnings } from './save-warning.ts';

/** What became of a save: written, the file's own text where another change stands in the way, or why not. */
export type NoteSaved = { html: string } | { conflict: string } | { why: string };

/** What the page's menu, its keys and a search do with the note shown. */
export interface NoteView {
  /** Whether it is shown as its HTML; null while no note is shown. */
  raw(): boolean | null;
  setRaw(on: boolean): void;
  /** Marks words of the note and brings them to the middle; false when it cannot. */
  find(spot: Spot): boolean;
}

interface Pane {
  body: HTMLDivElement;
  /** A link followed: a stored page by its address, or a page by its title. */
  go(target: string, missing: () => void): Promise<void>;
  /** The list the page shown was drawn against. */
  library(): readonly Listed[];
  noteView(view: NoteView): void;
  /** Puts a control of the note shown in the page's toolbar. */
  head(control: HTMLElement): void;
  beforeLeave(fn: () => Promise<void>): void;
  held(): Promise<void>;
  /** Where the page stands, and the page it is to show there (places.ts). */
  readonly place?: { trail: { readonly current: string | null } };
}

export interface NoteEditOptions extends Warnings {
  /** The library's name, which words are kept under (vault.ts). */
  vault: string;
  page(): ShownPage | null;
  isLibrarians(id: string): boolean;
  /** The note written as the writer's, from what it was to what it is. */
  save(id: string, before: string, after: string): Promise<NoteSaved>;
  /** The editor's text was opened, read again, saved or closed: what is placed by it is placed again. */
  changed(): void;
  /** The writer came to words that have a card, or left them; and asked for the card itself. */
  chose(chosen: Chosen | null): void;
  toCard(): boolean;
  /** Where a card standing over the text begins, in the window; null for none. */
  covered(): number | null;
  tell(text: string): void;
}

interface Session {
  id: string;
  title: string;
  editor: HtmlEditor;
  /** The file as last read or written, which what is typed is a change to. */
  base: string;
  /** The file's own text, while it and what was typed cannot both be kept. */
  conflict: string | null;
  /** What was last sent to be saved, until it is known whether the file took it. */
  sent?: string;
  /** The writer had words put back that were gone from the file, and that save is not made yet. */
  putBack?: boolean;
  /** The writer asked to type in it, or was typing as the window narrowed: a phone does not turn it to reading. */
  typing?: boolean;
}

/** What the writer is told of an edit that was not made. */
const NOT_MADE: Record<Refused, () => string> = {
  split: () => t('That would cut a suggestion in two. Accept or decline it first, or type beside it.'),
  format: () => t('That would leave a suggestion that cannot be accepted or declined. Accept or decline it first, or select other words.'),
  title: () => t('That would change the heading that says this note\'s title, which is not shown here. Show the note\'s raw HTML to change it.'),
};

const SAVE_AFTER = 800;
/** Time for the look at the disk that asking for the notes sets off. */
const LOOK_AGAIN = 1000;
/** How many notes opened lately are remembered, to be offered first. */
const RECENT = 50;
const MAC = /Mac/.test(navigator.platform);
/** A window with room for one side (notes-screen.js), worked by a finger. */
const PHONE_READS = '(max-width: 699.98px) and (pointer: coarse)';
/** Pixels of the page's side that its toolbar covers. */
const UNDER_BAR = 52;

const button = (className: string, text: string) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  return b;
};

/**
 * The note's new text put in the editor, with the caret still in its own line where that has moved: what is typed next goes there too.
 * It comes before that text is taken for what the editor is based on: should it throw, the next save is still a change to the old text, and writes over nothing.
 */
function bringIn({ view, getDoc, update }: HtmlEditor, text: string) {
  const was = getDoc();
  const { main } = view.state.selection;
  const [anchor, head] = [followed(main.anchor, was, text), followed(main.head, was, text)];
  update(text, anchor === null || head === null ? null : { anchor, head });
}

/** Words typed from `base`. `sent` is what was sent to be saved of them with no answer yet. */
interface Draft { base: string; typed: string; sent?: string }

/** A line typed in one of NEO's own pages, and how many that read like it the page has once it has this one. */
export interface TypedLine { text: string; of: number }

/** The lines that a page's file does not have, each looked for by itself. Of two alike, one there is enough for one. */
function missingFrom(html: string, lines: readonly TypedLine[]): TypedLine[] {
  const there = new Map<string, number>();
  for (const { textContent } of new DOMParser().parseFromString(html, 'text/html').querySelectorAll('p')) there.set(textContent, (there.get(textContent) ?? 0) + 1);
  const needs = new Map<string, number>();
  return lines.flatMap(({ text, of }) => {
    const n = Math.max(of, (needs.get(text) ?? 0) + 1);
    needs.set(text, n);
    return n > (there.get(text) ?? 0) ? [{ text, of: n }] : [];
  });
}

/**
 * Words of a note's that are not in its file, by the note's id, kept on this computer for one
 * library past a restart. Another window may keep its own in the same place, so each write
 * reads what is there and changes only the notes this one kept or dropped.
 */
export function keptWords<T>(name: string, vault: string) {
  const own = `${name} ${vault}`;
  const read = (key: string): [string, T][] => {
    try {
      return Object.entries(JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, T>);
    } catch (err) {
      console.warn('hoard: page column: the unsaved words kept from before did not read', err);
      return [];
    }
  };
  // those under the bare name were kept before a library had one of its own
  const old = read(name);
  const drafts = new Map<string, T>([...read(own), ...old]);
  // the notes changed here since the store last took a write
  const due = new Set(old.map(([id]) => id));
  const write = () => {
    try {
      const there = new Map(read(own));
      for (const id of due) {
        if (drafts.has(id)) there.set(id, drafts.get(id)!);
        else there.delete(id);
      }
      if (there.size) localStorage.setItem(own, JSON.stringify(Object.fromEntries(there)));
      else localStorage.removeItem(own);
      localStorage.removeItem(name);
      due.clear();
    } catch (err) {
      console.warn('hoard: page column: unsaved words are kept only until NEO closes', err);
    }
  };
  if (localStorage.getItem(name) !== null) write();
  return {
    get: (id: string) => drafts.get(id),
    ids: () => [...drafts.keys()],
    keep(id: string, draft: T) { drafts.set(id, draft); due.add(id); write(); },
    drop(id: string) { if (drafts.delete(id)) { due.add(id); write(); } },
  };
}

const noNote = () => t('There is no note at that link yet.');

type NoteLinks = Pick<NoteHost, 'linkExists' | 'openLink' | 'noteNamed' | 'noteAt' | 'openName' | 'suggestNotes'>;

/** What `make` makes of a list, once for each list and not for each link drawn. */
function onceFor<List, Made>(make: (list: List) => Made): (list: List) => Made {
  let last: { list: List; made: Made } | null = null;
  return (list) => (last?.list === list ? last : (last = { list, made: make(list) })).made;
}

/** The other names that only one note goes by, by their link key. */
function aliasIndex(names: readonly NameRow[]): Map<string, { id: string; alias: string } | null> {
  const byKey = new Map<string, { id: string; alias: string } | null>();
  for (const { id, aliases } of names) {
    for (const alias of aliases) {
      const held = byKey.get(key(alias));
      if (held?.id !== id) byKey.set(key(alias), held === undefined ? { id, alias } : null);
    }
  }
  return byKey;
}

/** Where a note's links lead, an `<a>` by its address and a typed [[name]] by its note's title or other name, and the notes to offer for one. */
export function noteLinks(o: {
  from(): string | null;
  pages(): readonly Listed[];
  /** The notes by all their names. */
  names(): readonly NameRow[];
  /** The ids of the notes opened lately, the last first. */
  recent(): readonly string[];
  open(id: string): void;
  tell(text: string): void;
  /** A link that is not to a note. */
  outside(href: string): void;
}): NoteLinks {
  const titlesOf = onceFor((pages: readonly Listed[]) => resolverOf(pages));
  const aliasesOf = onceFor(aliasIndex);
  const named = (name: string): { id: string; alias?: string } | null => {
    const id = titlesOf(o.pages()).get(name);
    return id === undefined ? (aliasesOf(o.names()).get(key(name)) ?? null) : { id };
  };
  const refTo = (id: string): NoteRef =>
    ({ title: titleOf(id), href: hrefTo(o.from() ?? '', id), detail: id.split('/').slice(0, -1).join(' / ') });
  // no address is followed or checked until the editor has its note
  const pageAt = (href: string): string | null => {
    const from = o.from();
    const to = from === null ? null : noteHref(href);
    return to ? pathFrom(from!, to.file) : null;
  };
  const listed = (id: string) => o.pages().some((page) => page.id === id);
  const linkExists = (href: string) => {
    const id = pageAt(href);
    return id === null || listed(id);
  };
  return {
    linkExists,
    openLink: (href) => {
      const id = pageAt(href);
      if (!id) o.outside(href);
      else if (!linkExists(href)) o.tell(noNote());
      else o.open(id);
    },
    noteNamed: (name) => {
      const found = named(name);
      return found && { ...refTo(found.id), ...(found.alias !== undefined && { alias: found.alias }) };
    },
    noteAt: (href) => {
      const id = pageAt(href);
      return id !== null && listed(id) ? refTo(id) : null;
    },
    openName: (name) => {
      const found = named(name);
      if (found) o.open(found.id);
      else o.tell(noNote());
    },
    suggestNotes: (query) => {
      const rows = o.names().filter((row) => row.id !== o.from());
      return match(rows, query, { recent: o.recent() })
        .map(({ row, alias, ranges }) => ({ ...refTo(row.id), ...(alias !== null && { alias }), ...(ranges.length > 0 && { ranges }) }));
    },
  };
}

/** A line of a note as it reads. */
const asRead = (html: string) => (new DOMParser().parseFromString(html, 'text/html').documentElement.textContent ?? '').trim();

export function startNoteEdit(neo: NeoApiV5, pane: Pane, o: NoteEditOptions) {
  let session: Session | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> = Promise.resolve();
  let pages: readonly Listed[] = [];
  let drawnBy: readonly Listed[] = pages;
  let names: readonly NameRow[] = [];
  let revision: number | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  /** The notes shown in the pane, the last first. */
  let recent: string[] = [];
  const kept = keptWords<Draft>('hoard-note-drafts', o.vault);
  /** Lines typed that a note may lack, as they read. */
  const beside = keptWords<TypedLine[] | string>('hoard-note-beside', o.vault);
  /** What was typed in one of NEO's own pages since it was drawn, and is not known to be saved. */
  const typedIn = keptWords<TypedLine[]>('hoard-page-lines', o.vault);
  // those of the page shown were just refused, so they stand beside it though it could not be drawn again
  let refused = false;

  const mode = document.createElement('div');
  mode.className = 'hoard-note-mode';
  const text = document.createElement('p');
  text.className = 'hoard-pane-mode-text';
  const live = button('hoard-note-live', t('Show live preview'));
  const mine = button('hoard-note-choice', 'Keep what I typed');
  const theirs = button('hoard-note-choice', 'Use the file\'s text');
  mode.append(text, live, mine, theirs);
  mode.hidden = true;
  const box = document.createElement('div');
  box.className = 'hoard-note-editor';
  box.hidden = true;
  const aside = document.createElement('section');
  aside.className = 'hoard-note-beside';
  aside.hidden = true;
  const asideWhy = document.createElement('p');
  asideWhy.className = 'hoard-pane-mode-text';
  const asideWords = document.createElement('div');
  asideWords.className = 'hoard-note-beside-words';
  asideWords.tabIndex = 0;
  asideWords.setAttribute('role', 'textbox');
  asideWords.setAttribute('aria-readonly', 'true');
  asideWords.setAttribute('aria-multiline', 'true');
  asideWords.setAttribute('aria-label', 'What you typed');
  const remove = button('hoard-note-remove', 'Remove these words');
  const keepThem = button('hoard-note-remove', 'Leave them here');
  const removeNow = button('hoard-note-remove', 'Remove them for good');
  aside.append(asideWhy, asideWords, remove, keepThem, removeNow);
  pane.body.before(mode, aside);
  pane.body.after(box);

  // ---- reading first on a phone -------------------------------------------------------
  const onPhone = window.matchMedia(PHONE_READS);
  const toggle = button('hoard-col-button hoard-note-toggle', '');
  toggle.hidden = true;
  pane.head(toggle);
  const readsOnly = (at: Session) => onPhone.matches && !at.typing && at.editor.getMode() === 'live';

  /** The button, there while a phone shows a note as it reads, and named for what it would do. */
  function drawToggle() {
    toggle.hidden = !(session && onPhone.matches && session.editor.getMode() === 'live');
    toggle.textContent = session?.typing ? t('Done') : t('Edit');
  }

  /** The editor locked or opened as the note now stands, and the page drawn by it. */
  function lock() {
    if (session) session.editor.setReadOnly(readsOnly(session));
    refresh();
  }

  /** The first place in sight in a note whose caret is out of it, or null while it is in sight. `under` pixels at the top are covered. */
  function seenFrom(view: EditorView, under = 0): number | null {
    const { top, bottom } = (box.closest('.hoard-col-scroll') ?? document.body).getBoundingClientRect();
    const caret = view.coordsAtPos(view.state.selection.main.head);
    if (caret && caret.top >= top + under && caret.bottom <= bottom) return null;
    return view.posAtCoords({ x: box.getBoundingClientRect().left + 1, y: Math.max(top + under, box.getBoundingClientRect().top) + 1 }, false);
  }

  // the rest of a double press is dropped (press.ts), and does not take the keyboard from the text
  toggle.addEventListener('mousedown', (e) => { if (e.detail > 1) e.preventDefault(); });
  // within the press, or a phone brings up no keyboard
  onPress(toggle, () => {
    const at = session;
    if (!at) return;
    at.typing = !at.typing;
    // a word being composed ends as the focus goes, which the editor cannot take in while it is being locked
    const { activeElement } = document;
    if (!at.typing && activeElement instanceof HTMLElement && box.contains(activeElement)) activeElement.blur();
    lock();
    // what was typed is saved as the keyboard leaves the text, as anywhere else
    if (!at.typing) return;
    const anchor = seenFrom(at.editor.view, UNDER_BAR);
    if (anchor !== null) at.editor.view.dispatch({ selection: { anchor } });
    at.editor.focus();
  });
  onPhone.addEventListener('change', () => {
    if (session && onPhone.matches && box.contains(document.activeElement)) session.typing = true;
    lock();
  });

  /** The notes there are, offered by title until their other names are read. */
  function know(list: readonly Listed[]) {
    pages = list;
    if (revision === undefined) names = pages.map(({ id, title }) => ({ id, title, folder: '', aliases: [], words: 0, mtime: 0 }));
  }

  const readPages = async () => {
    know(await neo.invoke('pages.list') as Listed[]);
  };

  /** Reads the notes by all their names, if they have changed, and draws the links by them. */
  async function readNames() {
    const now = await neo.invoke('pages.names', revision === undefined ? {} : { since: revision }) as NamesAnswer;
    if (!now.rows) return;
    await readPages();
    ({ revision, rows: names } = now);
    session?.editor.notesChanged();
  }

  /** Asked twice: the answer comes from what is known, and only then is the disk looked at. */
  function readNotes() {
    const read = () => { readNames().catch((err: unknown) => { console.warn('hoard: page column: the notes to link to did not list', err); }); };
    read();
    clearTimeout(again);
    again = setTimeout(read, LOOK_AGAIN);
  }

  /** The lines beside a page. They were kept as one text before each was looked for by itself. */
  function linesBeside(id: string): TypedLine[] {
    const lines = beside.get(id) ?? [];
    return typeof lines === 'string' ? lines.split('\n').map((text) => ({ text, of: 1 })) : lines;
  }

  function keepBeside(id: string, lines: TypedLine[]) {
    if (lines.length) beside.keep(id, lines);
    else beside.drop(id);
  }

  /** The words to show beside a page. */
  const besideNow = (id: string) => [...linesBeside(id), ...(refused && typedIn.get(id) || [])].map(({ text }) => text).join('\n');

  /** `follow`: words now beside the page are scrolled to. */
  function refresh(follow = true) {
    const page = o.page();
    const conflicting = typeof session?.conflict === 'string';
    const isNote = !!page && isHtmlNote(page.html);
    const raw = session?.editor.getMode() === 'source';
    box.hidden = !session;
    pane.body.hidden = !!session;
    drawToggle();
    live.hidden = !raw;
    mine.hidden = theirs.hidden = !conflicting;
    mode.classList.toggle('waiting', conflicting);
    text.textContent = [
      isNote && o.isLibrarians(page.id) ? t('The librarian\'s note. A change you make here is yours, and the history says so.') : '',
      raw ? t('This is the note\'s HTML. It saves as you type.') : '',
    ].filter(Boolean).join(' ');
    mode.hidden = !text.textContent && !conflicting;
    aside.setAttribute('aria-label', isNote ? 'Words you typed before NEO closed' : 'Words you typed that NEO cannot find in this page');
    const words = page && besideNow(page.id);
    aside.hidden = !words;
    const other = asideWords.textContent !== (words ?? '');
    if (other) {
      asideWords.textContent = words ?? '';
      removing(false);
    }
    if (follow && other && words) inView();
    properties.refresh();
  }

  /** The second step of removing the words beside a note, or back from it. */
  function removing(on: boolean) {
    remove.hidden = on;
    keepThem.hidden = removeNow.hidden = !on;
    if (on) {
      asideWhy.textContent = 'Remove these words? They are kept nowhere else.';
      return;
    }
    asideWhy.textContent = !isHtmlNote(o.page()?.html ?? '')
      ? 'You typed this here, and NEO cannot find it in the page\'s file as it is now. It may not have been saved, or the page may have been changed somewhere else since. Copy what you need.'
      : 'NEO closed as this note was being saved, and the note was changed somewhere else since. This is what you typed last. Some of it may be in the note already. Copy what you need.';
  }
  removing(false);

  /**
   * The words beside a note scrolled to: its buttons first, where there is not room for all of it.
   * Not from under a writer who is typing. Done at once, so that a page opened at a place in it
   * goes there after.
   */
  function inView() {
    if (document.activeElement?.closest('.hoard-note-editor, textarea')) return;
    aside.scrollIntoView({ block: 'nearest' });
    (remove.hidden ? removeNow : remove).scrollIntoView({ block: 'nearest' });
  }

  // ---- links --------------------------------------------------------------------------
  const host: NoteHost = {
    // as in the pane's lines, nothing in a note is loaded
    resourceUrl: () => null,
    ...noteLinks({
      // the editor asks as it starts too, for the page shown
      from: () => session?.id ?? o.page()?.id ?? null,
      pages: () => pages,
      names: () => names,
      recent: () => recent,
      open: (id) => { pane.go(id, () => { o.tell(noNote()); }); },
      tell: o.tell,
      outside: (href) => { openOutside(neo, href, o.tell); },
    }),
    readNotes,
    tell: o.tell,
  };

  const words = noteWords({ chose: o.chose, toCard: o.toCard });

  const properties = noteProperties({
    note: () => session && { id: session.id, editor: session.editor, waits: session.conflict !== null },
    known: () => neo.invoke('pages.properties') as Promise<KnownProperties>,
    host, folded: () => onPhone.matches, tell: o.tell,
  });
  aside.after(properties.element);

  // ---- saving -------------------------------------------------------------------------
  const nothingToSave = (at: Session) => at.conflict === null && at.sent === undefined && at.editor.getSettled() === at.base;
  // words taken out again after their save failed are not kept from then
  const keep = (at: Session) => (nothingToSave(at) ? kept.drop(at.id) : kept.keep(at.id, { base: at.base, typed: at.editor.getSettled(), sent: at.sent }));
  // NEO is closing: each save's words are kept before it goes, as its answer may never come
  /** How many saves sent on leaving have no answer yet. */
  let leaving = 0;

  const CHANGED = 'This note was changed somewhere else, in the same place you were typing. Nothing has been written over. Choose which text to keep.';
  const GONE = 'NEO closed as this note was being saved, and what you typed last is not in it now. Nothing has been written over. Choose which text to keep.';

  function stand(at: Session, conflict: string, why = CHANGED) {
    at.conflict = conflict;
    keep(at);
    refresh();
    o.warn(why);
  }

  /** What one of NEO's own pages is not known to have, in place of what was kept since it was drawn. */
  function keepTyped(id: string, lines: TypedLine[], isRefused: boolean) {
    if (lines.length) typedIn.keep(id, lines);
    else typedIn.drop(id);
    refused = isRefused;
    // the writer may be typing further down the page
    refresh(false);
  }

  /** A page's file read: what was typed in it is there, or beside it from now on. */
  function settle({ id, html }: { id: string; html: string }) {
    const lines = [...linesBeside(id), ...typedIn.get(id) ?? []];
    if (!lines.length) return;
    // kept there before it goes from here, as NEO may be closing; a note's have no place in it (note-merge.ts)
    keepBeside(id, isHtmlNote(html) ? lines : missingFrom(html, lines));
    typedIn.drop(id);
  }

  /** One of NEO's own pages, shown, was saved, with these lines in it that its file was not known to have. */
  function saved(lines: TypedLine[]) {
    const { id, html } = o.page()!;
    // apart, so that words beside the page typed in it again are let go
    keepBeside(id, [linesBeside(id), lines].flatMap((some) => missingFrom(html, some)));
    refresh(false);
  }

  /** A note's kept words, brought to its file, which reads `html`: what is left to put in the note, or nothing. */
  function waitingFor(id: string, html: string): { typed: string; base: string; ask: boolean } | null {
    const waiting = kept.get(id);
    if (!waiting) return null;
    const { base, typed, sent } = waiting;
    if (sent === undefined) {
      if (typed === html) kept.drop(id);
      return typed === html ? null : { typed, base, ask: false };
    }
    const got = pickUp({ base, sent, typed }, html);
    if (got.beside.length) keepBeside(id, [...linesBeside(id), ...got.beside.map((line) => ({ text: asRead(line), of: 1 }))]);
    if (got.text === html) kept.drop(id);
    return got.text === html ? null : { typed: got.text, base: html, ask: got.ask };
  }

  /** The file read again, or a save refused, while words that may have been in it are in the editor. */
  function askAgain(at: Session, html: string) {
    keep(at);
    const waiting = waitingFor(at.id, html);
    bringIn(at.editor, waiting?.typed ?? html);
    at.base = html;
    at.conflict = null;
    at.sent = undefined;
    at.putBack = false;
    refresh();
    o.changed();
    o.warn('');
    if (waiting?.ask) ask(at);
    else if (waiting) later();
  }

  /** The editor holds words that had gone from the file: they go back only if the writer says so. */
  function ask(at: Session) {
    at.sent = at.editor.getSettled();
    stand(at, at.base, GONE);
  }

  /** What the file now holds taken into the editor, with whatever was typed since `sent`. */
  function take(at: Session, sent: string, html: string) {
    // the file has had this much, and until the rest of it is in the editor what is typed is a change to this
    at.base = sent;
    const typed = at.editor.getDoc();
    const now = merge(sent, typed, html) ?? merge(sent, at.editor.getSettled(), html);
    if (now === null) {
      stand(at, html);
      return;
    }
    if (now !== typed) bringIn(at.editor, now);
    at.base = html;
    kept.drop(at.id);
    if (at.editor.getSettled() !== html) later();
    o.changed();
  }

  const warning = saveWarning(o);
  const touched = window.matchMedia('(pointer: coarse)');
  // on a phone the note may be locked by now, or be before the words are read
  const notSaved = (why: string) => warning.failed(touched.matches
    ? t('Your change was not saved: {why}. It is still in the note. NEO tries again when the connection returns, when you type more and when you leave the note.', { why })
    : t('Your change was not saved: {why}. It is still in the editor; type again to retry.', { why }));

  async function round() {
    const at = session;
    if (!at) return;
    if (at.conflict !== null) {
      keep(at);
      return;
    }
    // a rename or move under way gives the note its new id first
    await pane.held();
    const sent = at.editor.getSettled();
    if (sent === at.base) {
      keep(at);
      warning.saved();
      return;
    }
    at.sent = sent;
    if (leaving) keep(at);
    const saved = await o.save(at.id, at.base, sent);
    if ('conflict' in saved && at.putBack) {
      askAgain(at, saved.conflict);
      return;
    }
    at.sent = undefined;
    if ('html' in saved) {
      at.putBack = false;
      warning.saved();
      take(at, sent, saved.html);
    } else if ('conflict' in saved) stand(at, saved.conflict);
    else {
      keep(at);
      notSaved(saved.why);
    }
  }

  function flush(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    saving = saving.then(round).catch((err: unknown) => {
      console.warn('hoard: page column: a note did not save', err);
      if (session) {
        session.sent = undefined;
        keep(session);
      }
      notSaved(err instanceof Error ? err.message : String(err));
    });
    return saving;
  }

  function later() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { flush(); }, SAVE_AFTER);
  }

  /** Words kept as NEO closed that the file has, which do not wait. */
  async function dropSaved() {
    for (const id of typedIn.ids()) {
      const typed = typedIn.get(id);
      const file = await neo.invoke('pages.read', { id }) as { html: string } | null;
      // the page may have been shown meanwhile, and typed in
      if (file && typedIn.get(id) === typed) settle({ id, html: file.html });
    }
    for (const id of kept.ids()) {
      const file = await neo.invoke('pages.read', { id }) as { html: string } | null;
      const draft = kept.get(id);
      if (!file || !draft || session?.id === id) continue;
      const { base, sent, typed } = draft;
      if (typed === file.html || (sent === typed && standing(base, sent, file.html) === 'in')) kept.drop(id);
    }
  }
  dropSaved().catch((err: unknown) => { console.warn('hoard: page column: the words kept from before were not checked against their notes', err); });

  // the caret's line is kept above a card that stands over the foot of the column
  const clearOfCard = EditorView.scrollMargins.of(() => {
    const top = o.covered();
    const scroller = top === null ? null : box.closest('.hoard-col-scroll');
    return scroller ? { bottom: Math.max(0, scroller.getBoundingClientRect().bottom - top!) } : null;
  });

  // ---- opening and closing ------------------------------------------------------------
  function start(page: ShownPage, typed = page.html, base = page.html) {
    const from = performance.now();
    const make = (mode: Mode) => createHtmlEditor(box, {
      doc: base, host, mode, label: `Text of ${page.title}`, readOnly: mode === 'live' && onPhone.matches,
      extensions: [noteSigns(page.title, (why) => { o.tell(NOT_MADE[why]()); }), words.extension, properties.extension, clearOfCard],
      onChange: () => { if (session) later(); },
    });
    let editor: HtmlEditor;
    try {
      editor = make('live');
    } catch (err) {
      console.warn('hoard: page column: a note did not open in live preview', err);
      box.replaceChildren();
      editor = make('source');
      o.warn(t('This note could not be shown as it reads: {why}. Its HTML is shown instead, and you can change it here.', { why: err instanceof Error ? err.message : String(err) }));
    }
    if (typed !== base) editor.update(typed);
    session = { id: page.id, title: page.title, editor, base, conflict: null };
    words.started(editor.view);
    readNotes();
    refresh();
    o.changed();
    console.info('hoard: page column: a note opened', { id: page.id, letters: base.length, mode: editor.getMode(), ms: Math.round(performance.now() - from) });
  }

  /** The editor closed. Words the file does not have are kept for the note. */
  function close() {
    if (!session) return;
    properties.leave();
    const { editor, base } = session;
    if (editor.getSettled() !== base) keep(session);
    session = null;
    words.clear();
    editor.destroy();
    refresh();
    o.changed();
  }

  /** A note shown, with the words kept for it. */
  function open(page: ShownPage) {
    const waiting = waitingFor(page.id, page.html);
    start(page, waiting?.typed, waiting?.base);
    if (waiting?.ask) ask(session!);
    else if (waiting) take(session!, waiting.base, page.html);
  }

  async function choose(useMine: boolean) {
    const at = session;
    if (!at || at.conflict === null) return;
    bringIn(at.editor, useMine ? at.editor.getDoc() : at.conflict);
    at.base = at.conflict;
    at.conflict = null;
    at.putBack = useMine && at.sent !== undefined;
    at.sent = undefined;
    // the writer's own words stay kept until they are saved
    if (!useMine) kept.drop(at.id);
    refresh();
    o.changed();
    o.warn('');
    at.editor.focus();
    await flush();
  }

  /** The note as its HTML or as it reads, with the caret where it was and that line, or the one at the top, still in sight. */
  function setRaw(on: boolean) {
    if (!session || (session.editor.getMode() === 'source') === on) return;
    const { editor } = session;
    const view = editor.view;
    // before the places are taken that it can move
    leaveDraft(view);
    const at = seenFrom(view);
    editor.setMode(on ? 'source' : 'live');
    // the raw HTML is for typing in, and the note stays so after it
    session.typing = true;
    lock();
    view.dispatch({ effects: EditorView.scrollIntoView(at ?? view.state.selection.main.head, { y: at === null ? 'nearest' : 'start' }) });
    editor.focus();
  }
  live.addEventListener('click', () => { setRaw(false); });
  pane.noteView({
    raw: () => (session ? session.editor.getMode() === 'source' : null),
    setRaw,
    find: (spot) => !!session && words.find(session.editor.view, spot),
  });
  const chosen = (useMine: boolean) => () => {
    choose(useMine).catch((err: unknown) => {
      console.warn('hoard: page column: the text chosen for a note did not open', err);
      o.warn(`The text you chose could not be shown: ${err instanceof Error ? err.message : String(err)}. Nothing has been written over. Try again.`);
    });
  };
  mine.addEventListener('click', chosen(true));
  theirs.addEventListener('click', chosen(false));
  remove.addEventListener('click', () => { removing(true); keepThem.focus(); inView(); });
  keepThem.addEventListener('click', () => { removing(false); remove.focus(); inView(); });
  removeNow.addEventListener('click', () => {
    const page = o.page();
    if (page) {
      beside.drop(page.id);
      typedIn.drop(page.id);
    }
    refresh();
    if (!session) pane.body.focus();
    else if (session.conflict === null) session.editor.focus();
    else mine.focus();
  });
  box.addEventListener('focusout', () => { if (timer) flush(); });
  window.addEventListener('blur', () => { if (timer) flush(); });
  // NEO is closing, or the window is, or it is out of sight: the save goes now, but its answer may
  // never come, so the words are kept as well. A save that does answer drops them. A window that
  // closes says so in more than one way: the saves wait for each other, so a later one finds
  // nothing left to write.
  onLeaving(() => {
    if (!session) return;
    properties.leave();
    keep(session);
    if (nothingToSave(session)) return;
    leaving++;
    flush().finally(() => { leaving--; });
  });
  const leave = () => {
    properties.leave();
    return session ? flush() : saving;
  };
  // the same note read again is not left, and what is half typed over it stays as it is
  pane.beforeLeave(() => (session && pane.place?.trail.current === session.id ? flush() : leave()));
  neo.on('book-close', leave);

  /** Whether a key puts a letter in HTML shown as such: the whole note's, or that of a piece of it. */
  const isMarkup = (e: KeyboardEvent) => {
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey) return false;
    const at = getSelection()?.focusNode;
    return !!(at instanceof Element ? at : at?.parentElement)?.closest('.hne-source, .hne-source-block');
  };

  // The window's own chords act on the open book (undo of its structure, placeholder, bold
  // by its rules), so the editor takes the ones it knows first, from the window. Esc closes
  // the editor's list of notes; otherwise it is NEO's, which puts the writer back on the
  // note's row, or in the book. Nothing closes.
  window.addEventListener('keydown', (e) => {
    if (!session || e.isComposing || !(e.target instanceof Node) || !box.contains(e.target)) return;
    // NEO's typography, which answers a key anywhere, would curl the quotes of an attribute and
    // make a comment's dashes one
    if (isMarkup(e)) {
      e.stopPropagation();
      return;
    }
    const chord = (e.metaKey || (e.ctrlKey && !MAC)) && !/^(?:Arrow|Home|End|Page)/.test(e.key);
    if (e.key !== 'Escape' && !chord) return;
    if (!runScopeHandlers(session.editor.view, e, 'editor')) return;
    e.preventDefault();
    e.stopPropagation();
    // its own history, which sends no beforeinput
    if (asksUndo(e) && !properties.still()) showChange(session.editor.view.contentDOM);
  }, true);

  /** The pane shows a page, or none: the same note takes in what the file now holds; another closes it. */
  function shown() {
    const page = o.page();
    if (page && recent[0] !== page.id) recent = [page.id, ...recent.filter((id) => id !== page.id)].slice(0, RECENT);
    refused = false;
    // one read since for the writer is newer
    if (pane.library() !== drawnBy) know(drawnBy = pane.library());
    if (page) settle(page);
    if (session) words.find(session.editor.view, null);
    if (session && page?.id === session.id) {
      if (session.title !== page.title) session.editor.view.dispatch({ effects: titled.of(page.title) });
      session.title = page.title;
      if (session.conflict === null) take(session, session.base, page.html);
      else if (session.sent !== undefined && page.html !== session.conflict) askAgain(session, page.html);
    } else {
      close();
      if (page && isHtmlNote(page.html)) open(page);
    }
    refresh();
  }

  /** The note renamed or moved: what is kept by its id follows it. */
  function renamed(from: string, to: string) {
    if (session?.id === from) session.id = to;
    recent = recent.map((id) => (id === from ? to : id));
    const waiting = kept.get(from);
    if (waiting) { kept.drop(from); kept.keep(to, waiting); }
    const words = beside.get(from);
    if (words) { beside.drop(from); beside.keep(to, words); }
    const typed = typedIn.get(from);
    if (typed) { typedIn.drop(from); typedIn.keep(to, typed); }
  }

  return {
    shown,
    refresh,
    renamed,
    flush,
    keepTyped,
    saved,
    /** For the note's commands (note-commands.ts). */
    editor: () => session?.editor ?? null,
    setRaw,
    properties,
    /** The note's text as the editor has it, saved or not; null while no note is open. */
    text: () => session?.editor.getDoc() ?? null,
    /** The same as its file is to have it, with no link half typed in it. */
    settled: () => session?.editor.getSettled() ?? null,
    /** Whether words typed in a note are not in its file, now that a save has been tried: those in the editor, or kept since another page was shown. */
    unsaved: (id: string) => (session?.id === id ? !nothingToSave(session) : kept.get(id) !== undefined),
    /** The file, just written from outside the editor, now holds this. */
    took(html: string) { if (session?.conflict === null) take(session, session.base, html); },
    place(placed: readonly Placed[]) { if (session) words.place(session.editor.view, placed); },
    /** The words of a card, brought into sight. */
    showWords(card: Chosen) { if (session) words.show(session.editor.view, card); },
    /** The writer back in the text, where they were. */
    focus() { session?.editor.focus(); },
    /** A card now stands over the text: the line the writer is on is moved from under it. */
    clear() {
      const view = session?.editor.view;
      if (view?.hasFocus) view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
    },
    /** The writer's selection in the note, by its paragraph and letters. */
    selected() {
      if (!session) return 'none';
      // what is said of the words is kept with those beside them, which no half-typed link may be among
      leaveDraft(session.editor.view);
      const { from, to } = words.selected(session.editor.view);
      return spotAt(session.editor.getDoc(), from, to, readText);
    },
    /** For tests and the console. */
    state: () => ({ editing: session?.id ?? null, conflict: typeof session?.conflict === 'string', pending: !!timer, kept: kept.ids(), text: session?.editor.getDoc() ?? null, beside: besideNow(o.page()?.id ?? '') || null }),
  };
}
