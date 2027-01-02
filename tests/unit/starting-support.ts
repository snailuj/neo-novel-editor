// NEO's window on a library in memory: the page column as it is (pane.ts, note-edit.ts,
// pane-marks.ts), which can be closed and opened again, with a disk or a server that fails when told
// to. For the tests of notes begun from a link. Set up a clock with mock.timers before start().
import { type as typeIn } from './note-editor/mount.ts';
import { mock } from './note-editor/kit.ts';
import { startPaneMarks } from '../../src/hoard/marks/pane-marks.ts';
import { readNote } from '../../src/hoard/names/facts.ts';
import { titleOf } from '../../src/hoard/pages/identity.ts';
import { startWikiPane } from '../../src/hoard/wiki/pane.ts';
import { textOf } from '../../src/librarian/html-note.ts';
import { key } from '../../src/librarian/links.ts';

const globals = globalThis as unknown as Record<string, unknown>;
globals['CSS'] = { highlights: new Map(), escape: String };
globals['Highlight'] = class {};
globals['IntersectionObserver'] = class { observe() {} disconnect() {} };
Element.prototype.checkVisibility = () => true;
Element.prototype.scrollTo = () => {};

export const turns = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((resolve) => { setImmediate(resolve); }); };
/** Time goes by, and what it set off is done. */
export async function after(ms: number) {
  mock.timers.tick(ms);
  await turns();
}

export const note = (title: string, body: string) => `<!doctype html>\n<meta charset="utf-8">\n<title>${title}</title>\n<body>\n<h1>${title}</h1>\n${body}\n</body>\n`;
/** The words a reader sees in a note's body, each line apart. */
export const linesOf = (html: string) => [...html.slice(html.indexOf('<body>')).matchAll(/<(p|h1)>([\s\S]*?)<\/\1>/g)].map((m) => textOf(m[2]!));

/** What a call to the main half meets: an answer, no way through, or a change made whose answer is lost. */
export type Way = 'through' | 'away' | 'lost';

/** The files, and whoever answers for them. */
export class Library {
  files = new Map<string, string>();
  way: Way = 'through';
  /** Calls that fail by themselves, and those with no answer until they are let go. */
  broken = new Set<string>();
  private held = new Map<string, { until: Promise<void>; id?: string }>();
  /** Folders the server does not share. */
  unshared = new Set<string>();
  /** Each change asked for, in order, whether it was made, and the note that went by the file's name then, besides its title. */
  asked: { channel: string; id: string; html: string; made: boolean; way: Way; other?: string }[] = [];
  private revision = 1;
  private named = '';

  constructor(files: Record<string, string>) { this.files = new Map(Object.entries(files)); }

  private listed() { return [...this.files.keys()].map((id) => ({ id, tree: id.split('/')[0], path: id.slice(id.indexOf('/') + 1), title: titleOf(id) })); }

  private change(channel: string, id: string, html: string, refused: () => string | null) {
    const why = refused();
    const other = [...this.files].find(([at, text]) => at !== id && readNote(at, text).aliases.some((name) => key(name) === key(titleOf(id))))?.[0];
    this.asked.push({ channel, id, html, made: !why, way: this.way, other });
    if (!why) this.files.set(id, html);
    return why;
  }

