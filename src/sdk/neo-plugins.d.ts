// The plugin API, versions 1 to 9, as types. plugins.js implements the window half
// (what activate(neo) receives) and plugins-main.js the main half (what a manifest's
// `main` entry's activate(host) receives); this file follows them.

// ---- Window half -------------------------------------------------------------------

/**
 * A place in the open book: captureCaret's shape (app.js) plus a length. pIdx indexes
 * the chapter's paragraphs on the page, as chapter(chId).paragraphs counts them; off
 * and len are UTF-16 units of the paragraph's text, counted across any inline elements
 * as captureCaret counts them, so an emoji is two units and a placeholder's flag one.
 * A place lies inside one paragraph. NeoPlugins.validPlace checks the shape.
 */
interface NeoPlace {
  chId: string;
  /** Whole number, 0 or more. */
  pIdx: number;
  /** Whole number, 0 or more. */
  off: number;
  /**
   * Whole number, 0 or more. From where() and the selection event: the length selected
   * when the selection starts and ends in one paragraph, else 0.
   */
  len: number;
  /** The page's scrollTop, a finite number of 0 or more. Only go uses it. */
  scroll?: number;
}

/** Each event's detail. Every listener of an event is handed the same frozen object. */
interface NeoEvents {
  'book-open': { readonly bookId: string };
  'book-close': { readonly bookId: string };
  /** At most once a frame for each chapter that changed. */
  'chapter-change': { readonly bookId: string; readonly chId: string };
  /**
   * After each write of a chapter lands. html is the text the write put in the file;
   * previous is what the file held just before it, as this window knew it (read when the
   * book opened, written by it, or handed back by another device's change), and null
   * when it never knew, as for a chapter it has just made.
   */
  'chapter-saved': { readonly bookId: string; readonly chId: string; readonly html: string; readonly previous: string | null };
  /** At most once a frame; place is null off the manuscript. */
  selection: { readonly place: Readonly<NeoPlace> | null };
  /** The chapters were drawn anew; the host has already rebuilt every highlight. */
  rendered: { readonly bookId: string };
  /** API 7: the page column opened, or closed by the writer or by a plugin. */
  'column-open': Record<string, never>;
  'column-close': Record<string, never>;
  /** API 7: the Notes screen came into view, or gave way to the shelf or a book. */
  'notes-open': Record<string, never>;
  'notes-close': Record<string, never>;
  /** API 9: the open book's own facts changed here (its title, its goal, its hub), and are saved shortly. book() has them now. */
  'book-change': { readonly bookId: string };
}

type NeoEventName = keyof NeoEvents;

/** A copy of the open book's book.json. */
interface NeoBook {
  id: string;
  title?: string;
  /** The words the book aims for; 0 or none when no goal is set. */
  wordGoal?: number;
  /** The page id of the book's hub, set by setHub. */
  hub?: string;
  chapterOrder: string[];
  [key: string]: unknown;
}

/** A chapter of the open book: its HTML as NEO holds it, and each paragraph's text. */
interface NeoChapter {
  id: string;
  html: string;
  paragraphs: string[];
}

