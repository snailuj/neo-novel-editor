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
// A note with no file, begun from a link or gone from under the writer (its states are in note-start.ts):
//
//   the note is      | typing       | all of it out again | its file is there     | another page      | NEO closes
//   not started      | being made   | -                   | that is shown         | nothing is left   | nothing is left
//   being made       | goes in too  | not started         | made elsewhere        | made, then closed | sent, and kept
//   not made         | tried again  | not started         | made elsewhere        | kept, and offered | kept, and offered
//   made elsewhere   | kept         | the file's text     | the choice is of that | kept, asked again | kept, asked again
//   gone             | kept         | kept                | shown; with words, as | kept, and offered | kept, and offered
//                    |              |                     | made elsewhere        |                   |
//
// A file with just the words that were sent is this note, whether or not its answer came.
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
// A note with no file opens typed in, as there is nothing to read, and stays so once its file is made.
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
// - Let-Go-When-Found: the words of a note gone from are looked for in its file as the window is come
//   back to, as another window saves, and as the list is read. They are let go only when every line
//   they changed is there as they have it, counted, by whatever hand;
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
import { key, pageName } from '../../librarian/links.ts';
import { editorAtCaret } from '../../note-editor/cell-state.ts';
import { createHtmlEditor, type HtmlEditor, type Mode, type NoteHost, type NoteRef } from '../../note-editor/index.ts';
import { leaveDraft } from '../../note-editor/leaving.ts';
import { CHOOSING } from '../../note-editor/status-cell.ts';
import { onPress } from '../../note-editor/press.ts';
import { readText, spotAt } from '../marks/note-places.ts';
import { noteSigns, titled, type Refused } from '../marks/note-signs.ts';
import { noteWords, type Chosen, type Placed } from '../marks/note-words.ts';
import { isWritten, readNote, wordsIn } from '../names/facts.ts';
import { match } from '../names/match.ts';
import { isStarted, type KnownProperties, type NameRow, type NamesAnswer } from '../names/types.ts';
import { folderFor, namesFile } from '../pages/file-name.ts';
import { parseId, titleOf } from '../pages/identity.ts';
import { t, why } from '../say.ts';
import { doneInTime, sayingWhenSlow } from '../slow.ts';
import { keysFree } from '../stayed.ts';
import { openOutside } from '../web-link.ts';
import type { Spot } from './edit.ts';
import { onLeaving } from './leaving.ts';
import { resolverOf } from './links.ts';
import type { Listed } from './tree.ts';
import { followed } from './note-lines.ts';
import { linesHold, merge, pickUp } from './note-merge.ts';
import { noteProperties } from './note-properties.ts';
import { namedBy, startLine, startOf, typedOver, wordsOver, type StartAsk, type Unmade } from './note-start.ts';
import { asksUndo, showChange } from './page-undo.ts';
import type { ShownPage } from './pane.ts';
import { startSaveCard } from './save-card.ts';
import { lostLines, SAME_WORDS, savedAt, saveState, shownAs, stillOut, type LostLine } from './save-line.ts';
import { startStatusCells } from './status-cells.ts';
import type { KeptWish } from './status-wishes.ts';

/** What became of a save: written, the file's own text where another change stands in the way, that there is no file any more, or why not. */
export type NoteSaved = { html: string } | { conflict: string } | { gone: true } | { why: string };
/** What became of a new file: it is there with the words sent, or with others, or it was not made. */
export type NoteMade = { html: string } | { found: string } | { why: string };

/** What the page's menu, its keys and a search do with the note shown. */
export interface NoteView {
  /** Whether it is shown as its HTML; null while no note is shown. */
  raw(): boolean | null;
  setRaw(on: boolean): void;
  /** Marks words of the note and brings them to the middle; false when it cannot. */
  find(spot: Spot): boolean;
  /** A note that has no file as it stands here, in the editor or kept; null where there is none. `noFile`: its file was looked for. */
  unmade(id: string, noFile: boolean): ShownPage | null;
  /** The notes with words kept here or no file, by the name each was asked for as, or by each it had. */
  starts(): { id: string; name: string; typed: boolean }[];
  /** Whether a note goes by this name besides its title. */
  isOtherName(name: string): boolean;
  /** Words with no file kept as those of a note gone from, and offered. Whether a restart finds them. */
  keep(id: string, draft: Draft): boolean;
  /** The list of the notes was read again. */
  listed(): void;
  focus(): void;
}

interface Pane {
  root: HTMLElement;
  body: HTMLDivElement;
  /** A link followed: a stored page by its address, or a page by its title. */
  go(target: string, missing: () => void): Promise<void>;
  /** A page shown by its id, one with no file as the writer has it. */
  open(id: string): Promise<void>;
  /** How many pages the writer has gone to. */
  moves(): number;
  /** A note begun (pane.ts). */
  start(ask: { title?: string; folder?: string }): Promise<void>;
  named(from: string, to: string): void;
  offer(notes: readonly { id: string; words: string; shown: boolean }[]): void;
  /** Rows of another kind put beside those. */
  alsoOver(rows: HTMLElement): void;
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

export interface NoteEditOptions {
  /** The library's name, which words are kept under (vault.ts); `server` in a phone's browser. */
  vault: string;
  page(): ShownPage | null;
  isLibrarians(id: string): boolean;
  /** Whether the note shown was drawn before whose it is was known. */
  ownerAwaited(): boolean;
  /** The note written as the writer's, from what it was to what it is. */
  save(id: string, before: string, after: string): Promise<NoteSaved>;
  /** The file of a note that has none, made with this in it. */
  create(id: string, html: string): Promise<NoteMade>;
  /** The note shown has its file now, holding `html`; or has none, while it is `unmade`. */
  filed(id: string, html: string, unmade?: Unmade): void;
  /** The editor's text was opened, read again, saved or closed: what is placed by it is placed again. */
  changed(): void;
  /** The writer came to words that have a card, or left them; and asked for the card itself. */
  chose(chosen: Chosen | null): void;
  toCard(): boolean;
  /** Where a card standing over the text begins, in the window; null for none. */
  covered(): number | null;
  tell(text: string): void;
  warn(text: string): void;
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
  /** It was sent with no connection, and there has been none since: it is in no file. */
  stuck?: boolean;
  /** The writer had words put back that were gone from the file, and that save is not made yet. */
  putBack?: boolean;
  /** It has no file. */
  unmade?: Unmade;
  /** Its last save was refused, or its file was asked for and not made. */
  failed?: boolean;
  /** Its save has been out for a while. */
  slow?: boolean;
  /** When its file last took what was typed. */
  savedAt?: number;
  /** What is said beside that for a while. */
  remark?: string;
  /** The text chosen last, and the one it was chosen over, which was the writer's or not. */
  choice?: { won: string; lost: string; mine: boolean };
  /** Its words, while the line above it counts them. */
  words: number | null;
  /** The writer asked to type in it, was typing as the window narrowed, or began it with no file: a phone does not turn it to reading. */
  typing?: boolean;
}

/** What the writer is told of an edit that was not made. */
const NOT_MADE: Record<Refused, () => string> = {
  split: () => t('That would cut a suggestion in two. Accept or decline it first, or type beside it.'),
  format: () => t('That would leave a suggestion that cannot be accepted or declined. Accept or decline it first, or select other words.'),
  title: () => t('That would change the heading that says this note\'s title, which is not shown here. Show the note\'s raw HTML to change it.'),
};

/** What typed words are kept under. */
const DRAFTS = 'hoard-note-drafts';
const SAVE_AFTER = 800;
/** How long a save is out before it is worth a word. */
const SLOW_SAVE = 300;
/** How long what is said beside the word stays. */
const REMARK_FOR = 10_000;
/** How long after the browser had no room for words they are offered to it again. */
const KEEP_AGAIN = 3000;
/** How long after a file was not made it is asked for again unasked. */
const TRY_AGAIN = 15_000;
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

/** Words typed from `base`. `sent` is what was sent to be saved of them with no answer yet; `unmade`, that they have no file to go in. */
interface Draft { base: string; typed: string; sent?: string; unmade?: Unmade }

/** A line typed in one of NEO's own pages, and how many that read like it the page has once it has this one. `out`: one of a text not chosen for a note. */
export type TypedLine = { text: string; of: number; out?: undefined; html?: undefined } | LostLine;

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
  let isTold = false;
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
      isTold = false;
    } catch (err) {
      if (!isTold) console.warn('hoard: page column: unsaved words are kept only until NEO closes, or there is room for them', err);
      isTold = true;
    }
  };
  if (old.length) write();
  return {
    get: (id: string) => drafts.get(id),
    ids: () => [...drafts.keys()],
    /** Whether it is all where a restart finds it, or that of one note: what was refused before is tried again. Words let go need no place. */
    stored(id?: string) {
      if (due.size) write();
      return ![...due].some((each) => drafts.has(each) && (id === undefined || each === id));
    },
    /** Whether there is room for this much more. */
    hasRoom(text: string) {
      try {
        localStorage.setItem(`${own} room`, text);
        localStorage.removeItem(`${own} room`);
        return true;
      } catch { return false; }
    },
    keep(id: string, draft: T) { drafts.set(id, draft); due.add(id); write(); },
    drop(id: string) { if (drafts.delete(id)) { due.add(id); write(); } },
    /** What the store has for the note now, by whatever window, is this window's from here on. Its own stays where the store did not take that, or has nothing. */
    take(id: string) {
      const there = due.has(id) ? undefined : new Map(read(own)).get(id);
      if (there) drafts.set(id, there);
      return drafts.get(id);
    },
    /** Let go in this window, and in the store too unless another window has put other words there for the note since. */
    letGo(id: string) {
      if (due.has(id) || JSON.stringify(new Map(read(own)).get(id)) === JSON.stringify(drafts.get(id))) this.drop(id);
      else drafts.delete(id);
    },
  };
}

