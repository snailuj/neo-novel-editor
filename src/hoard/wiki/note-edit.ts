// Editing an ordinary HTML note in the wiki pane. The note is read as lines (pane.ts), with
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
//   file or have been and gone since. Found there they are done with; otherwise the writer is
//   asked, and they never go into the file unasked;
// - opening a note to edit and closing it again writes nothing.
import { runScopeHandlers } from '@codemirror/view';
import { hrefTo, isHtmlNote, noteHref, pathFrom } from '../../librarian/html-note.ts';
import { createHtmlEditor, type HtmlEditor, type NoteHost } from '../../note-editor/index.ts';
import type { Listed } from './tree.ts';
import { holds, merge } from './note-merge.ts';
import type { ShownPage } from './pane.ts';

/** What became of a save: written, the file's own text where another change stands in the way, or why not. */
export type NoteSaved = { html: string } | { conflict: string } | { why: string };

interface Pane {
  root: HTMLDivElement;
  body: HTMLDivElement;
  open(id: string): Promise<void>;
  reload(): Promise<void>;
  beforeLeave(fn: () => Promise<void>): void;
  held(): Promise<void>;
  wide(on: boolean): void;
}

export interface NoteEditOptions {
  page(): ShownPage | null;
  isLibrarians(id: string): boolean;
  /** The note written as the writer's, from what it was to what it is. */
  save(id: string, before: string, after: string): Promise<NoteSaved>;
  /** The editor opened or closed. */
  changed(editing: boolean): void;
  tell(text: string): void;
  warn(text: string): void;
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
}

const SAVE_AFTER = 800;
const SUGGESTIONS = 20;
const MAC = /Mac/.test(navigator.platform);

const button = (className: string, text: string) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = className;
  b.textContent = text;
  return b;
};

/** Pages whose titles hold the words, those that start with them first. */
export function matching(pages: readonly Listed[], query: string): Listed[] {
  const words = query.trim().toLowerCase();
  const rank = (page: Listed) => page.title.toLowerCase().indexOf(words);
  return pages.filter((page) => rank(page) !== -1)
    .sort((a, b) => Number(rank(a) > 0) - Number(rank(b) > 0) || a.title.localeCompare(b.title))
    .slice(0, SUGGESTIONS);
}

/** Words typed from `base`. `sent` is what was sent to be saved of them with no answer yet. */
interface Draft { base: string; typed: string; sent?: string }
const DRAFTS = 'hoard-note-drafts';

/** Words that could not be saved, by their note's id, kept on this computer until they are. */
function keptDrafts() {
  let drafts = new Map<string, Draft>();
  try {
    drafts = new Map(Object.entries(JSON.parse(localStorage.getItem(DRAFTS) ?? '{}') as Record<string, Draft>));
  } catch (err) {
    console.warn('hoard: wiki pane: the unsaved words kept from before did not read', err);
  }
  const write = () => {
    try {
      if (drafts.size) localStorage.setItem(DRAFTS, JSON.stringify(Object.fromEntries(drafts)));
      else localStorage.removeItem(DRAFTS);
    } catch (err) {
      console.warn('hoard: wiki pane: unsaved words are kept only until NEO closes', err);
    }
  };
  return {
    get: (id: string) => drafts.get(id),
    ids: () => [...drafts.keys()],
    keep(id: string, draft: Draft) { drafts.set(id, draft); write(); },
    drop(id: string) { if (drafts.delete(id)) write(); },
  };
}