/** What activate(neo) receives for API 1. */
interface NeoApi {
  /** Throws TypeError for an event name it does not know. Returns the unsubscribe. */
  on<E extends NeoEventName>(event: E, fn: (detail: NeoEvents[E]) => void | Promise<void>): () => void;
  /** A copy of the open book; null on the shelf and while a shelf export borrows a book. */
  book(): NeoBook | null;
  /** A chapter of the open book, or null. */
  chapter(chId: string): NeoChapter | null;
  /**
   * A tab of the plugin's own beside Notes, Outline and Darlings, named
   * plugin:<plugin>:<id>, and the element shown under its title when the writer opens
   * it. Throws TypeError for an id that does not match ^[a-z][a-z0-9-]{0,31}$, a blank
   * title, or an id added already.
   */
  addPane(pane: { id: string; title: string }): { readonly element: HTMLDivElement };
  /**
   * Binds the handler for a command the plugin's plugin.json declares, run from the
   * Plugins menu; a throw or a rejection is logged each time. Throws TypeError for a
   * command the plugin.json does not declare, a run that is not a function, or a
   * command bound already.
   */
  addCommand(commandId: string, run: () => void | Promise<void>): void;
  /**
   * The plugin's one quiet line among the counters, in a slot made the first time it
   * has something to say; '' hides it. Throws TypeError for anything but a string.
   */
  status(text: string): void;
  /**
   * Calls the plugin's own main half: resolves with what its handler for the channel
   * returns, and rejects with an Error that names the plugin and the channel and carries
   * the handler's message (the handler's error is logged in neo-errors.log, with its
   * stack: the first of a channel's failures, then at most one a minute, with a count of
   * those left out). A channel matches ^[a-z][a-z0-9.-]{0,63}$.
   * The plugin's id is filled in for it, which prevents mistakes but is no wall: every
   * plugin's script runs in NEO's page, and any of them can reach any main half.
   * Rejects without calling when the plugin is not active (its activate failed).
   * The main half does not log a refusal (a bad channel, a channel it never took); it
   * rejects to the caller. A caller that drops the promise has the rejection logged in
   * neo-errors.log under the plugin's name, at most once a minute, with a count of those
   * left out, and nothing is shown to the writer.
   */
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/**
 * Why replace changed nothing. A refusal is final: nothing queues or retries it.
 * - busy: an input method is composing a word.
 * - hidden: no book is open or it is closing (an edit then would miss the save that
 *   closes the book), or the writer is off the manuscript.
 * - missing: the place is not on the page, by the rules go uses.
 * - stale: the text at the place is not expectedText.
 * - blocked: the plugin failed to activate; the place is on a ghost line (an outline
 *   note) or in a chapter the writer cannot type in that no plugin holds; a
 *   beforeinput listener cancelled the edit, or the editor would not make it; or the
 *   paragraph came out other than asked, in which case an edit the editor made is
 *   undone.
 */
type NeoReplaceRefusal = 'busy' | 'hidden' | 'missing' | 'stale' | 'blocked';

type NeoReplaceResult = { ok: true } | { ok: false; reason: NeoReplaceRefusal };

/** What activate(neo) receives for API 2: API 1, plus where, go, replace and highlight. */
interface NeoApiV2 extends NeoApi {
  /**
   * Where the writer is: the caret's place, with len the length selected when the
   * selection starts and ends in one paragraph, else 0, and the page's scroll. null with
   * no book open, off the manuscript, or with no caret in a chapter.
   */
  where(): NeoPlace | null;
  /**
   * Takes the writer to a place: switches to the manuscript, puts the caret at the
   * place's start and selects off to off + len. With scroll given the page scrolls
   * there, else the caret sits a third of the way down, as when a book opens. Returns
   * false, with nothing moved, when the place is not in the open book (its chapter is
   * not drawn or not in the book's order, its paragraph is not there, it runs past the
   * paragraph's end, or either end falls inside a character) or the plugin failed to
   * activate; false, with nothing selected, when the place is gone once the manuscript
   * is up. Throws TypeError for a value that is not a place.
   */
  go(place: NeoPlace): boolean;
  /**
   * Rewrites the text at a place through the editor, as typing writes it: the writer's
   * undo takes it back, and NEO saves it as it saves typing. The writer's selection,
   * focus and scroll stay where they were, the selection's ends moving with the text
   * after the edit in its paragraph; the place's scroll plays no part. Before the
   * edit the chapter receives a synthetic, bubbling, cancelable beforeinput event
   * (inputType 'insertText', data newText) that every beforeinput listener sees, NEO's
   * and any plugin's; a listener that cancels it refuses the edit as blocked.
   * Rejects with TypeError for a value that is not a place, an expectedText that is not
   * a string of exactly place.len UTF-16 units, or a newText that is not a string or
   * holds a line break (\r or \n).
   */
  replace(place: NeoPlace, expectedText: string, newText: string): Promise<NeoReplaceResult>;
  /**
   * Marks places on the page under a name, with the CSS Highlight API, in place of what
   * the name marked before; an empty list clears it. The page's CSS highlights hold it
   * as plugin-<id>-<name>, which the plugin's own stylesheet styles with
   * ::highlight(plugin-<id>-<name>). Nothing reaches the chapter's HTML, its file or the
   * undo history. The host keeps copies of the places (their scroll is ignored) and
   * builds the marks again from them each time the chapters are drawn anew, before
   * rendered is heard; a place not on the page, by the rules go uses, is left out.
   * Between drawings the marks move with the writer's typing, but the places kept do
   * not, so after a redraw a mark can sit on other text: send the places again on
   * chapter-change or rendered. Highlights are cleared when the book closes and are not
   * restored when it opens again; with no book open nothing is kept. They are cleared
   * when the plugin fails to activate, and a plugin that failed marks nothing.
   * Throws TypeError for a name that does not match ^[a-z][a-z0-9-]{0,31}$, a places
   * value that is not an array, an item that is not a place, or a key another plugin
   * holds: plugin ab's 'c-d' and plugin ab-c's 'd' are both plugin-ab-c-d, which belongs
   * to the first to mark it until that plugin clears it.
   */
  highlight(name: string, places: readonly NeoPlace[]): void;
}

/** A pane as API 3 makes it: its element, and a way to bring it in front of the writer. */
interface NeoPaneV3 {
  readonly element: HTMLDivElement;
  /**
   * Brings the pane in front of the writer, in answer to their own action (a click on a
   * highlight, a command). A tab is switched to. A side section opens the right-hand pane
   * and scrolls into view; on the Notes, Outline and Darlings tabs, where the section is
   * hidden, nothing moves. false with no book open, where nothing moved, or once the
   * plugin failed to activate.
   */
  show(): boolean;
}

/** What activate(neo) receives for API 3: API 2, with side sections and holds. */
interface NeoApiV3 extends Omit<NeoApiV2, 'addPane'> {
  /**
   * Holds chapters of the open book, in place of those this plugin held before; [] lets
   * them go. A held chapter can be read, selected and copied but not typed in: no key,
   * paste, cut, drop or input method changes it. Its body is not editable, as NEO's
   * contents page is not, its .chapter section carries data-held for the plugin's
   * stylesheet, and the host moves and draws the caret there (the neo-held-caret
   * highlight). Only typing stops: Find and Replace, moving outline cards and a chapter
   * from another device still change it. A chapter is held while any plugin holds it.
   * Holds go when the book closes, with nothing kept while no book is open, and when the
   * plugin fails to activate. replace still edits a held chapter, outside the writer's
   * undo: the writer's Ctrl+Z (⌘Z) does not take that edit back. Throws TypeError for
   * anything but an array of non-empty strings.
   */
  hold(chIds: readonly string[]): void;
  /**
   * As API 1's addPane, and with side: true a section of the right-hand pane instead of
   * a tab: the title as its heading and the element under it, after NEO's own lists. It
   * shows wherever the pane shows Notes & Comments, so beside the manuscript and not on
   * the Notes, Outline or Darlings tabs. Tabs and sections share one set of ids. Throws
   * TypeError as API 1's does, and for a key other than id, title and side, or a side
   * that is not a boolean.
   */
  addPane(pane: { id: string; title: string; side?: boolean }): NeoPaneV3;
}

/** What activate(neo) receives for API 4: API 3, plus open. */
interface NeoApiV4 extends NeoApiV3 {
  /**
   * Opens a book of the library, on a shelf or not, by the shelf's own path: back to the
   * shelf, which saves and closes the open book (book-close), then the book (book-open).
   * Resolves true once it is the open book, at once when it already is; false when it
   * did not open (its book.json does not read, or the plugin failed to activate), which
   * leaves the writer on the shelf. Throws TypeError for anything but a non-empty string.
   */
  open(bookId: string): Promise<boolean>;
}

/** A pane as API 5 makes it: API 3's, and a side section can widen the right-hand pane. */
interface NeoPaneV5 extends NeoPaneV3 {
  /**
   * Asks for a wider right-hand pane while on, for work in the section (editing, say),
   * and lets it go with false. The pane is wide while any section asks; one false undoes
   * an ask however often it was made, and a plugin that fails lets go of its own. Where
   * the writer keeps the pane open beside the page, the page moves over for it. Does
   * nothing once the plugin failed to activate. Throws TypeError on a tab, which has no
   * width of its own to give, and for anything but true or false.
   */
  wide(on: boolean): void;
}

/** What activate(neo) receives for API 5: API 4, with panes that can widen. */
interface NeoApiV5 extends NeoApiV4 {
  addPane(pane: { id: string; title: string; side?: boolean }): NeoPaneV5;
}

/** Paragraphs of a chapter on the page: count of them, from pIdx on, or with a count of 0 the point before pIdx. */
interface NeoParagraphs {
  chId: string;
  pIdx: number;
  count: number;
}

/** What activate(neo) receives for API 6: API 5, with whole paragraphs read and replaced. */
interface NeoApiV6 extends NeoApiV5 {
  /**
   * The HTML inside each paragraph of a chapter of the open book, indexed as chapter()'s
   * paragraphs are; null for a chapter that is not in the open book.
   */
  paragraphHTML(chId: string): string[] | null;
  /**
   * Puts whole paragraphs in the place of others through the editor, so one undo of the
   * writer's takes all of it back, and NEO saves it as it saves typing. With a count of 0
   * they go in before pIdx (at the end, for the number of paragraphs there are); with an
   * empty list the others go, and leave an empty line where no paragraph is beside them. The
   * selection, focus and scroll stay, but for an end in a paragraph that went, which goes
   * to the first that came. expected is what paragraphHTML gave for the count
   * paragraphs. Each string of paragraphs is one <p>, cleaned to what NEO's own chapters
   * hold: other elements lose their tags and keep their words.
   * Refused as replace is, with nothing changed: missing also when something that is not a
   * paragraph, such as a heading, stands between the paragraphs, and stale when one of
   * them holds other HTML than expected. Rejects with TypeError for arguments that are
   * not these, or with nothing to take out and nothing to put in.
   */
  replaceParagraphs(at: NeoParagraphs, expected: readonly string[], paragraphs: readonly string[]): Promise<NeoReplaceResult>;
  /**
   * Writes a chapter of the open book to its file now, as the page has it, and not when
   * NEO's own timer comes round. Resolves once the file holds it; rejects when it could not be
   * written (NEO tries again by itself) or the chapter is not in the open book.
   */
  saveChapter(chId: string): Promise<void>;
}

/**
 * The page column (API 7): the host's one region beside the manuscript, full height, with a
 * divider the writer drags. Every call of column() hands back the same element. Taking it makes
 * the column's shortcut (Ctrl+Backslash, View > Page Column) work; a plugin that fails gives it back,
 * closed and emptied.
 */
interface NeoColumn {
  readonly element: HTMLDivElement;
  /** Opens the column; true once it is open, false once the plugin failed to activate. */
  open(): boolean;
  /** Closes it; the keyboard goes back to the book's caret if it was in the column. */
  close(): void;
  isOpen(): boolean;
  /** Told each time it closes, whoever closed it. Returns the unsubscribe. */
  onClose(fn: (detail: Record<string, never>) => void): () => void;
  /** Told when its width changes while it is open. Returns the unsubscribe. */
  onResize(fn: (detail: { readonly width: number }) => void): () => void;
}

/**
 * The Notes screen (API 7): the host's one region that shows with no book open, a list on the left
 * and a page on the right. Every call of notes() hands back the same two elements. Taking it makes the
 * Books | Notes switch show; a plugin that fails gives it back, emptied.
 */
interface NeoNotesScreen {
  readonly list: HTMLDivElement;
  readonly page: HTMLElement;
  /** Whether it shows now: 'notes-open' and 'notes-close' tell when that changes. */
  isOpen(): boolean;
  /** Where only one side fits, as on a phone, turns to the page. Elsewhere it changes nothing. */
  showPage(): void;
  /** The same, to the list. */
  showList(): void;
}

/** What activate(neo) receives for API 7: API 6, with nav tabs, the page column and the Notes screen. */
interface NeoApiV7 extends NeoApiV6 {
  /**
   * As API 5's addPane, and with nav: true a tab of the left-hand pane, beside Chapters, whose
   * show() opens that pane on the tab. A pane is a nav tab or a side section, not both.
   */
  addPane(pane: { id: string; title: string; side?: boolean; nav?: boolean }): NeoPaneV5;
  column(): NeoColumn;
  notes(): NeoNotesScreen;
}

/**
 * A whole book, as addBook takes it: BookDraft in src/store/types.ts, which has the parts. The
 * author and the names of its tabs are the library's where the draft has none.
 */
type NeoBookDraft = import('../store/types.ts').BookDraft;

/** What activate(neo) receives for API 8: API 7, and books. */
interface NeoApiV8 extends NeoApiV7 {
  /**
   * Makes a book in one step and puts it on the first shelf of the writer's current name.
   * `shelved` is false when the book was saved and the shelf was not: the book is in the
   * library, and asking again would make a second. Rejects when no book was made.
   */
  addBook(draft: NeoBookDraft): Promise<{ id: string; shelved: boolean }>;
}

/** What activate(neo) receives for API 9: API 8, and a book's hub. */
interface NeoApiV9 extends NeoApiV8 {
  /**
   * Names the hub of the open book, a page id under projects/, or takes it off with null.
   * Resolves once the book is saved so. Rejects, and changes nothing, when the id is not such a
   * page's, when no book is open, or when the book did not save.
   */
  setHub(id: string | null): Promise<void>;
}

interface NeoPluginBase {
  /** The id in the plugin's plugin.json. */
  id: string;
}

/**
 * A plugin's apiVersion must be the one its plugin.json gives, and one of
 * NeoPlugins.apiVersions; else it is refused and the refusal logged.
 * activate is called once the plugin registers. A throw, or a rejected promise, is
 * logged and takes away everything the plugin added. When a book is already open, the
 * plugin then hears book-open for it; an async activate hears it after it settles.
 * A rejection the plugin leaves unhandled is logged under its name, at most once a
 * minute, and kept from the writer only when the host made it (an invoke or a replace
 * the host refused) or it is an Error thrown in the plugin's script. Anything else (a
 * thrown string, a plain object, a direct window.neo call) is logged by NEO every time
 * and shows the writer a notice.
 */
interface NeoPluginV1 extends NeoPluginBase {
  apiVersion: 1;
  activate(neo: NeoApi): void | Promise<void>;
}

interface NeoPluginV2 extends NeoPluginBase {
  apiVersion: 2;
  activate(neo: NeoApiV2): void | Promise<void>;
}

interface NeoPluginV3 extends NeoPluginBase {
  apiVersion: 3;
  activate(neo: NeoApiV3): void | Promise<void>;
}

interface NeoPluginV4 extends NeoPluginBase {
  apiVersion: 4;
  activate(neo: NeoApiV4): void | Promise<void>;
}

interface NeoPluginV5 extends NeoPluginBase {
  apiVersion: 5;
  activate(neo: NeoApiV5): void | Promise<void>;
}

interface NeoPluginV6 extends NeoPluginBase {
  apiVersion: 6;
  activate(neo: NeoApiV6): void | Promise<void>;
}

interface NeoPluginV7 extends NeoPluginBase {
  apiVersion: 7;
  activate(neo: NeoApiV7): void | Promise<void>;
}

interface NeoPluginV8 extends NeoPluginBase {
  apiVersion: 8;
  activate(neo: NeoApiV8): void | Promise<void>;
}

interface NeoPluginV9 extends NeoPluginBase {
  apiVersion: 9;
  activate(neo: NeoApiV9): void | Promise<void>;
}

type NeoPlugin = NeoPluginV1 | NeoPluginV2 | NeoPluginV3 | NeoPluginV4 | NeoPluginV5 | NeoPluginV6 | NeoPluginV7 | NeoPluginV8 | NeoPluginV9;

declare const NeoPlugins: {
  readonly apiVersions: readonly (1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9)[];
  register(plugin: NeoPlugin): void;
  /**
   * true when a value is a place: an object with chId a non-empty string, pIdx, off and
   * len whole numbers of 0 or more, scroll absent or a finite number of 0 or more, and
   * no other keys. It says nothing of whether the place is in the open book.
   */
  validPlace(value: unknown): value is NeoPlace;
};

// ---- Main half ---------------------------------------------------------------------

/** A write from the window that has landed. name is 'book' for book.json. */
interface NeoAfterWrite {
  readonly kind: 'chapter' | 'aux' | 'json' | 'meta';
  readonly bookId: string;
  readonly name: string;
}

/**
 * What a main entry's activate(host) receives. NEO calls activate once the window has its
 * plugin list, or 5 s after the first main half is held back if no window has asked, on
 * its main thread: what runs before activate's first await delays NEO's other work, so
 * heavy work belongs after it. An activate that returns a promise has
 * 10 s to settle. Past that, NEO logs once that the plugin did not finish activating and
 * refuses its invokes from then on, with an Error that says so, even if the promise
 * settles later; handlers and listeners the plugin added are dropped.
 */
interface NeoMainHost {
  readonly id: string;
  /**
   * Answers neo.invoke(channel, payload) from this plugin's window half. Throws
   * TypeError for a name that is no channel or a channel that has a handler already.
   * Any script in NEO's page can reach the handler, not only this plugin's window half.
   */
  handle(channel: string, fn: (payload: unknown) => unknown): void;
  /**
   * The plugin's own object under plugins[id] in NEO's settings.json. Both throw when
   * settings.json is there but cannot be read or parsed; set then writes nothing.
   */
  readonly settings: {
    get(): Record<string, unknown>;
    set(settings: Record<string, unknown>): void;
  };
  readonly paths: {
    /** The library folder as it is now. */
    library(): string;
    /** NEO's own app-data folder. */
    readonly userData: string;
    /** The plugin's own folder. */
    readonly plugin: string;
  };
  /** error and warn go to neo-errors.log, info and debug to the console. */
  log(level: 'error' | 'warn' | 'info' | 'debug', message: string, data?: unknown): void;
  /** Heard after the window has its answer; returns the unsubscribe. */
  onAfterWrite(fn: (event: NeoAfterWrite) => void | Promise<void>): () => void;
}