  private readonly answers: Record<string, (ask: never) => unknown> = {
    'pages.list': () => this.listed(),
    'pages.read': ({ id }: { id: string }) => (this.files.has(id) ? { id, title: titleOf(id), html: this.files.get(id) } : null),
    'pages.create': ({ tree, path, html }: { tree: string; path: string; html: string }) => {
      const id = `${tree}/${path}`;
      const why = this.change('pages.create', id, html, () => {
        if (this.unshared.has(tree)) return `"${id}" is not a page: the server does not serve it`;
        return this.listed().some((p) => p.tree === tree && key(p.title) === key(titleOf(id))) ? `"${titleOf(id)}" is already a page in ${tree}` : null;
      });
      if (why) throw new Error(`plugin hoard: pages.create failed: ${why}`);
      return this.listed().find((p) => p.id === id);
    },
    'pages.edit': ({ page, before, after }: { page: string; before: string; after: string }) => {
      const reason = this.change('pages.edit', page, after, () => (!this.files.has(page) ? 'missing' : this.files.get(page) === before ? null : 'stale'));
      return reason ? { ok: false, reason } : { ok: true };
    },
    'pages.names': ({ since }: { since?: number }) => {
      const rows = [...this.files].map(([id, html]) => { const { title, folder, aliases, words } = readNote(id, html); return { id, title, folder, aliases, words, mtime: 0 }; });
      const now = JSON.stringify(rows);
      if (now !== this.named) this.revision++;
      this.named = now;
      return since === this.revision ? { revision: this.revision } : { revision: this.revision, rows };
    },
    'pages.properties': () => ({ keys: [], fixed: {}, used: {} }),
    'marks.list': ({ page }: { page: string }) => { if (!this.files.has(page)) throw new Error(`${page} is not a page`); return []; },
    'review.owners': () => ({ librarian: [] }),
  };

  /** No answer to a call from now, or to one for `id` alone, until what this gives is run. */
  hold(channel: string, id?: string): () => Promise<void> {
    let go = () => {};
    this.held.set(channel, { until: new Promise((resolve) => { go = resolve; }), id });
    return async () => { this.held.delete(channel); go(); await turns(); };
  }

  async answer(channel: string, ask: never): Promise<unknown> {
    const held = this.held.get(channel);
    if (held && (!held.id || held.id === (ask as { id?: string } | undefined)?.id)) await held.until;
    const { way } = this;
    if (way === 'away' || this.broken.has(channel)) throw new Error('the server does not answer');
    const got = structuredClone(this.answers[channel]!(ask ?? {} as never));
    if (way === 'lost') throw new Error('the server does not answer');
    return got;
  }
}

type Listener = [EventTarget, ...Parameters<EventTarget['addEventListener']>];

export class NeoWindow {
  pane!: ReturnType<typeof startWikiPane>;
  marks!: ReturnType<typeof startPaneMarks>;
  readonly library: Library;
  readonly vault: string;
  /** What the pages' titles are read again for. */
  changes = 0;
  saved: { page: string; before: string; after: string }[] = [];
  private on = new Map<string, (() => void)[]>();
  private notesOpen = true;
  private heard: Listener[] = [];
  private open = true;

  constructor(library: Library, vault = 'v') { this.library = library; this.vault = vault; }

  async start() {
    document.body.replaceChildren();
    const targets = [window, document] as EventTarget[];
    const listens = targets.map((target) => target.addEventListener);
    for (const target of targets) {
      const listen = target.addEventListener.bind(target);
      target.addEventListener = (...args: Parameters<typeof listen>) => { this.heard.push([target, ...args]); listen(...args); };
    }
    const part = (className: string, into: Element = document.body) => into.appendChild(Object.assign(document.createElement('div'), { className }));
    const [column, tab, page, left] = [part('column'), part('tab'), part('notes-page'), part('notes-left')];
    page.tabIndex = -1;
    const list = part('notes-list', left);
    const neo = {
      column: () => ({ element: column, isOpen: () => !this.notesOpen, open() {}, close() {} }),
      addPane: () => ({ element: tab, show() {} }),
      notes: () => ({ page, list, isOpen: () => this.notesOpen, showPage() {}, showList() {} }),
      on: (name: string, fn: () => void) => { this.on.set(name, [...this.on.get(name) ?? [], fn]); },
      book: () => null,
      status: () => {},
      invoke: (channel: string, ask: never) => (this.open ? this.library.answer(channel, ask) : new Promise(() => {})),
    };
    this.pane = startWikiPane(neo as never, { changed: () => { this.changes++; } });
    this.marks = startPaneMarks(neo as never, this.pane as never, { vault: this.vault, pages: () => ({ get: () => undefined }), saved: (change) => { this.saved.push(change); } });
    targets.forEach((target, i) => { target.addEventListener = listens[i]!; });
    await turns();
  }

