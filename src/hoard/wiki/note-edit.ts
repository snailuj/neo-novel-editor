// Editing an ordinary HTML note in the page column. The note is read as lines (pane.ts), with
// its comments and suggestions; Edit this note puts the note editor (src/note-editor) in
// their place, which shows the page as it reads while it is typed in and changes only the
// bytes the writer edits. What is typed is saved a moment later as the writer's, on the
// librarian's notes too: the button is their choice to change the text themselves.
//
// Rules:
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
// - opening a note to edit and closing it again writes nothing.
import { runScopeHandlers } from '@codemirror/view';
import { hrefTo, isHtmlNote, noteHref, pathFrom } from '../../librarian/html-note.ts';
import { key } from '../../librarian/links.ts';
import { createHtmlEditor, LINK_SIGN, type HtmlEditor, type NoteHost, type NoteRef } from '../../note-editor/index.ts';
import { match } from '../names/match.ts';
import type { NameRow, NamesAnswer } from '../names/types.ts';
import { openOutside } from '../web-link.ts';
import { titleOf } from '../pages/identity.ts';
import { onLeaving } from './leaving.ts';
import { resolverOf } from './links.ts';
import type { Listed } from './tree.ts';
import { followed } from './note-lines.ts';
import { merge, pickUp, standing } from './note-merge.ts';
import { asksUndo, showChange } from './page-undo.ts';
import type { ShownPage } from './pane.ts';
import { saveWarning, type Warnings } from './save-warning.ts';

/** What became of a save: written, the file's own text where another change stands in the way, or why not. */
export type NoteSaved = { html: string } | { conflict: string } | { why: string };

interface Pane {
  body: HTMLDivElement;
  open(id: string): Promise<void>;
  reload(): Promise<void>;
  beforeLeave(fn: () => Promise<void>): void;
  held(): Promise<void>;
}

export interface NoteEditOptions extends Warnings {
  /** The library's name, which words are kept under (vault.ts). */
  vault: string;
  page(): ShownPage | null;
  isLibrarians(id: string): boolean;
  /** The note written as the writer's, from what it was to what it is. */
  save(id: string, before: string, after: string): Promise<NoteSaved>;
  /** The editor opened or closed. */
  changed(editing: boolean): void;
  tell(text: string): void;
}

interface Session {
  id: string;
  editor: HtmlEditor;
  /** The file as last read or written, which what is typed is a change to. */
  base: string;
  /** The file's own text, while it and what was typed cannot both be kept. */
  conflict: string | null;
  /** What was last sent to be saved, until it is known whether the file took it. */
  sent?: string;
  /** The writer had words put back that were gone from the file, and that save is not made yet. */
  putBack?: boolean;
}

const SAVE_AFTER = 800;
/** Time for the look at the disk that asking for the notes sets off. */
const LOOK_AGAIN = 1000;
/** How many notes opened lately are remembered, to be offered first. */
const RECENT = 50;
const MAC = /Mac/.test(navigator.platform);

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

/** Words of a note's that are not in its file, by the note's id, kept on this computer for one library past a restart. */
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
  const drafts = new Map<string, T>([...read(own), ...read(name)]);
  // another tab keeps the words of other notes in the same place, so what is there now takes this note's alone
  const write = (ids: Iterable<string>) => {
    try {
      const now = new Map(read(own));
      for (const id of ids) {
        const draft = drafts.get(id);
        if (draft === undefined) now.delete(id);
        else now.set(id, draft);
      }
      if (now.size) localStorage.setItem(own, JSON.stringify(Object.fromEntries(now)));
      else localStorage.removeItem(own);
      localStorage.removeItem(name);
    } catch (err) {
      console.warn('hoard: page column: unsaved words are kept only until NEO closes', err);
    }
  };
  if (localStorage.getItem(name) !== null) write(drafts.keys());
  return {
    get: (id: string) => drafts.get(id),
    ids: () => [...drafts.keys()],
    keep(id: string, draft: T) { drafts.set(id, draft); write([id]); },
    drop(id: string) { if (drafts.delete(id)) write([id]); },
  };
}