export function startNoteEdit(neo: NeoApiV5, pane: Pane, o: NoteEditOptions) {
  let session: Session | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let saving: Promise<void> = Promise.resolve();
  let pages: Listed[] = [];
  const kept = keptDrafts();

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
  pane.body.before(mode);
  pane.body.after(box);

  const readPages = async () => {
    pages = await neo.invoke('pages.list') as Listed[];
    return pages;
  };

  function refresh() {
    const page = o.page();
    const conflicting = typeof session?.conflict === 'string';
    mode.hidden = !page || !isHtmlNote(page.html);
    box.hidden = !session;
    pane.body.hidden = !!session;
    toggle.textContent = session ? 'Done' : 'Edit this note';
    toggle.hidden = conflicting;
    mine.hidden = theirs.hidden = !conflicting;
    const whose = page && o.isLibrarians(page.id) ? 'The librarian\'s note. A change you make here is yours, and the history says so.' : 'Your note.';
    text.textContent = session ? `${whose} It saves as you type. Type [[ to link to another note.` : whose;
  }

  // ---- links --------------------------------------------------------------------------
  const pageAt = (href: string): string | null => {
    const to = session && noteHref(href);
    return to ? pathFrom(session!.id, to.file) : null;
  };
  const host: NoteHost = {
    // as in the pane's lines, nothing in a note is loaded
    resourceUrl: () => null,
    linkExists: (href) => {
      const id = pageAt(href);
      return id === null || pages.some((page) => page.id === id);
    },
    openLink: (href) => {
      const id = pageAt(href);
      if (!id) o.tell(`NEO opens links to your own notes only. This one goes to ${href}`);
      else if (!host.linkExists(href)) o.tell('There is no note at that link yet.');
      else pane.open(id).catch((err: unknown) => { o.warn(`The note could not be opened: ${String(err)}. Try the link again.`); });
    },
    suggestNotes: async (query) => {
      const from = session?.id ?? '';
      return matching((await readPages()).filter((page) => page.id !== from), query)
        .map((page) => ({ title: page.title, href: hrefTo(from, page.id), detail: page.id.split('/').slice(0, -1).join(' / ') }));
    },
  };

  // ---- saving -------------------------------------------------------------------------
  const keep = (at: Session) => kept.keep(at.id, { base: at.base, typed: at.editor.getDoc(), sent: at.sent });
  // NEO is closing: each save's words are kept before it goes, as its answer may never come
  let leaving = false;

  const CHANGED = 'This note was changed somewhere else, in the same place you were typing. Nothing has been written over. Choose which text to keep.';
  const UNSURE = 'NEO closed as this note was being saved, and what you typed last is not in it now. Nothing has been written over. Choose which text to keep.';

  function stand(at: Session, conflict: string, why = CHANGED) {
    at.conflict = conflict;
    keep(at);
    refresh();
    o.warn(why);
  }

  /** Words that may have been in the file and gone since: shown with what the file has now, for the writer to choose. */
  function ask(at: Session, html: string) {
    const both = merge(at.base, at.editor.getDoc(), html);
    if (both !== null) {
      at.editor.update(both);
      at.base = html;
      at.sent = both;
    }
    stand(at, html, both === null ? CHANGED : UNSURE);
  }

  /** A note's kept words, now that its file reads `html`: less what it has of them, or none when it has all. */
  function stillWaiting(id: string, html: string): Draft | undefined {
    const waiting = kept.get(id);
    if (!waiting) return undefined;
    const { base, typed, sent } = waiting;
    if (typed === html) kept.drop(id);
    else if (sent !== undefined && holds(base, sent, html)) {
      if (typed === sent) kept.drop(id);
      else kept.keep(id, { base: sent, typed });
    }
    return kept.get(id);
  }

  /** What the file now holds taken into the editor, with whatever was typed since `sent`. */
  function take(at: Session, sent: string, html: string) {
    const typed = at.editor.getDoc();
    const now = merge(sent, typed, html);
    if (now === null) {
      at.base = sent;
      stand(at, html);
      return;
    }
    at.base = html;
    kept.drop(at.id);
    if (now !== typed) at.editor.update(now);
    if (now !== html) later();
  }

  async function round() {
    const at = session;
    if (!at) return;
    if (at.conflict !== null) {
      keep(at);
      return;
    }
    // a rename or move under way gives the note its new id first
    await pane.held();
    const sent = at.editor.getDoc();
    if (sent === at.base) return;
    at.sent = sent;
    if (leaving) keep(at);
    const saved = await o.save(at.id, at.base, sent);
    at.sent = undefined;
    if ('html' in saved) take(at, sent, saved.html);
    else if ('conflict' in saved) stand(at, saved.conflict);
    else {
      keep(at);
      o.warn(`Your change was not saved: ${saved.why}. It is still in the editor; type again to retry.`);
    }
  }

  function flush(): Promise<void> {
    if (timer) clearTimeout(timer);
    timer = null;
    saving = saving.then(round).catch((err: unknown) => {
      console.warn('hoard: wiki pane: a note did not save', err);
      if (session) {
        session.sent = undefined;
        keep(session);
      }
      o.warn(`Your change was not saved: ${err instanceof Error ? err.message : String(err)}. It is still in the editor; type again to retry.`);
    });
    return saving;
  }

  function later() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { flush(); }, SAVE_AFTER);
  }

  /** Words kept as NEO closed whose save was made after all: the file has them, so they do not wait. */
  async function dropSaved() {
    for (const id of kept.ids()) {
      const file = await neo.invoke('pages.read', { id }) as { html: string } | null;
      if (file && session?.id !== id) stillWaiting(id, file.html);
    }
  }
  dropSaved().catch((err: unknown) => { console.warn('hoard: wiki pane: the words kept from before were not checked against their notes', err); });

  // ---- opening and closing ------------------------------------------------------------
  // NEO slides its side pane away when the pointer leaves it, and a pane that narrows from
  // under the pointer counts as left: it stays wide until the pointer goes.
  function narrow() {
    const side = pane.root.closest('aside');
    if (!side?.matches(':hover')) {
      pane.wide(false);
      return;
    }
    side.addEventListener('mouseleave', () => { if (!session) pane.wide(false); }, { once: true });
  }

  function start(page: ShownPage, typed = page.html, base = page.html) {
    pane.wide(true);
    const editor = createHtmlEditor(box, { doc: base, host, label: `Text of ${page.title}`, onChange: () => { if (session) later(); } });
    if (typed !== base) editor.update(typed);
    session = { id: page.id, editor, base, conflict: null };
    refresh();
    o.changed(true);
  }

  /** The editor closed. Words the file does not have are kept for the note. */
  function close() {
    if (!session) return;
    const { editor, base } = session;
    if (editor.getDoc() !== base) keep(session);
    session = null;
    editor.destroy();
    narrow();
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
      console.warn('hoard: wiki pane: the pages did not list, so a note\'s links are not checked', err);
    } finally {
      toggle.disabled = false;
    }
    if (o.page()?.id !== page.id || session) return;
    start(o.page()!);
    session!.editor.focus();
  }

  async function done() {
    await flush();
    if (!session || session.conflict !== null || session.editor.getDoc() !== session.base) return;
    close();
    await pane.reload();
    toggle.focus();
  }

  async function choose(useMine: boolean) {
    const at = session;
    if (!at || at.conflict === null) return;
    const typed = useMine ? at.editor.getDoc() : at.conflict;
    at.base = at.conflict;
    at.conflict = null;
    at.sent = undefined;
    // the writer's own words stay kept until they are saved
    if (!useMine) kept.drop(at.id);
    at.editor.update(typed);
    refresh();
    o.warn('');
    at.editor.focus();
    await flush();
  }

  toggle.addEventListener('click', () => { if (session) done(); else open(); });
  mine.addEventListener('click', () => { choose(true); });
  theirs.addEventListener('click', () => { choose(false); });
  box.addEventListener('focusout', () => { if (timer) flush(); });
  window.addEventListener('blur', () => { if (timer) flush(); });
  // NEO is closing, or the window is: the save goes now, but its answer may never come, so
  // the words are kept as well. A save that does answer drops them.
  window.addEventListener('beforeunload', () => {
    if (!session || session.editor.getDoc() === session.base) return;
    leaving = true;
    keep(session);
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
  }, true);

  /** The pane drew a page, or none: the same note takes in what the file now holds; another ends the editing. */
  function shown() {
    const page = o.page();
    if (session && page?.id === session.id) {
      if (session.conflict !== null && session.sent !== undefined && holds(session.base, session.sent, page.html)) {
        session.conflict = null;
        session.base = session.sent;
        session.sent = undefined;
        o.warn('');
      }
      if (session.conflict === null) take(session, session.base, page.html);
    } else {
      close();
      const waiting = page && stillWaiting(page.id, page.html);
      if (page && waiting) {
        start(page, waiting.typed, waiting.base);
        session!.sent = waiting.sent;
        if (waiting.sent === undefined) take(session!, waiting.base, page.html);
        else ask(session!, page.html);
      }
    }
    refresh();
  }

  /** The note renamed or moved: what is kept by its id follows it. */
  function renamed(from: string, to: string) {
    if (session?.id === from) session.id = to;
    const waiting = kept.get(from);
    if (waiting) { kept.drop(from); kept.keep(to, waiting); }
  }

  return {
    shown,
    refresh,
    renamed,
    flush,
    editing: () => !!session,
    /** For tests and the console. */
    state: () => ({ editing: session?.id ?? null, conflict: typeof session?.conflict === 'string', pending: !!timer, kept: kept.ids(), text: session?.editor.getDoc() ?? null }),
  };
}