  /** The window closed: `lands` when what it sent as it closed still reaches the library. */
  async close(lands: boolean) {
    if (!lands) this.open = false;
    window.dispatchEvent(new Event('beforeunload'));
    await turns();
    this.open = false;
    for (const [target, ...args] of this.heard.splice(0)) target.removeEventListener(...args);
    document.body.replaceChildren();
    const now = Date.now();
    mock.timers.reset();
    mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  }

  /** NEO asks for what is not saved before the open book closes, and waits for it. */
  async bookClosed() { await Promise.all((this.on.get('book-close') ?? []).map((fn) => fn())); }

  /** From the Notes screen to beside a book, or back. */
  async move(toNotes: boolean) {
    this.notesOpen = toNotes;
    if (toNotes) for (const fn of this.on.get('notes-open') ?? []) fn();
    else {
      for (const name of ['notes-close', 'book-open']) for (const fn of this.on.get(name) ?? []) fn();
    }
    await turns();
  }

  get view() {
    const content = document.querySelector('.hoard-note-editor .cm-content') as unknown as { cmTile: { view: Parameters<typeof typeIn>[0]['view'] } } | null;
    if (!content) throw new Error('no note is open');
    return content.cmTile.view;
  }
  get text() { return this.marks.state().note.text as string | null; }
  get lines() { return linesOf(this.text ?? ''); }
  get shown() { return this.pane.shown()?.id ?? null; }
  private read = (selector: string) => {
    const at = document.querySelector<HTMLElement>(selector);
    return at && !at.closest('[hidden]') ? at.textContent : '';
  };
  get line() { return this.read('.hoard-note-state'); }
  get alert() { return this.read('.hoard-note-problem'); }
  get heardState() { return document.querySelector('.hoard-note-said')!.textContent; }
  get status() { return this.read('.hoard-pane-marks .hoard-status'); }
  get problem() { return this.read('.hoard-pane-marks > .hoard-alert'); }
  get comments() { return this.read('.hoard-pane-marks .hoard-empty'); }
  get offers() { return [...document.querySelectorAll<HTMLElement>('.hoard-unmade-note:not([hidden]) p')].map((p) => p.textContent!); }
  get menuGrey() { return document.querySelector<HTMLButtonElement>('.hoard-col-actions')!.disabled; }

  button(words: string, within: ParentNode = document) {
    return [...within.querySelectorAll('button')].find((b) => b.textContent === words && !b.closest('[hidden]'));
  }
  async press(words: string) {
    const button = this.button(words);
    if (!button) throw new Error(`no button says ${words}`);
    button.click();
    await turns();
  }

  type(text: string) { typeIn(this, text); }
  /** Typed at the end of the note's last line. */
  typeAtEnd(text: string) {
    const doc = this.view.state.sliceDoc();
    this.view.dispatch({ selection: { anchor: doc.lastIndexOf('</p>') } });
    this.type(text);
  }
  /** All the writer typed under the heading taken out. */
  clear() {
    const doc = this.view.state.sliceDoc();
    const [from, to] = [doc.indexOf('<p>') + 3, doc.lastIndexOf('</p>')];
    if (from < to) this.view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: 'delete.backward' });
  }
  /** The caret in the link that has these words, and Ctrl+Enter. */
  async follow(link: string) {
    const at = this.view.state.sliceDoc().indexOf(link);
    if (at < 0) throw new Error(`the note has no ${link}`);
    this.view.dispatch({ selection: { anchor: at + 3 + (link.startsWith('<') ? link.indexOf('>') : 0) } });
    this.view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
    await turns();
  }
}