const noNote = () => t('There is no note at that link yet.');

/** Where a link that finds no note leads: to a name typed, or to an address. */
export type DeadLink = { name: string } | { id: string };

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

/** The notes by their titles alone, for as long as their other names are not read nor their words counted. */
export const byTitle = (pages: readonly Listed[]): NameRow[] => pages.map(({ id, title }) => ({ id, title, folder: '', aliases: [], words: null, mtime: 0 }));

/** Where a note's links lead, an `<a>` by its address and a typed [[name]] by its note's title or other name, and the notes to offer for one. */
export function noteLinks(o: {
  from(): string | null;
  pages(): readonly Listed[];
  /** The notes by all their names. */
  names(): readonly NameRow[];
  /** The ids of the notes opened lately, the last first. */
  recent(): readonly string[];
  open(id: string): void;
  /** A link to a note that is not there. */
  missing(link: DeadLink): void;
  /** A link that is not to a note. */
  outside(href: string): void;
}): NoteLinks {
  const titlesOf = onceFor((pages: readonly Listed[]) => resolverOf(pages));
  const idsOf = onceFor((pages: readonly Listed[]) => new Set(pages.map(({ id }) => id)));
  const aliasesOf = onceFor(aliasIndex);
  const startedOf = onceFor((names: readonly NameRow[]) => new Set(names.filter(isStarted).map(({ id }) => id)));
  const named = (name: string): { id: string; alias?: string } | null => {
    const id = titlesOf(o.pages()).get(name);
    return id === undefined ? (aliasesOf(o.names()).get(key(name)) ?? null) : { id };
  };
  const refTo = (id: string): NoteRef => ({
    title: titleOf(id), href: hrefTo(o.from() ?? '', id), detail: id.split('/').slice(0, -1).join(' / '),
    ...(startedOf(o.names()).has(id) && { started: true }),
  });
  // no address is followed or checked until the editor has its note
  const pageAt = (href: string): string | null => {
    const from = o.from();
    const to = from === null ? null : noteHref(href);
    return to ? pathFrom(from!, to.file) : null;
  };
  const listed = (id: string) => idsOf(o.pages()).has(id);
  const linkExists = (href: string) => {
    const id = pageAt(href);
    return id === null || listed(id);
  };
  return {
    linkExists,
    openLink: (href) => {
      const id = pageAt(href);
      if (!id) o.outside(href);
      else if (!linkExists(href)) o.missing({ id });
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
      else o.missing({ name });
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

/** Words shown, left alone where they are there already: text put in again is a node that leaves the document, which ends the browser's undo step on a wiki page. */
function reword(shown: HTMLElement, words: string) {
  if (shown.textContent !== words) shown.textContent = words;
}

export function startNoteEdit(neo: NeoApiV9, pane: Pane, o: NoteEditOptions) {
  let session: Session | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> = Promise.resolve();
  // the pane's list is empty until it first reads one, which tells nothing
  let drawnBy = pane.library();
  let pages = drawnBy;
  let isListed = false;
  let names: readonly NameRow[] = [];
  let revision: number | undefined;
  let again: ReturnType<typeof setTimeout> | undefined;
  /** The notes shown in the pane, the last first. */
  let recent: string[] = [];
  const kept = keptWords<Draft>(DRAFTS, o.vault);
  /** Lines typed that a note may lack, as they read. */
  const beside = keptWords<TypedLine[] | string>('hoard-note-beside', o.vault);
  /** What was typed in one of NEO's own pages since it was drawn, and is not known to be saved. */
  const typedIn = keptWords<TypedLine[]>('hoard-page-lines', o.vault);
  const stores = [kept, beside, typedIn];
  // those of the page shown were just refused, so they stand beside it though it could not be drawn again
  let refused = false;

  const mode = document.createElement('div');
  mode.className = 'hoard-note-mode';
  const text = document.createElement('p');
  text.className = 'hoard-pane-mode-text';
  const live = button('hoard-note-live', t('Show live preview'));
  const mine = button('hoard-note-choice', 'Keep what I typed');
  const theirs = button('hoard-note-choice hoard-note-other', 'Use the file\'s text');
  // where the note is on its way to being written, and why it has no file
  const line = document.createElement('p');
  line.className = 'hoard-pane-mode-text hoard-note-state';
  const problem = document.createElement('p');
  problem.className = 'hoard-pane-mode-text hoard-note-problem';
  problem.setAttribute('role', 'alert');
  // that words waiting for the writer are in this window alone
  const unkept = document.createElement('p');
  unkept.className = 'hoard-pane-mode-text';
  const saveAgain = button('hoard-note-choice', t('Save again'));
  const saveNew = button('hoard-note-choice', t('Save as a new note'));
  mode.append(text, line, live);
  mode.hidden = true;
  // the line as it is heard: when the state changes, and not at each word
  const heard = document.createElement('p');
  heard.className = 'hoard-note-said';
  heard.setAttribute('role', 'status');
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
  const putBack = button('hoard-note-remove', '');
  aside.append(asideWhy, asideWords, putBack, remove, keepThem, removeNow);
  pane.body.after(box);

  // ---- reading first on a phone -------------------------------------------------------
  const onPhone = window.matchMedia(PHONE_READS);
  const toggle = button('hoard-col-button hoard-note-toggle', '');
  toggle.hidden = true;
  pane.head(toggle);
  const card = startSaveCard({ box, bar: toggle, isOpen: () => !!session, typedIn: () => onPhone.matches && !!session?.typing });
  card.fill([problem, unkept], [mine, theirs, saveAgain, saveNew]);
  pane.body.before(mode, heard, card.card, aside);
  const readsOnly = (at: Session) => onPhone.matches && !at.typing && at.editor.getMode() === 'live';

  /** The button, there while a phone shows a note as it reads, and named for what it would do. */
  function drawToggle() {
    toggle.hidden = !(session && onPhone.matches && session.editor.getMode() === 'live');
    reword(toggle, session?.typing ? t('Done') : t('Edit'));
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
    isListed = true;
    if (revision === undefined) names = byTitle(pages);
  }

  const readPages = async () => {
    know(await neo.invoke('pages.list') as Listed[]);
    drawOffers();
  };

  /** Reads the notes by all their names, if they have changed, and draws the links by them. */
  async function readNames() {
    const now = await neo.invoke('pages.names', revision === undefined ? {} : { since: revision }) as NamesAnswer;
    if (!now.rows) return;
    await readPages();
    ({ revision, rows: names } = now);
    session?.editor.notesChanged();
  }

  const askNames = () => { readNames().catch((err: unknown) => { console.warn('hoard: page column: the notes to link to did not list', err); }); };

  /** Asked twice: the answer comes from what is known, and only then is the disk looked at. */
  function readNotes() {
    askNames();
    clearTimeout(again);
    again = setTimeout(askNames, LOOK_AGAIN);
  }

  /**
   * The note's file holds other words, `base`: the line above them counts them again. The links to it change their
   * look once it has enough in it, or no longer has. Only a save or a read that did that has the notes read again.
   */
  function recount(at: Session) {
    const { id, base } = at;
    if (at.words !== null) at.words = wordsIn(id, base);
    const row = names.find((note) => note.id === id);
    if (revision !== undefined && (!row || isStarted(row) === isWritten(id, base))) askNames();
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
  const besideNow = (id: string) => [...linesBeside(id), ...(refused && typedIn.get(id) || [])].map(shownAs).join('\n');

  /** The state the line above the text says, and what can be done about it. */
  let state = '';
  function drawState() {
    const at = session;
    const conflicting = typeof at?.conflict === 'string';
    const now = at ? startLine({ ...at, typed: hasWords(at) && !waitsForName(at), failed: !!at.failed, kept: kept.stored(at.id), twin: conflicting }) : { state: '', text: '' };
    card.still(() => {
      reword(line, now.text);
      // the room for what it says as a note begins is kept until another is shown, or its first letter would move the text
      if (now.state === 'empty') line.dataset['room'] = now.text;
      else if (!at) delete line.dataset['room'];
      // what asks for something is said beside its buttons, and there before the card is given its place
      const asks = !!at && ['failed', 'choose', 'gone'].includes(saveState(factsOf(at))) && ['failed', 'twin', 'gone'].includes(now.state);
      if (asks === mode.contains(line)) (asks ? problem : live).before(line);
      line.hidden = !now.text || (asks && now.state === 'failed' && !!problem.textContent);
      drawSaved();
      mode.hidden = !text.textContent && !text.dataset['room'] && (line.hidden || asks);
    });
    if (state !== `${now.state} ${at?.id}`) heard.textContent = now.text;
    state = `${now.state} ${at?.id}`;
    drawOffers();
    lookAgain();
  }

  let looking: ReturnType<typeof setTimeout> | undefined;
  /** While the browser has no room for some words, all that says so is drawn again a moment later, by when it may have. */
  function lookAgain() {
    if (looking || stores.every((store) => store.stored())) return;
    looking = setTimeout(() => {
      looking = undefined;
      warning.kept();
      refresh(false);
    }, KEEP_AGAIN);
  }

  /** The button of the card pressed by a key, until what it asked for is done. */
  let pressed: HTMLButtonElement | null = null;

  /** The word for how its saving stands, and the card. */
  function drawSaved() {
    const at = session;
    const says = at ? saveState(factsOf(at)) : '';
    const isOnIt = !!pressed && document.activeElement === pressed;
    mine.hidden = theirs.hidden = says !== 'choose';
    saveAgain.hidden = says !== 'failed';
    saveNew.hidden = says !== 'gone';
    // the button gone from under the keyboard, the writer goes on in the text, and at once: what they type while the save is out has nowhere else to go
    if (isOnIt && pressed!.hidden) session?.editor.focus();
    problem.hidden = !problem.textContent || (says !== 'failed' && says !== 'choose');
    const isOnlyHere = !!at && (says === 'choose' || says === 'gone') && !kept.stored(at.id);
    unkept.hidden = !isOnlyHere;
    unkept.textContent = isOnlyHere ? ONLY_HERE() : '';
    card.draw(says, {
      saved: at?.savedAt === undefined ? '' : savedAt(at.savedAt, Date.now()),
      remark: at?.remark ?? '',
      both: at && says === 'choose' ? bothOf(at) : null,
    });
  }

  /** A note known to be there, or not, before the notes are listed again. */
  function list(id: string, there: boolean) {
    pages = pages.filter((p) => p.id !== id);
    if (there) pages = [...pages, { id, ...parseId(id), title: titleOf(id) }];
  }

  const inPages = (id: string) => pages.some((p) => p.id === id);
  /** Whether a note with a file has words that will be in it only once the writer is back there: until those kept from before are looked for in their files, that is not known. */
  let isChecked = false;
  const isLeft = (id: string) => isChecked && (session?.id !== id || !!session.failed || session.conflict !== null);
  /** What became of a note that has words kept here. */
  function fateOf(id: string): string {
    const { unmade } = kept.get(id)!;
    const vars = { title: titleOf(id) };
    if (unmade && !unmade.gone) return t('{title} is not made yet.', vars);
    return unmade || !inPages(id) ? t('{title} was deleted or moved somewhere else.', vars) : t('{title} is not saved.', vars);
  }
  let offered = '[]';
  /** Offers the notes that have words kept here and in no file: those not in the list, those asked for with no answer, and those gone from with a save refused or a choice to make. */
  function drawOffers() {
    const none = kept.ids().filter((id) => {
      const { unmade, sent } = kept.get(id)!;
      return unmade ? sent !== undefined || !inPages(id) : isListed && (!inPages(id) || isLeft(id));
    });
    const notes = none.map((id) => ({ id, shown: session?.id === id, words: `${fateOf(id)} ${kept.stored(id) ? t('What you typed is kept.') : ONLY_HERE()}` }));
    if (offered === JSON.stringify(notes)) return;
    offered = JSON.stringify(notes);
    pane.offer(notes);
  }

  let roomIn: Session | null = null;
  /** The room for the line that says whose a note is, from when it is drawn without that until another is shown: the line then moves no text, nor does its staying away. */
  function keepRoom(says: string) {
    if (o.ownerAwaited()) roomIn = session;
    if (session && roomIn === session) text.dataset['room'] = says;
    else delete text.dataset['room'];
  }

  /** `follow`: words now beside the page are scrolled to. */
  function refresh(follow = true) {
    const page = o.page();
    const isNote = !!page && isHtmlNote(page.html);
    const raw = session?.editor.getMode() === 'source';
    box.hidden = !session;
    pane.body.hidden = !!session;
    drawToggle();
    live.hidden = !raw;
    const librarians = t('The librarian\'s note. A change you make here is yours, and the history says so.');
    keepRoom(librarians);
    reword(text, [
      isNote && o.isLibrarians(page.id) ? librarians : '',
      raw ? t('This is the note\'s HTML. It saves as you type.') : '',
    ].filter(Boolean).join(' '));
    drawState();
    const words = page && besideNow(page.id);
    const other = asideWords.textContent !== (words ?? '');
    const out = !!page && linesBeside(page.id).some((beside) => beside.out);
    aside.setAttribute('aria-label', out ? t('Lines left out of this note') : isNote ? 'Words you typed before NEO closed' : 'Words you typed that NEO cannot find in this page');
    asideWords.setAttribute('aria-label', out ? t('Lines left out') : 'What you typed');
    card.still(() => {
      aside.hidden = !words;
      putBack.hidden = !session?.choice || session.conflict !== null;
      reword(putBack, session?.choice?.mine ? t('Put back the file\'s text') : t('Put back what I typed'));
      if (other) asideWords.textContent = words ?? '';
      if (other || !remove.hidden) removing(false);
      // it has a line more while the writer is to choose
      properties.refresh();
      statuses.refresh();
    });
    if (follow && other && words) inView();
  }

  /** The second step of removing the words beside a note, or back from it. */
  function removing(on: boolean) {
    remove.hidden = on;
    keepThem.hidden = removeNow.hidden = !on;
    if (on) {
      reword(asideWhy, 'Remove these words? They are kept nowhere else.');
      return;
    }
    const page = o.page();
    const lines = page ? linesBeside(page.id) : [];
    if (page && lines.some(({ out }) => out)) {
      const why = beside.stored(page.id)
        ? t('These lines were left out when you chose which text to keep. They stay here until the note has them, or you remove them.')
        : t('These lines were left out when you chose which text to have. They are only in this window, so keep it open or copy them.');
      reword(asideWhy, lines.some(({ html }) => html) ? `${why} ${SAME_WORDS()}` : why);
      return;
    }
    reword(asideWhy, !isHtmlNote(page?.html ?? '')
      ? 'You typed this here, and NEO cannot find it in the page\'s file as it is now. It may not have been saved, or the page may have been changed somewhere else since. Copy what you need.'
      : 'NEO closed as this note was being saved, and the note was changed somewhere else since. This is what you typed last. Some of it may be in the note already. Copy what you need.');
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
  /** The link clicked last, and whether the writer was told that it waits. A later click, Esc or typing takes its place. */
  let clicked = 0;
  let toldToWait = false;
  function letGo() {
    clicked++;
    if (toldToWait) o.tell('');
    toldToWait = false;
  }
  window.addEventListener('mousedown', (e) => { if (e.detail < 2) letGo(); }, true);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') letGo(); }, true);

  // the writer has gone on in the note, and what is typed next is for that one
  const letGoTyping = EditorView.updateListener.of(({ transactions }) => {
    if (transactions.some((tr) => tr.isUserEvent('input') || tr.isUserEvent('delete'))) letGo();
  });

  /** The notes' names read for a link clicked: until they are, one that finds no note may be another name of one. False when nothing is to come of it. */
  async function namesFor(): Promise<boolean> {
    letGo();
    const [mine, moves, at] = [clicked, pane.moves(), session];
    const wanted = () => mine === clicked && moves === pane.moves() && session === at;
    try {
      await sayingWhenSlow(readNames(), () => {
        if (!wanted()) return;
        toldToWait = true;
        o.tell(t('The names of your notes are taking a while to read. The link opens once they are.'));
      });
    } catch (err) {
      console.warn('hoard: page column: the notes\' names did not read for a link', err);
      // offline, those read before will do
      if (revision === undefined) {
        if (wanted()) o.tell(t('That link was not opened: the names of your notes could not be read: {why}. Try it again.', { why: why(err) }));
        return false;
      }
    }
    if (!wanted()) return false;
    letGo();
    return true;
  }

  /** A note that words are kept for shown, with a file or without. */
  async function openKept(id: string, free: () => boolean) {
    await pane.open(id);
    if (session?.id === id && free()) session.editor.focus();
  }
  // the names read last may still have one that has gone since
  const openNote = (id: string, free = keysFree(pane.root)) => { pane.go(id, () => { if (kept.get(id)) openKept(id, free); else o.tell(noNote()); }); };
  /** A note begun, or gone on with, once the list has been read for it. */
  function startOnceRead(link: string, ask: StartAsk, free: () => boolean) {
    pane.go(link, () => {
      if (free()) pane.start(ask);
      else o.tell(t('No new note was started, as you went on in another text.'));
    });
  }
  const shared = () => t('Two notes or more go by that name, so the link cannot tell which one to open.');

  /** A link that finds no note begins one where it can: by any name, and at an address only the note it names. */
  async function startFrom(link: DeadLink) {
    const free = keysFree(pane.root);
    const title = 'id' in link ? titleOf(link.id) : pageName(link.name.replace(/\/+$/, '')).trim();
    if ('name' in link && namesFile(title)) o.tell(t('That link names a file, not a note.'));
    else if (!title) o.tell(noNote());
    else if ('id' in link && kept.get(link.id)) await openKept(link.id, free);
    else if (await namesFor()) {
      if ('id' in link) startAt(link.id, title, free);
      else startBy(link.name, title, free);
    }
  }

  function startBy(name: string, title: string, free: () => boolean) {
    const other = aliasIndex(names).get(key(name));
    const id = resolverOf(pages).get(name) ?? other?.id;
    if (id) openNote(id, free);
    else if (other === null) o.tell(shared());
    else startOnceRead(name, { title }, free);
  }

  function startAt(id: string, title: string, free: () => boolean) {
    const folder = folderFor(id);
    const twin = resolverOf(pages).get(title);
    const other = aliasIndex(names).get(key(title));
    if (twin) o.tell(t('There is no note at that link. A note with that name is in {folder}.', { folder: twin.split('/').slice(0, -1).join(' / ') }));
    else if (other) o.tell(t('There is no note at that link. {title}, in {folder}, goes by that name.', { title: titleOf(other.id), folder: other.id.split('/').slice(0, -1).join(' / ') }));
    else if (other === null) o.tell(shared());
    else if (folder) startOnceRead(id, { title, folder }, free);
    else o.tell(noNote());
  }

  const host: NoteHost = {
    // as in the pane's lines, nothing in a note is loaded
    resourceUrl: () => null,
    ...noteLinks({
      // the editor asks as it starts too, for the page shown
      from: () => session?.id ?? o.page()?.id ?? null,
      pages: () => pages,
      names: () => names,
      recent: () => recent,
      open: openNote,
      missing: startFrom,
      outside: (href) => { openOutside(neo, href, o.tell); },
    }),
    namesKnown: () => revision !== undefined,
    readNotes,
    tell: o.tell,
  };

  const words = noteWords({ chose: o.chose, toCard: o.toCard });

  const properties = noteProperties({
    note: () => session && { id: session.id, editor: session.editor, waits: session.conflict !== null },
    known: () => neo.invoke('pages.properties') as Promise<KnownProperties>,
    host, folded: () => onPhone.matches, tell: o.tell,
    book: (id) => {
      const book = neo.book();
      return book?.hub === id ? { title: book.title ?? '', goal: book.wordGoal ?? 0 } : null;
    },
    // what is on a list, and what is not, shows in the tables of a hub too
    listed: () => { session?.editor.notesChanged(); statuses.listed(); },
  });
  aside.after(card.room, properties.element);
  neo.on('book-open', () => { properties.refresh(); });
  neo.on('book-change', () => { properties.refresh(); });

  const readFile = async (id: string) => (await neo.invoke('pages.read', { id }) as { html: string } | null)?.html ?? null;
  /** A note written from a table, which may be the one shown by now. */
  async function saveOther(id: string, before: string, after: string): Promise<NoteSaved> {
    const saved = await o.save(id, before, after);
    // after its own save, whose answer may be on its way: until that is here, words the file has would be taken for another's
    if ('html' in saved && session?.id === id) saving = saving.then(async () => { await doneInTime(takeFile(id)); }).catch((err: unknown) => { console.warn('hoard: page column: a note did not follow its file', { id }, err); });
    return saved;
  }
  /** The note shown brought up to its file, which was written from beside it. */
  async function takeFile(id: string) {
    const base = session?.base;
    const html = await readFile(id);
    // the saves wait for this no longer than doneInTime, and one that comes after they have gone on is an old text
    if (html !== null && session?.id === id && session.base === base && session.sent === undefined && session.conflict === null && html !== session.base) take(session, session.base, html);
  }
  const statuses = startStatusCells({
    box,
    from: () => session?.id ?? o.page()?.id ?? null,
    note: () => session && { id: session.id, editor: session.editor, waits: session.conflict !== null },
    host, known: properties.known, load: properties.load, read: readFile, save: saveOther, settle: saveKept, tell: o.tell, still: card.still,
    // apart from the words typed, which no trouble with these may touch
    wishes: keptWords<KeptWish>('hoard-status-wishes', o.vault),
  });
  pane.alsoOver(statuses.over);

  // ---- saving -------------------------------------------------------------------------
  /** What was typed in a note that is not shown, and is not in its file, put there. Why that could not be, or null. */
  async function saveKept(id: string): Promise<string | null> {
    const draft = kept.get(id);
    if (!draft) return null;
    const openIt = t('words you typed in {title} are not saved yet. Open that note first', { title: titleOf(id) });
    // whether the file has them, or can have them, is for the writer to say
    if (draft.unmade || draft.sent !== undefined || session?.id === id) return openIt;
    const saved = await o.save(id, draft.base, draft.typed);
    if (!('html' in saved)) return 'why' in saved ? saved.why : openIt;
    if (kept.get(id) === draft) kept.drop(id);
    drawState();
    return null;
  }

  /** Whether a note with no file holds more than it began with; one to be made again, whatever it holds. */
  const hasWords = (at: Session) => at.base === '' || typedOver(at.base, at.editor.getSettled());
  const isBegun = (at: Session) => !!at.unmade && !at.unmade.gone;
  /** Whether it has a property set but no word yet, nor a name: a file made now would be called by the time of day, so it waits for the heading, or for the note to be left. */
  const waitsForName = (at: Session) => isBegun(at) && !at.unmade!.name && at.sent === undefined && !wordsOver(at.base, at.editor.getSettled());
  const nothingToSave = (at: Session) => at.conflict === null
    && (isBegun(at) ? !hasWords(at) : at.sent === undefined && at.editor.getSettled() === at.base);
  // words taken out again after their save failed are not kept from then
  function keep(at: Session) {
    if (nothingToSave(at)) kept.drop(at.id);
    else kept.keep(at.id, { base: at.base, typed: at.editor.getSettled(), sent: at.stuck ? undefined : at.sent, unmade: at.unmade });
  }
  // NEO is closing: each save's words are kept before it goes, as its answer may never come
  /** How many saves sent on leaving have no answer yet. */
  let leaving = 0;

  // ---- what is said of it (save-line.ts, save-card.ts) --------------------------------
  const onServer = o.vault === 'server';
  /** The phone's page has no way to its server. */
  let offline = false;
  const cutOff = () => onServer && !navigator.onLine;
  function lineChanged() {
    if (session?.stuck) session.stuck = cutOff();
    drawState();
  }
  if (onServer) for (const way of ['online', 'offline']) window.addEventListener(way, lineChanged);
  const factsOf = (at: Session) => ({
    conflict: at.conflict !== null, gone: !!at.unmade?.gone, begun: isBegun(at), waits: !nothingToSave(at), same: at.editor.getDoc() === at.base,
    failed: !!at.failed, offline: offline || cutOff(), slow: !!at.slow, saved: at.savedAt !== undefined,
  });
  const hear = (words: string) => { heard.replaceChildren(words); };
  let remarked: ReturnType<typeof setTimeout> | undefined;
  /** Said beside the word for a while. */
  function remark(at: Session, words: string) {
    at.remark = words;
    hear(words);
    clearTimeout(remarked);
    remarked = setTimeout(() => {
      at.remark = undefined;
      card.still(drawSaved);
    }, REMARK_FOR);
  }

  let midnight: ReturnType<typeof setTimeout> | undefined;
  /** The time of a save is said with its day once that is not today. A computer that slept through midnight is told as its window is come back to. */
  function dated() {
    clearTimeout(midnight);
    if (session?.savedAt === undefined) return;
    drawSaved();
    midnight = setTimeout(dated, new Date().setHours(24, 0, 0, 0) - Date.now());
  }
  window.addEventListener('focus', dated);

  /** The note's file has just what is on the screen, by a save made now. */
  function savedNow(at: Session, joined = false) {
    const now = Date.now();
    if (at.failed) hear(savedAt(now, now));
    at.failed = false;
    at.savedAt = now;
    if (joined) remark(at, t('A change made elsewhere was added.'));
    drawState();
    dated();
    statuses.look(at.id);
  }

  /** The lines of each text that the other has not: what was typed, and what the file says. */
  function bothOf(at: Session): LostLine[][] {
    const typed = at.editor.getSettled();
    // what a note begins with was typed by nobody
    return [lostLines(at.unmade ? at.conflict! + at.base : at.conflict!, typed), lostLines(typed, at.conflict!)];
  }

  /** Kept beside the note, each once. */
  function leaveOut(at: Session, lines: LostLine[]) {
    const beside = linesBeside(at.id);
    keepBeside(at.id, [...beside, ...lines.filter((line) => !beside.some((had) => had.out && had.text === line.text && had.html === line.html && had.of === line.of))]);
  }

  const CHANGED = () => t('This note was changed somewhere else, in the same place you were typing. Nothing has been written over. Choose which text to keep.');
  const GONE = () => t('NEO closed as this note was being saved, and what you typed last is not in it now. Nothing has been written over. Choose which text to keep.');

  function stand(at: Session, conflict: string, why = CHANGED()) {
    at.conflict = conflict;
    at.failed = false;
    at.choice = undefined;
    keep(at);
    problem.replaceChildren(why);
    refresh();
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
    keepBeside(id, isHtmlNote(html) ? lines.filter((line) => !line.out || stillOut(html, [line]).length) : missingFrom(html, lines));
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
  function waitingFor(id: string, html: string): { typed: string; base: string; ask: boolean; unmade?: Unmade } | null {
    const waiting = kept.get(id);
    if (!waiting) return null;
    const { base, typed, sent, unmade } = waiting;
    // the file is the one that was asked for, or stands against the words
    if (unmade && typed !== html) return html === sent || html === base ? { typed, base: html, ask: false } : { typed, base, ask: false, unmade };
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
    recount(at);
    warning.saved();
    refresh();
    o.changed();
    if (waiting?.ask) ask(at);
    else if (waiting) later();
  }

  /** The editor holds words that had gone from the file: they go back only if the writer says so. */
  function ask(at: Session) {
    at.sent = at.editor.getSettled();
    stand(at, at.base, GONE());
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
    if (now !== typed) card.still(() => { bringIn(at.editor, now); });
    at.base = html;
    // what was typed since `sent` is in no file yet
    keep(at);
    recount(at);
    settle({ id: at.id, html });
    refresh(false);
    if (at.editor.getSettled() !== html) later();
    o.changed();
  }

  // ---- a note with no file ---------------------------------------------------------------
  // why it was not saved, which is said again only when the writer asked, or it is another reason
  let asked = false;
  let refusal = '';
  const warning = {
    /** `why` is said with where the words are. */
    failed(why: string) {
      refusal = why;
      const words = `${why} ${whereKept()}`;
      if (asked || problem.textContent !== words) problem.replaceChildren(words);
      asked = false;
    },
    /** The words may be kept by now, or no longer. */
    kept() { if (refusal && session?.failed) warning.failed(refusal); },
    saved() { refusal = ''; problem.replaceChildren(); },
  };
  let retry: ReturnType<typeof setTimeout> | undefined;

  /** Something was typed in it, or taken out: its file is asked for a moment after the first of its words, and not at all for none. */
  function typedUnmade(at: Session) {
    if (hasWords(at) && waitsForName(at)) {
      if (timer) clearTimeout(timer);
      timer = null;
      keep(at);
    } else if (hasWords(at) || at.unmade!.gone) {
      if (!timer) later();
    } else if (at.conflict !== null) chosen(false, true)();
    else asBegun(at);
    drawState();
  }

  /** It holds nothing but what it began with, so nothing is asked for or kept. */
  function asBegun(at: Session) {
    if (timer) clearTimeout(timer);
    clearTimeout(retry);
    timer = null;
    at.failed = false;
    warning.saved();
    keep(at);
    drawState();
  }

  const isOtherName = (name: string, but?: string) => names.some(({ id, aliases }) => id !== but && aliases.some((alias) => key(alias) === key(name)));

  /** Whether another note has taken its name since, or is this one moved: its title, among the same notes, where no file is then ever made by it; or as another name, unless its file was made and the answer lost. */
  function isBeaten(at: Session, fresh: boolean): boolean {
    const others = pages.filter((p) => p.id !== at.id);
    if ((at.failed || at.base === '') && others.some((p) => p.tree === at.id.split('/')[0] && key(p.title) === key(at.title))) return true;
    return (fresh || at.sent === undefined) && others.length === pages.length && isOtherName(at.title, at.id);
  }

  /**
   * What the file of a note begun is to be called, decided as it is asked for; false while a note begun with no name
   * is having its heading typed. `fresh`: the names have just been read.
   */
  function settleName(at: Session, now: boolean, fresh = false): boolean {
    const taken = (title: string) => isOtherName(title, at.id)
      || [...pages.map((p) => p.id), ...kept.ids().filter((id) => id !== at.id)].some((id) => key(titleOf(id)) === key(title));
    const { name } = at.unmade!;
    if (!isBeaten(at, fresh) && (name || at.sent !== undefined)) return true;
    const settled = at.editor.getSettled();
    if (!name && !now && box.contains(document.activeElement) && at.editor.view.state.selection.main.head <= at.editor.getDoc().search(/<\/h1\s*>/i)) return false;
    const to = name ? { title: startOf({ title: name }, taken).title, html: settled } : namedBy(settled, taken);
    if (to.html !== settled) bringIn(at.editor, to.html);
    at.sent = undefined;
    pane.named(at.id, `${at.id.slice(0, at.id.lastIndexOf('/'))}/${to.title}.html`);
    at.title = to.title;
    // the heading shows once it is not the title
    card.still(() => { at.editor.view.dispatch({ effects: titled.of(at.title) }); });
    return true;
  }

  /** Reads the notes for a save, which waits only so long for them: a name taken twice is a smaller harm than words in no file. */
  async function readInTime(read: Promise<void>, what: string): Promise<boolean> {
    try {
      if (await doneInTime(read)) return true;
      console.warn(`hoard: page column: ${what} took too long, so a save goes on with those known`);
    } catch (err) {
      console.warn(`hoard: page column: ${what} did not read for a save`, err);
    }
    return false;
  }

  /** A name still to be settled is written in the text, which a word being composed goes before. */
  const toBeNamed = async (at: Session, fresh: boolean) => { if (at.unmade && (!at.unmade.name || isBeaten(at, fresh))) await composed(at); };

  /** Its file asked for, with all that is in it. */
  async function make(at: Session, now: boolean) {
    clearTimeout(retry);
    // its name may have been taken since the click; a window that closes has no time to ask
    keep(at);
    const fresh = !leaving && await readInTime(readNames(), 'the names of the notes');
    await toBeNamed(at, fresh);
    if (session !== at || !isBegun(at) || at.conflict !== null) return;
    if (!hasWords(at)) { asBegun(at); return; }
    if (!now && waitsForName(at)) { keep(at); drawState(); return; }
    if (!settleName(at, now, fresh)) { keep(at); later(); return; }
    // the same words until it is known what came of them, so that a file that has just these is known for this note
    at.sent ??= at.editor.getSettled();
    keep(at);
    drawState();
    const made = await o.create(at.id, at.sent);
    if ('found' in made) await composed(at);
    if (session !== at) return;
    if ('why' in made) await notMade(at, made.why);
    else if ('html' in made) landed(at, made.html);
    else if (found(at, made.found)) await make(at, now);
  }

  async function notMade(at: Session, why: string) {
    // every word may have been taken out again meanwhile
    if (hasWords(at)) {
      at.failed = true;
      keep(at);
      warning.failed(t('This note was not made: {why}.', { why }));
      drawState();
      retry = setTimeout(() => { flush(); }, TRY_AGAIN);
    } else asBegun(at);
    await readInTime(readPages(), 'the list of the notes');
  }

  /** Its file is there with `html` in it, which is this note's: from now on it is one like any other. */
  function landed(at: Session, html: string) {
    clearTimeout(retry);
    const { name } = at.unmade!;
    at.unmade = at.sent = undefined;
    at.failed = false;
    at.conflict = null;
    at.words = wordsIn(at.id, html);
    list(at.id, true);
    warning.saved();
    o.filed(at.id, html);
    // its link finds it before the names are read again
    names = [...names, { id: at.id, title: at.title, folder: '', aliases: name ? [name] : [], words: at.words, mtime: 0 }];
    take(at, html, html);
    readNotes();
  }

  /** A file is there that may be another's. True when this one is to be asked for again, by another name. */
  function found(at: Session, html: string): boolean {
    const own = [at.sent, at.base, at.editor.getSettled()].includes(html);
    if (!own && hasWords(at)) {
      at.sent = undefined;
      list(at.id, true);
      if (at.unmade!.name) {
        stand(at, html, '');
        return false;
      }
      // nobody asked for it by this name, so the file is another note
      settleName(at, true);
      keep(at);
      o.filed(at.id, at.base, at.unmade);
      return true;
    }
    if (!own) {
      bringIn(at.editor, html);
      if (!at.unmade!.gone) o.tell(t('This note was just made somewhere else.'));
    }
    landed(at, html);
    return false;
  }

  /** The note has no file: it is still being begun, or its file has gone. */
  function noFileFor(at: Session, unmade: Unmade) {
    if (at.unmade && at.conflict === null) return;
    const begun = at.unmade && !at.unmade.gone;
    at.unmade = begun ? at.unmade : { ...unmade, gone: true };
    at.conflict = null;
    at.failed = false;
    at.sent = undefined;
    list(at.id, false);
    warning.saved();
    keep(at);
    o.filed(at.id, at.base, at.unmade);
    drawState();
    if (begun) later();
  }

  const touched = window.matchMedia('(pointer: coarse)');
  const ONLY_HERE = () => t('Your words are only in this window, so keep it open until they are saved.');
  function whereKept(): string {
    if (!kept.stored()) return ONLY_HERE();
    if (!onServer) return t('Your words are kept on this computer.');
    return touched.matches ? t('Your words are kept on this phone.') : t('Your words are kept in this browser.');
  }
  function notSaved(at: Session, reason: string) {
    at.failed = true;
    warning.failed(t('Your change was not saved: {why}.', { why: reason }));
    drawState();
  }

  /** Saves for a note being gone from, which do not wait for a word being composed. */
  let hurried = 0;
  const isComposing = (at: Session) => session === at && editorAtCaret(at.editor.view).compositionStarted;
  /** A word being composed is taken as it stands, as it is when the keyboard leaves the text. It stays there. */
  function cutShort(at: Session) {
    const had = document.activeElement;
    if (!isComposing(at) || !(had instanceof HTMLElement) || !box.contains(had)) return;
    had.blur();
    had.focus({ preventScroll: true });
  }
  /** Once a word being composed is done, for nothing is to change the text under it. No event tells of it on a phone, so it is looked for. */
  async function composed(at: Session): Promise<void> {
    if (!isComposing(at)) return;
    if (hurried) cutShort(at);
    await new Promise((resolve) => { setTimeout(resolve, hurried ? 0 : 50); });
    if (!hurried) await composed(at);
  }

  /** What was sent is asked to be saved, and what came of it is taken in. */
  async function send(at: Session, sent: string) {
    at.sent = sent;
    at.stuck = cutOff();
    if (leaving) keep(at);
    const saved = await sayingWhenSlow(o.save(at.id, at.base, sent), () => { at.slow = true; drawSaved(); }, SLOW_SAVE).finally(() => { at.slow = false; });
    const isPutBack = 'conflict' in saved && !!at.putBack;
    if (isPutBack || ('html' in saved && saved.html !== sent)) await composed(at);
    if (isPutBack) {
      askAgain(at, saved.conflict);
      return;
    }
    at.sent = undefined;
    if ('html' in saved) {
      at.putBack = false;
      warning.saved();
      take(at, sent, saved.html);
      if (at.conflict === null) savedNow(at, saved.html !== sent);
    } else if ('conflict' in saved) stand(at, saved.conflict);
    else if ('gone' in saved) noFileFor(at, { name: at.title });
    else {
      keep(at);
      notSaved(at, saved.why);
    }
  }

  /** `now`: the note is being gone from, so nothing waits for more to be typed. */
  async function round(now: boolean) {
    const at = session;
    if (!at) return;
    if (at.conflict !== null || at.unmade?.gone) {
      keep(at);
      return;
    }
    // a rename or move under way gives the note its new id first
    await pane.held();
    if (at.unmade) {
      await make(at, now);
      // a file that was there already has what was sent before, and nothing typed since
      if (!now || at.unmade || session !== at) return;
    }
    const sent = at.editor.getSettled();
    if (sent !== at.base) {
      await send(at, sent);
      return;
    }
    keep(at);
    at.failed = false;
    warning.saved();
    drawState();
  }

  function flush(now = false): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    // the saves before it may be long in coming, and a note with no file has its words nowhere else
    if (session?.unmade) keep(session);
    if (now) hurried++;
    saving = saving.then(() => round(now)).catch((err: unknown) => {
      console.warn('hoard: page column: a note did not save', err);
      if (!session) return;
      session.sent = undefined;
      keep(session);
      notSaved(session, why(err));
    }).finally(() => { if (now) hurried--; });
    return saving;
  }

  function later() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { flush(); }, SAVE_AFTER);
  }

  /** A note with a file is changed on the screen: what is said of it changes with the letter. */
  function typedOn(at: Session) {
    later();
    // the writer is being told that words are kept, which each letter is to be true of
    if (at.failed || offline || cutOff()) keep(at);
    if (at.conflict === null) drawSaved();
    else card.still(drawSaved);
  }

  /** Words kept as NEO closed that the file has, which do not wait. */
  async function dropSaved() {
    for (const id of typedIn.ids()) {
      const typed = typedIn.get(id);
      const file = await neo.invoke('pages.read', { id }) as { html: string } | null;
      // the page may have been shown meanwhile, and typed in
      if (file && typedIn.get(id) === typed) settle({ id, html: file.html });
    }
    await letGoOfSaved();
  }

  const leftIds = () => kept.ids().filter((id) => id !== session?.id);
  /** The words of notes gone from whose every line is in their files by now, by whatever hand, let go; the rest are offered. */
  async function letGoOfSaved() {
    if (leftIds().length) await readPages();
    for (const id of leftIds()) {
      const file = await neo.invoke('pages.read', { id }) as { html: string } | null;
      const draft = kept.get(id);
      if (file && draft && session?.id !== id && (draft.typed === file.html || linesHold(draft.base, draft.typed, file.html))) kept.letGo(id);
    }
  }

  let isLooking = true;
  let isToLook = false;
  /** Looks for them now, and once more if asked meanwhile: a file read before that may have changed since. */
  async function lookInFiles(look = letGoOfSaved) {
    isLooking = true;
    isToLook = false;
    try {
      await look();
    } catch (err) {
      console.warn('hoard: page column: the words kept were not checked against their notes', err);
    }
    isChecked = true;
    isLooking = false;
    drawOffers();
    if (isToLook) lookInFiles();
  }
  function lookForLeft() {
    statuses.look();
    if (isLooking) isToLook = true;
    else if (leftIds().length) lookInFiles();
  }
  lookInFiles(dropSaved);
  statuses.look();
  window.addEventListener('focus', lookForLeft);
  // another window has saved some of them, or kept its own
  window.addEventListener('storage', ({ key }) => {
    if (key === null || key === `${DRAFTS} ${o.vault}`) lookForLeft();
    else statuses.follow();
  });

  // the caret's line is kept above a card that stands over the foot of the column
  const clearOfCard = EditorView.scrollMargins.of(() => {
    const top = o.covered();
    const scroller = top === null ? null : box.closest('.hoard-col-scroll');
    return scroller ? { bottom: Math.max(0, scroller.getBoundingClientRect().bottom - top!) } : null;
  });

  // ---- opening and closing ------------------------------------------------------------
  /** `base` is what its file last held; '' for one that is to be made again, whatever it holds. */
  function start(page: ShownPage, typed = page.html, base = page.html) {
    const from = performance.now();
    const make = (mode: Mode) => createHtmlEditor(box, {
      doc: base || typed, host, mode, label: `Text of ${page.title}`, readOnly: mode === 'live' && onPhone.matches && !page.unmade,
      extensions: [noteSigns(page.title, (why) => { o.tell(NOT_MADE[why]()); }), words.extension, properties.extension, statuses.extension, clearOfCard, card.margins, letGoTyping],
      onChange: () => {
        if (session?.unmade) typedUnmade(session);
        else if (session) typedOn(session);
      },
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
    if (base && typed !== base) editor.update(typed);
    session = { id: page.id, title: page.title, editor, base, conflict: null, unmade: page.unmade, typing: !!page.unmade, words: page.unmade || isWritten(page.id, base) ? null : wordsIn(page.id, base) };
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
    statuses.leave();
    const { editor, base } = session;
    if (editor.getSettled() !== base) keep(session);
    clearTimeout(retry);
    clearTimeout(midnight);
    clearTimeout(remarked);
    warning.saved();
    session = null;
    card.clear();
    words.clear();
    editor.destroy();
    refresh();
    o.changed();
  }

  /** A note shown, with the words kept for it. */
  function open(page: ShownPage) {
    if (page.unmade) {
      openUnmade(page);
      return;
    }
    const waiting = waitingFor(page.id, page.html);
    start(page, waiting?.typed, waiting?.base);
    if (waiting?.unmade) {
      session!.unmade = waiting.unmade;
      if (found(session!, page.html)) flush();
    } else if (waiting?.ask) ask(session!);
    else if (waiting) take(session!, waiting.base, page.html);
  }

  /** A note with no file shown, with the caret where the writer goes on: its words are asked for again, unless its file has gone. */
  function openUnmade(page: ShownPage) {
    const draft = kept.get(page.id);
    start(page, draft?.typed, draft?.base);
    const at = session!;
    at.sent = draft?.sent;
    const doc = at.editor.getDoc();
    const caret = page.unmade!.name || draft ? doc.lastIndexOf('</p>') : doc.indexOf('</h1>');
    if (caret >= 0) at.editor.view.dispatch({ selection: { anchor: caret } });
    drawState();
    if (draft && isBegun(at)) flush();
  }

  /** The file has come to hold another text while the writer is asked: the choice is of that one, or there is none to make any more. */
  function renew(at: Session, html: string) {
    if (at.unmade) {
      if (found(at, html)) flush();
    } else if (at.sent !== undefined) askAgain(at, html);
    else {
      at.conflict = null;
      warning.saved();
      take(at, at.base, html);
    }
  }

  /** Whether the file still holds the text the writer has just chosen. Where it does not, what it holds is shown to choose from, and what was typed stays. */
  async function isThere(at: Session, none: boolean): Promise<boolean> {
    const asked = at.conflict;
    const file = await neo.invoke('pages.read', { id: at.id }) as { html: string } | null;
    if (session !== at || at.conflict === null || (none && hasWords(at))) return false;
    cutShort(at);
    if (!file) noFileFor(at, { name: at.title });
    else if (none) at.conflict = file.html;
    else if (file.html === asked) return true;
    else if (at.unmade || at.sent !== undefined || file.html === at.editor.getSettled()) renew(at, file.html);
    else stand(at, file.html);
    return none && !!file;
  }

  /** The two texts as they are to be chosen from now; false where there is no choice to make. What is half typed is the writer's text too, in a property as in a line. */
  async function readyToChoose(at: Session, useMine: boolean, none: boolean): Promise<boolean> {
    if (!useMine && !await isThere(at, none)) return false;
    if (!none) properties.settle();
    cutShort(at);
    return true;
  }

  /** `none`: nothing was typed, so nothing is left out. */
  async function choose(useMine: boolean, none = false) {
    const at = session;
    if (!at || at.conflict === null) return;
    if (!await readyToChoose(at, useMine, none)) return;
    const [typed, theirs] = [at.editor.getDoc(), at.conflict];
    const lines = none ? [] : bothOf(at)[useMine ? 1 : 0]!;
    card.still(() => { bringIn(at.editor, useMine ? typed : theirs); });
    leaveOut(at, lines);
    at.base = theirs;
    at.conflict = null;
    if (at.unmade) {
      at.unmade = undefined;
      at.words = 0;
      o.filed(at.id, at.base);
    }
    if (lines.length) {
      at.choice = useMine ? { won: typed, lost: theirs, mine: true } : { won: theirs, lost: typed, mine: false };
    }
    recount(at);
    at.putBack = useMine && at.sent !== undefined;
    at.sent = undefined;
    // the writer's own words stay kept until they are saved
    if (!useMine) kept.drop(at.id);
    warning.saved();
    refresh();
    o.changed();
    if (lines.length) sayKept(at);
    if (!useMine) savedNow(at);
    await flush();
  }

  /** Where the lines not chosen are, unless they are in sight. */
  function sayKept(at: Session) {
    const words = t('The lines you did not choose are above the text.');
    hear(words);
    const top = box.closest('.hoard-col-scroll')?.getBoundingClientRect().top ?? 0;
    if (aside.getBoundingClientRect().bottom < top + UNDER_BAR) remark(at, words);
  }

  /** The text that was not chosen put back, with what was typed since; the lines it takes the place of are kept in their turn. */
  function putOther(at: Session) {
    const { won, lost, mine } = at.choice!;
    cutShort(at);
    const now = at.editor.getDoc();
    const to = merge(won, now, lost) ?? lost;
    card.still(() => { bringIn(at.editor, to); });
    leaveOut(at, lostLines(to, now));
    at.choice = { won: lost, lost: won, mine: !mine };
    refresh(false);
    flush();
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
  /** What a link may call a note with no file: what one not made yet was asked for as, and all the names of one that had a file. */
  const calledBy = (id: string, { base, typed, unmade }: Draft) => (unmade && !unmade.gone && base ? [unmade.name] : [titleOf(id), ...readNote(id, base || typed).aliases]);
  pane.noteView({
    raw: () => (session ? session.editor.getMode() === 'source' : null),
    setRaw,
    find: (spot) => !!session && words.find(session.editor.view, spot),
    unmade: (id, noFile) => {
      const at = session?.id === id ? { ...session, typed: session.editor.getSettled() } : kept.get(id);
      const unmade = at?.unmade ?? (at && noFile ? { name: titleOf(id), gone: true as const } : undefined);
      return unmade ? { id, title: titleOf(id), html: at!.base || at!.typed, unmade } : null;
    },
    starts: () => [
      ...(session?.unmade ? [{ id: session.id, draft: { ...session, typed: session.editor.getSettled() }, typed: hasWords(session) }] : []),
      // one with a file before is shown by its link as gone, not begun again
      ...kept.ids().filter((id) => id !== session?.id).map((id) => ({ id, draft: kept.get(id)!, typed: true })),
    ].flatMap(({ id, draft, typed }) => calledBy(id, draft).map((name) => ({ id, name, typed }))),
    isOtherName: (name) => isOtherName(name),
    keep(id, draft) {
      kept.keep(id, draft);
      drawState();
      return kept.stored(id);
    },
    listed: lookForLeft,
    focus: () => { session?.editor.focus(); },
  });
  const chosen = (useMine: boolean, none = false) => () => (
    choose(useMine, none).catch((err: unknown) => {
      console.warn('hoard: page column: the text chosen for a note did not open', err);
      problem.replaceChildren(t('The text you chose could not be shown: {why}. Nothing has been written over. Try again.', { why: why(err) }));
    })
  );
  /** A press leaves the keyboard where it was. One made by a key goes on in the text when its button has gone (drawSaved). */
  function onAsked(b: HTMLButtonElement, act: () => unknown) {
    b.addEventListener('mousedown', (e) => { e.preventDefault(); });
    b.addEventListener('click', async () => {
      if (b.getAttribute('aria-disabled') === 'true') return;
      pressed = document.activeElement === b ? b : null;
      b.setAttribute('aria-disabled', 'true');
      try { await act(); } finally { b.setAttribute('aria-disabled', 'false'); }
      if (pressed === b) pressed = null;
    });
  }
  onAsked(saveAgain, () => {
    asked = true;
    return flush();
  });
  onAsked(saveNew, () => {
    if (!session?.unmade?.gone) return;
    session.unmade = { name: session.unmade.name };
    session.base = '';
    return flush();
  });
  onAsked(mine, chosen(true));
  onAsked(theirs, chosen(false));
  onAsked(putBack, () => { if (session?.choice && session.conflict === null) putOther(session); });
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
    statuses.leave();
    keep(session);
    if (nothingToSave(session)) return;
    leaving++;
    flush(true).finally(() => { leaving--; });
  });
  const leave = () => {
    properties.leave();
    statuses.leave();
    return session ? flush(true) : saving;
  };
  // the same note read again is not left, and what is half typed over it stays as it is
  pane.beforeLeave(() => (session && pane.place?.trail.current === session.id ? flush(true) : leave()));
  neo.on('book-close', leave);

  /** Whether a key puts a letter in HTML shown as such: the whole note's, or that of a piece of it. */
  const isMarkup = (e: KeyboardEvent) => {
    if (e.key.length !== 1 || e.ctrlKey || e.metaKey) return false;
    const at = getSelection()?.focusNode;
    return !!(at instanceof Element ? at : at?.parentElement)?.closest('.hne-source, .hne-source-block');
  };

  /** Whether a key pressed there is the text's: a cell's own box of choices, in the note but not of its text, answers its own. */
  const isTexts = (at: EventTarget | null) => at instanceof Element && box.contains(at) && !at.closest(`.${CHOOSING}`);

  // The window's own chords act on the open book (undo of its structure, placeholder, bold
  // by its rules), so the editor takes the ones it knows first, from the window. Esc closes
  // the editor's list of notes; otherwise it is NEO's, which puts the writer back on the
  // note's row, or in the book. Nothing closes.
  window.addEventListener('keydown', (e) => {
    if (!session || e.isComposing || !isTexts(e.target)) return;
    // NEO's typography, which answers a key anywhere, would curl the quotes of an attribute and
    // make a comment's dashes one
    if (isMarkup(e)) {
      e.stopPropagation();
      return;
    }
    const chord = (e.metaKey || (e.ctrlKey && !MAC)) && !/^(?:Arrow|Home|End|Page)/.test(e.key);
    if (e.key !== 'Escape' && !chord) return;
    const done = runScopeHandlers(session.editor.view, e, 'editor');
    if (!done) return;
    e.preventDefault();
    e.stopPropagation();
    // its own history, which sends no beforeinput
    if (asksUndo(e) && !properties.still() && !statuses.still()) showChange(session.editor.view.contentDOM);
  }, true);

  /** The same note shown again: it takes in what its file now holds, if it has one. */
  function shownAgain(at: Session, page: ShownPage) {
    if (isComposing(at) && (page.html !== at.base || page.title !== at.title)) {
      composed(at).then(() => { if (o.page()?.id === at.id) shown(); }).catch((err) => { console.error('hoard: page column: a change was not taken in', err); });
      return;
    }
    if (at.title !== page.title) at.editor.view.dispatch({ effects: titled.of(page.title) });
    at.title = page.title;
    if (page.unmade) noFileFor(at, page.unmade);
    else if (at.unmade || (at.conflict !== null && page.html !== at.conflict)) renew(at, page.html);
    else if (at.conflict === null) take(at, at.base, page.html);
  }

  /** The pane shows a page, or none: the same note takes in what the file now holds; another closes it. */
  function shown() {
    const page = o.page();
    if (page && recent[0] !== page.id) recent = [page.id, ...recent.filter((id) => id !== page.id)].slice(0, RECENT);
    refused = false;
    // one read since for the writer is newer
    if (pane.library() !== drawnBy) {
      know(drawnBy = pane.library());
      lookForLeft();
    }
    if (page) settle(page);
    if (session) words.find(session.editor.view, null);
    if (session && page?.id === session.id) shownAgain(session, page);
    else {
      close();
      if (page && isHtmlNote(page.html)) open(page);
    }
    refresh();
  }

  /** The note renamed or moved: what is kept by its id follows it. */
  function renamed(from: string, to: string) {
    statuses.renamed(from, to);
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
    took(html: string) {
      if (session?.conflict !== null) return;
      take(session, session.base, html);
      if (session.conflict === null) savedNow(session);
    },
    /** What else is drawn above the text, which stays where it is while it is typed in. */
    still: card.still,
    /** The phone's page has lost its server, or has it again. */
    offline(is: boolean) {
      offline = is;
      drawState();
    },
    /** Whether words typed in notes are where a restart finds them. `offline`: and what is typed in the note shown can be, which goes nowhere else for now. */
    stored(offline: boolean): boolean {
      if (session && offline) {
        if (!nothingToSave(session)) keep(session);
        else if (!kept.hasRoom(session.base + session.base)) return false;
      }
      return stores.every((store) => store.stored());
    },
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