const NO_NOTE = 'There is no note at that link yet.';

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
      else if (!linkExists(href)) o.tell(NO_NOTE);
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
      else o.tell(NO_NOTE);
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
  let pages: Listed[] = [];
  let names: NameRow[] = [];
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
  const toggle = button('hoard-note-edit-button', 'Edit this note');
  const mine = button('hoard-note-choice', 'Keep what I typed');
  const theirs = button('hoard-note-choice', 'Use the file\'s text');
  mode.append(text, toggle, mine, theirs);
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

  const readPages = async () => {
    pages = await neo.invoke('pages.list') as Listed[];
    // offered by title until the notes' other names are read
    if (revision === undefined) names = pages.map(({ id, title }) => ({ id, title, folder: '', aliases: [], words: 0, mtime: 0 }));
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
    const read = () => { readNames().catch((err: unknown) => { console.warn('hoard: wiki pane: the notes to link to did not list', err); }); };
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
    mode.hidden = !page || !isHtmlNote(page.html);
    box.hidden = !session;
    pane.body.hidden = !!session;
    toggle.textContent = session ? 'Done' : 'Edit this note';
    toggle.hidden = conflicting;
    mine.hidden = theirs.hidden = !conflicting;
    const whose = page && o.isLibrarians(page.id) ? 'The librarian\'s note. A change you make here is yours, and the history says so.' : 'Your note.';
    aside.setAttribute('aria-label', mode.hidden ? 'Words you typed that NEO cannot find in this page' : 'Words you typed before NEO closed');
    const words = page && besideNow(page.id);
    aside.hidden = !words;
    const other = asideWords.textContent !== (words ?? '');
    if (other) {
      asideWords.textContent = words ?? '';
      removing(false);
    }
    text.textContent = session ? `${whose} It saves as you type. Type ${LINK_SIGN} to link to another note.` : whose;
    if (follow && other && words) inView();
  }

  /** The second step of removing the words beside a note, or back from it. */
  function removing(on: boolean) {
    remove.hidden = on;
    keepThem.hidden = removeNow.hidden = !on;
    if (on) {
      asideWhy.textContent = 'Remove these words? They are kept nowhere else.';
      return;
    }
    // the mode line is an ordinary note's; without it the page is one of NEO's own
    asideWhy.textContent = mode.hidden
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
      from: () => session?.id ?? null,
      pages: () => pages,
      names: () => names,
      recent: () => recent,
      open: (id) => { pane.open(id).catch((err: unknown) => { o.warn(`The note could not be opened: ${String(err)}. Try the link again.`); }); },
      tell: o.tell,
      outside: (href) => { openOutside(neo, href, o.tell); },
    }),
    readNotes,
    tell: o.tell,
  };

  // ---- saving -------------------------------------------------------------------------
  const nothingToSave = (at: Session) => at.conflict === null && at.sent === undefined && at.editor.getSettled() === at.base;
  // words taken out again after their save failed are not kept from then
  const keep = (at: Session) => (nothingToSave(at) ? kept.drop(at.id) : kept.keep(at.id, { base: at.base, typed: at.editor.getSettled(), sent: at.sent }));
  // NEO is closing: each save's words are kept before it goes, as its answer may never come
  let leaving = false;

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
  }

  const warning = saveWarning(o);
  const notSaved = (why: string) => warning.failed(`Your change was not saved: ${why}. It is still in the editor; type again to retry.`);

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

  // ---- opening and closing ------------------------------------------------------------
  function start(page: ShownPage, typed = page.html, base = page.html) {
    const editor = createHtmlEditor(box, { doc: base, host, label: `Text of ${page.title}`, onChange: () => { if (session) later(); } });
    if (typed !== base) editor.update(typed);
    session = { id: page.id, editor, base, conflict: null };
    readNotes();
    refresh();
    o.changed(true);
  }

  /** The editor closed. Words the file does not have are kept for the note. */
  function close() {
    if (!session) return;
    const { editor, base } = session;
    if (editor.getSettled() !== base) keep(session);
    session = null;
    editor.destroy();
    refresh();
    o.changed(false);
  }

  async function open() {
    const page = o.page();
    if (!page || session || !isHtmlNote(page.html)) return;
    toggle.disabled = true;
    try {
      // which links lead somewhere is drawn from this
      await readPages();
    } catch (err) {
      console.warn('hoard: page column: the pages did not list, so a note\'s links are not checked', err);
    } finally {
      toggle.disabled = false;
    }
    if (o.page()?.id !== page.id || session) return;
    start(o.page()!);
    session!.editor.focus();
  }

  async function done() {
    await flush();
    if (!session || session.conflict !== null || session.editor.getSettled() !== session.base) return;
    // closing drops the keyboard from the editor, and it goes to the button from there; a
    // click has left it on the column, where Space does not open the editor again
    const fromEditor = box.contains(document.activeElement);
    close();
    if (fromEditor) toggle.focus();
    await pane.reload();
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
    o.warn('');
    at.editor.focus();
    await flush();
  }

  toggle.addEventListener('click', () => { if (session) done(); else open(); });
  const chosen = (useMine: boolean) => () => {
    choose(useMine).catch((err: unknown) => {
      console.warn('hoard: wiki pane: the text chosen for a note did not open', err);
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
    (mode.hidden ? pane.body : toggle.hidden ? mine : toggle).focus();
  });
  box.addEventListener('focusout', () => { if (timer) flush(); });
  window.addEventListener('blur', () => { if (timer) flush(); });
  // NEO is closing, or the window is: the save goes now, but its answer may never come, so
  // the words are kept as well. A save that does answer drops them.
  onLeaving(() => {
    if (!session) return;
    keep(session);
    if (nothingToSave(session)) return;
    leaving = true;
    flush().finally(() => { leaving = false; });
  });
  pane.beforeLeave(() => (session ? flush() : saving));
  neo.on('book-close', () => (session ? flush() : saving));

  // The window's own chords act on the open book (undo of its structure, placeholder, bold
  // by its rules), so the editor takes the ones it knows first, from the window. Esc, which
  // NEO answers by going back to the page, closes a list of notes or ends the editing.
  window.addEventListener('keydown', (e) => {
    if (!session || e.isComposing || !(e.target instanceof Node) || !box.contains(e.target)) return;
    const chord = (e.metaKey || (e.ctrlKey && !MAC)) && !/^(?:Arrow|Home|End|Page)/.test(e.key);
    if (e.key !== 'Escape' && !chord) return;
    const taken = runScopeHandlers(session.editor.view, e, 'editor');
    if (!taken && e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (!taken) done();
    // its own history, which sends no beforeinput
    else if (asksUndo(e)) showChange(session.editor.view.contentDOM);
  }, true);

  /** The pane drew a page, or none: the same note takes in what the file now holds; another ends the editing. */
  function shown() {
    const page = o.page();
    if (page && recent[0] !== page.id) recent = [page.id, ...recent.filter((id) => id !== page.id)].slice(0, RECENT);
    refused = false;
    if (page) settle(page);
    if (session && page?.id === session.id) {
      if (session.conflict === null) take(session, session.base, page.html);
      else if (session.sent !== undefined && page.html !== session.conflict) askAgain(session, page.html);
    } else {
      close();
      const waiting = page && waitingFor(page.id, page.html);
      if (page && waiting) {
        start(page, waiting.typed, waiting.base);
        if (waiting.ask) ask(session!);
        else take(session!, waiting.base, page.html);
      }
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
    /** Whether words typed in a note are not in its file, now that a save has been tried: those in the editor, or kept since another page was shown. */
    unsaved: (id: string) => (session?.id === id ? !nothingToSave(session) : kept.get(id) !== undefined),
    editing: () => !!session,
    /** For tests and the console. */
    state: () => ({ editing: session?.id ?? null, conflict: typeof session?.conflict === 'string', pending: !!timer, kept: kept.ids(), text: session?.editor.getDoc() ?? null, beside: besideNow(o.page()?.id ?? '') || null }),
  };
}
