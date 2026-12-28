// The page view: the stored page shown in the host's page column (API 7, split-column.js),
// beside the book being written. A stored page is a file in the library's wiki/ or sources/
// folder, its id such as wiki/People/Ada.html. Following a [[link]] in the manuscript shows its
// page here, opens the column and leaves the caret where it was (wiki/window.ts); links on the
// page shown move the column to their page; Back and Forward (Alt+Left and Alt+Right in the
// column) walk the trail. A link reaches a page by its title, a wiki page before a source
// (pages/titles.ts), against the list read when the page is drawn and read again when the link
// is followed. The Pages tree (wiki/pane-tree.ts) lists the stored pages on a tab of the left
// pane, to open, make, rename and move; the trail follows a rename.
//
// The same page and tree also stand on the Notes screen, with no book open: the two places, and
// what differs between them, are in wiki/places.ts, and stand() moves from one to the other. With
// nothing picked there it shows the notes changed lately (front.ts), the first stop of that trail.
//
// An ordinary HTML note is shown by its own editor, which stands in the page's place (note-edit.ts).
//
// The column reads a page through the main half, from its file, so it shows the page as last
// saved, kept to its paragraphs, their wiki classes and NEO's inline formatting
// (pageBlocks). A real link or image on the page is a locked chip in the text, kept as
// written. The page is edited in place (wiki/pane-edit.ts), so before the column shows
// another page, or this one again, it waits for what was typed to be saved (beforeLeave).
// It never takes the focus from the manuscript: only a click or a key inside the column moves
// the focus, and then it stays in the column.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
// split-view-design.md, "State machine", has the two tables: A, where the column sits, which
// the host keeps (split-column.js), and B, the page in it. Built here from B: Empty (no stop in
// the trail: the words and Show Pages), Opening (title kept until the read answers; a newer
// request wins, by the counter asked), Reading, and Unsaved (pane-edit.ts saves 800 ms after
// typing stops; going to a page waits for the save). A page that is gone says so in the
// status line, as the pane did. Repeats: opening the page shown adds no stop; Ctrl+\ toggles
// and reopens on the same page, which stays drawn while the column is closed; Close is gone
// once pressed; Back at the start and Forward at the end are disabled. F2 and the page menu's
// Rename and Move open the tree's one form under the page's row on the Pages tab (tree.ts,
// table B), so one field is open at a time. Not built from B yet: Save failed with Save
// again, Gone as read-only text, "Opening…" after 300 ms, and a scroll place per stop.
import { isHtmlNote, noteHref, pathFrom } from '../../librarian/html-note.ts';
import { paragraphHtml } from '../html.ts';
import { key } from '../../librarian/links.ts';
import { rivalsOf, titleOf } from '../pages/identity.ts';
import { t, why } from '../say.ts';
import { doneInTime, sayingWhenSlow } from '../slow.ts';
import { keysFree } from '../stayed.ts';
import { openOutside } from '../web-link.ts';
import type { Spot } from './edit.ts';
import { FRONT, startFront } from './front.ts';
import { linksIn, resolverOf, type Resolver } from './links.ts';
import type { NoteView } from './note-edit.ts';
import { newNotes } from './new-note.ts';
import { startOf, type StartAsk, type Unmade } from './note-start.ts';
import { NOT_WRITTEN, startNotWritten } from './not-written.ts';
import { notesMenu, notesParts } from './notes-parts.ts';
import { lift } from './page-undo.ts';
import { heldWhole, sourcesIn, TAG_SOURCE, TAG_WORDS, type Source } from './pane-inline.ts';
import { startPagesTree } from './pane-tree.ts';
import { besideBook, onNotesScreen, type Place } from './places.ts';
import { selectAgain, selectionIn } from './points.ts';
import { rowName, type Listed, type Row } from './tree.ts';

/** The page shown, as the column's editing and marks see it. `unmade`: it has no file, as it is only being started or its file has gone. `whose` is a promise where the answer is slow. */
export interface ShownPage { id: string; title: string; html: string; unmade?: Unmade; whose?: Whose | Promise<Whose> }
/** Whose a page is, or why that did not read. */
export type Whose = { librarian: boolean } | { why: string };
type StoredRead = ShownPage;
/** How long a page waits to be drawn for whose it is: then it is drawn with room for the line that says so. */
const OWNER_MS = 300;
/** Asked with each page shown, since an import can change its sidecar. */
export const whoseIs = (neo: Pick<NeoApiV7, 'invoke'>, id: string): Promise<Whose> => neo.invoke('review.owners', { pages: [id] })
  .then((answer) => ({ librarian: (answer as { librarian: string[] }).librarian.includes(id) }))
  // an answer that cannot be read as well: it never keeps the page from being shown
  .catch((err: unknown) => ({ why: why(err) }));
/** An item another part of hoard adds to the page's menu; `from` is the button that opened it. */
export interface PageAction { label: string; value: string; run(id: string, from: HTMLElement): void }

/** A paragraph's only break is NEO's empty line, which is not drawn. */
const isEmptyLine = (from: Element) => from.tagName === 'BR' && from.parentElement?.tagName === 'P' && from.parentElement.childNodes.length === 1;

/** Where a paragraph's markup is in the file, or null where that cannot be told: its tags are then drawn as NEO's own, and its breaks not at all. */
type Sources = Map<Node, Source> | null;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};

const button = (className: string, text: string) => {
  const b = el('button', className, text);
  b.type = 'button';
  return b;
};

// The toolbar's icons, drawn in currentColor; their buttons carry the names
const ICON = {
  back: '<path d="M10 3 5 8l5 5"/>',
  forward: '<path d="m6 3 5 5-5 5"/>',
  more: '<circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
  side: '<path d="M2.5 3h11v10h-11zM9.5 3v10"/>',
};
export const iconButton = (className: string, icon: keyof typeof ICON, name: string) => {
  const b = button(`hoard-col-button ${className}`, '');
  b.setAttribute('aria-label', name);
  b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true" class="hoard-icon-${icon}">${ICON[icon]}</svg>`;
  return b;
};

// What the column keeps of a page's HTML: the paragraphs with their wiki classes and
// data, and NEO's own inline formatting. Anything else is left out for its text, so a
// page read from disk can never put a script, a style or a live link in the window.
export const BLOCK_CLASS = /^(?:wiki-[a-z0-9-]+|scene-break)$/;
export const BLOCK_DATA = ['depth', 'n', 'task', 'callout', 'lang', 'head', 'block', 'alias'];
export const INLINE = new Set(['B', 'I', 'U', 'S', 'EM', 'STRONG', 'CODE']);
// A real link or image, shown as one locked piece of the text: its HTML as the page holds
// it rides on the chip and is written back as it was. Nothing in it loads or is followed.
export const CHIP = 'hoard-wiki-chip';
export const CHIP_SOURCE = 'data-hoard-source';
// the CSS highlight on words a search found on the page shown
const FOUND = 'hoard-wiki-found';
// letters of HTML past which a note takes a second or more to draw
const LONG = 200_000;

/** The paragraphs of one of NEO's own pages, one for each the main side counts (html.ts), and the bytes each one's markup is in. An ordinary HTML note is its editor's to show (note-edit.ts). */
function pageBlocks(page: string): { paragraph: HTMLElement; sources: Sources }[] {
  if (isHtmlNote(page)) return [];
  // read inertly: nothing in it runs or loads
  const inert = document.createElement('template');
  inert.innerHTML = page;
  const paragraphs = [...inert.content.querySelectorAll('p')];
  const inner = paragraphHtml(page);
  const alike = inner.length === paragraphs.length;
  return paragraphs.map((paragraph, i) => ({ paragraph, sources: alike ? sourcesIn(paragraph, inner[i]!) : null }));
}

export function startWikiPane(neo: NeoApiV7, o: { changed: () => void; vault?: string }) {
  const column = neo.column();
  const pagesTab = neo.addPane({ id: 'pages', title: t('Pages'), nav: true });
  const notes = neo.notes();
  const beside = besideBook(column, pagesTab);
  const onNotes = onNotesScreen(notes);
  // where the page and its tree stand now
  let at = beside;
  // on its way there, until the page left has gone
  let leavingPlace = false;
  // the page drawn, if any
  let stored: StoredRead | null = null;
  let asked = 0;
  // pages the writer has gone to (opened, Back, Forward, a link followed): a link waits on
  // nothing once the writer goes on from it
  let moves = 0;
  // where to take the reader on the next page drawn: words a search found
  let showAt: Spot | null = null;
  // an ordinary HTML note, as its editor shows it
  let noteView: NoteView | null = null;
  // a note begun and not drawn yet, which has no file to read
  let starting: ShownPage | null = null;
  // the move that the list was last read for
  let listedFor = -1;
  const shownListeners: ((page: ShownPage | null) => void)[] = [];
  const leaving: (() => Promise<void>)[] = [];
  const beforeLeaving = async () => { for (const fn of leaving) await fn(); };
  const renamedListeners: ((from: string, to: string) => void)[] = [];
  const filedListeners: ((id: string) => void)[] = [];
  const actions: ((page: ShownPage) => PageAction | null)[] = [];
  // while the tree renames or moves a page, saves wait (held), so none goes to an id that
  // is gone; released once everything that knows the page by id has its new one
  let held: Promise<void> = Promise.resolve();
  let release: (() => void) | null = null;

  // the column below the window's drag strip: a toolbar that stays put, then the page and
  // its comments (marks/pane-marks.ts appends them to root) in one measure that scrolls
  const frame = el('div', 'hoard-page-column');
  const scroller = el('div', 'hoard-col-scroll');
  const root = el('div', 'hoard-col-inner');
  const bar = el('div', 'hoard-col-bar');
  const backButton = iconButton('hoard-wiki-back', 'back', t('Back'));
  const forwardButton = iconButton('hoard-wiki-forward', 'forward', t('Forward'));
  const crumbs = el('nav', 'hoard-crumbs');
  crumbs.setAttribute('aria-label', t('Where this page is'));
  const crumbList = el('ol');
  crumbs.append(crumbList);
  const actionsButton = iconButton('hoard-col-actions', 'more', t('Page actions'));
  actionsButton.setAttribute('aria-haspopup', 'menu');
  actionsButton.title = at.words.actions;
  const closeButton = iconButton('hoard-col-close', 'close', t('Close page column'));
  closeButton.title = t('Close page column (Ctrl+\\)');
  bar.append(backButton, forwardButton, crumbs, el('span', 'hoard-col-gap'), actionsButton, closeButton);
  const title = el('h2', 'hoard-wiki-title');
  title.tabIndex = -1;
  const status = el('p', 'hoard-status hoard-wiki-status');
  status.setAttribute('role', 'status');
  // beside the status line when it says that a page did not open
  const againButton = button('hoard-again', t('Try again'));
  againButton.hidden = true;
  const body = el('div', 'hoard-wiki-page');
  // counts the writer's changes to the lines shown
  let typed = 0;
  body.addEventListener('input', () => { typed++; });
  const empty = el('div', 'hoard-wiki-empty');
  const showPagesButton = button('hoard-col-quiet', t('Show Pages'));
  const emptyWords = el('p', '', at.words.empty);
  empty.append(emptyWords, showPagesButton);
  // the notes with words and no file, each to be opened
  const offers = el('div');
  offers.setAttribute('role', 'status');
  // with them, whatever else is not saved
  const over = el('div', 'hoard-unmade');
  over.append(offers);
  root.append(bar, over, title, status, againButton, body, empty);
  scroller.append(root);
  frame.append(scroller);
  const unwritten = startNotWritten(neo, {
    title,
    page: () => at.page,
    scroller,
    open: () => open(NOT_WRITTEN),
    start: (ask) => start(ask),
    blocked: () => (neo.book() || notes.isOpen() ? null : t('Open a book or your notes first.')),
  });
  body.after(unwritten.element);
  window.NeoPalette?.add(unwritten.commands);
  column.element.append(frame);

  // before the tree's own, which reads the list for the tab it then stands on
  neo.on('book-open', () => { letGo(); stand(beside); });

  const tree = startPagesTree(neo, {
    open: (id) => open(id),
    hold: async () => {
      await beforeLeaving();
      held = new Promise<void>((resolve) => { release = () => { release = null; resolve(); }; });
      return () => release?.();
    },
    renamed: async (from, to) => {
      named(from, to);
      release?.();
      // the page shown may be the one renamed, or hold a link to it
      if (at.trail.current) await showCurrent();
    },
    moves: () => moves,
    changed: () => { o.changed(); front.read(); },
    get paneRoot() { return at.list; },
    show: () => { at.openList(); },
    start: () => start(),
    tops: () => [front.row, unwritten.row],
    elsewhere: (id) => front.holds(id),
    unread: (reason) => at.words.unread(reason),
    none: () => at.words.none,
    unwritten: unwritten.row,
    listed: () => {
      unwritten.read();
      noteView?.listed();
    },
  });
  pagesTab.element.classList.add('hoard-pages-tab');
  pagesTab.element.append(tree.element);
  const front = startFront(neo, { after: empty, tree, unwritten: unwritten.row, open: (id) => { openFromFront(id).catch(warn('a note changed lately did not open')); }, show: () => { goFront(); } });

  /** A page has a new id, and so a new title: whatever knows it by either follows. */
  const named = (from: string, to: string) => {
    for (const place of [beside, onNotes]) place.trail.rename(from, to);
    if (stored?.id === from) {
      stored = { ...stored, id: to, title: titleOf(to) };
      title.textContent = stored.title;
    }
    for (const fn of renamedListeners) fn(from, to);
  };

  /** The page shown, if it has a file, which is what the list and the page's menu are about. */
  const currentPage = () => (stored && !stored.unmade ? stored.id : null);

  /** What a stop in the trail is called. */
  const stopName = (id: string) => {
    if (id === FRONT) return t('Recently changed');
    return id === NOT_WRITTEN ? t('Not written yet') : titleOf(id);
  };

  const refreshNav = () => {
    const { trail } = at;
    backButton.disabled = !trail.canBack;
    forwardButton.disabled = !trail.canForward;
    backButton.setAttribute('aria-label', trail.previous ? t('Back to {title}', { title: stopName(trail.previous) }) : t('Back'));
    forwardButton.setAttribute('aria-label', trail.next ? t('Forward to {title}', { title: stopName(trail.next) }) : t('Forward'));
    backButton.title = `${backButton.getAttribute('aria-label')} (Alt+Left)`;
    forwardButton.title = `${forwardButton.getAttribute('aria-label')} (Alt+Right)`;
    actionsButton.disabled = !currentPage();
    empty.hidden = !!trail.current;
  };

  /** The front page or another, whichever is drawn now. The toolbar is not there with nowhere to go. */
  const drawFront = (id: string) => {
    front.show(id === FRONT ? null : id);
    title.hidden = front.up();
    bar.hidden = front.up() && !at.trail.canBack && !at.trail.canForward;
  };

  /** Follows a link the writer chose; `missing` says that it leads nowhere. */
  const go = async (target: string, missing: () => void): Promise<void> => {
    try {
      if (await follow(target) === 'missing') missing();
      // a link clicked with the pointer left the keyboard on the column (app/startup.js): the
      // new page's title takes it, as from the keyboard
      else if (document.activeElement === at.page) title.focus();
    } catch (err) {
      status.textContent = `The link could not be followed: ${err instanceof Error ? err.message : String(err)}. Try again.`;
    }
  };

  // Words that lead to a page: a button, or marked missing when no page is called that.
  const linkNode = (target: string, words: string, pages: Resolver): HTMLElement => {
    if (!pages.get(target)) {
      const gone = el('span', 'hoard-wiki-missing', words);
      gone.contentEditable = 'false';
      gone.title = `No page is called “${target}”.`;
      return gone;
    }
    const link = button('hoard-wiki-link', words);
    // one piece while the page is edited: the link's words are typed around
    link.contentEditable = 'false';
    link.addEventListener('click', () => {
      go(target, () => { status.textContent = `No page is called “${target}” now. It may have been renamed or removed outside NEO.`; });
    });
    return link;
  };

  // The folders of the page shown, each a button that shows its folder in Pages.
  const drawCrumbs = (id: string | null) => {
    const parts = id ? id.split('/').slice(0, -1) : [];
    crumbList.replaceChildren(...parts.map((_, i) => {
      const key = parts.slice(0, i + 1).join('/');
      const name = rowName({ parent: i ? '' : null, tree: parts[0], name: parts[i] } as Row);
      const crumb = button('hoard-crumb', name);
      crumb.title = at.words.showInList(name);
      crumb.addEventListener('click', () => { tree.reveal(key); });
      const li = el('li');
      li.append(crumb);
      return li;
    }));
  };

  // Text with its [[links]] as buttons to their pages, or marked missing.
  const linked = (text: string, pages: Resolver): Node[] => {
    const out: Node[] = [];
    let at = 0;
    for (const link of linksIn([text])) {
      out.push(document.createTextNode(text.slice(at, link.off)));
      out.push(linkNode(link.target, text.slice(link.off, link.off + link.len), pages));
      at = link.off + link.len;
    }
    out.push(document.createTextNode(text.slice(at)));
    return out;
  };

  // A chip for a link is a link to the keyboard too.
  const openable = (chip: HTMLElement, href: string) => {
    const go = () => { openOutside(neo, href, (text) => { status.textContent = text; }); };
    chip.setAttribute('role', 'link');
    chip.tabIndex = 0;
    chip.addEventListener('click', go);
    chip.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      go();
    });
  };

  // A link keeps its words, so the page's text reads as its file's does; an image has none,
  // and says what it is through its label and the stylesheet.
  const chipOf = (source: Element): HTMLElement => {
    const chip = el('span', CHIP);
    if (source.tagName === 'A') {
      chip.classList.add('hoard-wiki-chip-link');
      chip.textContent = source.textContent;
      const href = source.getAttribute('href');
      chip.title = `Link to ${href ?? 'nowhere'}, kept as written`;
      if (href !== null) openable(chip, href);
    } else {
      const alt = source.getAttribute('alt') ?? '';
      chip.classList.add('hoard-wiki-chip-image');
      chip.setAttribute('role', 'img');
      chip.setAttribute('aria-label', alt ? `Image: ${alt}` : 'Image');
      chip.dataset.alt = alt;
      chip.title = 'Image, kept as written';
    }
    return chip;
  };

  // Drawn for a piece of the page that is typed around but not in: a save writes its bytes.
  // One with nothing to show, a break among them, is not locked, for the caret stops at a
  // locked piece and would not pass through it.
  const piece = (node: HTMLElement, bytes: string | undefined) => {
    if (node.textContent || node.className) node.contentEditable = 'false';
    if (bytes !== undefined) node.setAttribute(CHIP_SOURCE, bytes);
    return node;
  };

  // NEO's formatting as its own element, any other tag the file holds as a plain span, each
  // with that tag where its own would not say it, and none of the page's attributes. Null for
  // a tag drawn as its words alone.
  const standIn = (from: Element, source: Source | undefined): HTMLElement | null => {
    if (!source && !INLINE.has(from.tagName)) return null;
    const kept = document.createElement(INLINE.has(from.tagName) ? from.localName : 'span');
    if (source && source.open !== `<${kept.localName}>`) kept.setAttribute(TAG_SOURCE, source.open);
    if (kept.tagName === 'SPAN' && !from.childElementCount) kept.setAttribute(TAG_WORDS, from.textContent ?? '');
    return kept;
  };

  // A link, an image, a break or an element with no words to type in, or null for one with words.
  const pieceOf = (from: Element, source: Source | undefined, pages: Resolver): HTMLElement | null => {
    const note = from.tagName === 'A' ? noteHref(from.getAttribute('href') ?? '') : null;
    if (note) return piece(linkNode(pathFrom(pages.from, note.file), from.textContent ?? '', pages), source?.whole);
    if (from.tagName === 'A' || from.tagName === 'IMG') return piece(chipOf(from), source?.whole ?? from.outerHTML);
    if (!source || !heldWhole(from)) return null;
    return piece(from.tagName === 'BR' ? el('br') : el('span', '', from.textContent ?? ''), source.whole);
  };

  const copyElement = (from: Element, to: Node, pages: Resolver, sources: Sources, inCode: boolean) => {
    const source = sources?.get(from);
    if (isEmptyLine(from)) return;
    const whole = pieceOf(from, source, pages);
    const kept = whole ?? standIn(from, source);
    if (!whole) copyInline(from, kept ?? to, pages, sources, inCode || from.tagName === 'CODE');
    if (kept) to.appendChild(kept);
  };

  const copyInline = (from: Node, to: Node, pages: Resolver, sources: Sources, inCode: boolean) => {
    for (const child of from.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = child.textContent ?? '';
        if (inCode) to.appendChild(document.createTextNode(text));
        else for (const node of linked(text, pages)) to.appendChild(node);
      } else if (child instanceof Element) copyElement(child, to, pages, sources, inCode);
      else if (sources?.has(child)) to.appendChild(piece(el('span'), sources.get(child)!.whole));
    }
  };

  // The words at a place on the page drawn, marked. Gives the line they are in.
  const markAt = (at: Spot) => {
    const line = body.children[at.pIdx];
    if (!line) return undefined;
    const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let seen = 0;
    let started = false;
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const n = node.textContent?.length ?? 0;
      if (!started && at.off <= seen + n) {
        range.setStart(node, at.off - seen);
        started = true;
      }
      if (started && at.off + at.len <= seen + n) {
        range.setEnd(node, at.off + at.len - seen);
        if (typeof Highlight === 'function') CSS.highlights.set(FOUND, new Highlight(range));
        break;
      }
      seen += n;
    }
    return line;
  };

  // the list last read
  let library: readonly Listed[] = [];
  const readList = async () => (await neo.invoke('pages.list')) as Listed[];
  // a name may be a blank's, but an address that no page has is not the blank of its name
  const listedAt = (target: string) => resolverOf(target.endsWith('.html') ? rivalsOf(library, target) : library).get(target);
  // A link found when it is followed, against the list read again, so a page made, moved or
  // removed outside the tree since the page was drawn is reached or said gone. Dropped if
  // the writer has gone to another page meanwhile.
  const follow = async (target: string): Promise<'opened' | 'missing' | 'dropped'> => {
    // a page gone to since (Back, another link) stands over this one
    const mine = goOn();
    try {
      library = await readList();
    } catch (err) {
      // a note can be started with no answer, from the list last read
      if (mine === moves && (!library.length || listedAt(target))) throw err;
      console.warn('hoard: page column: the list for a link did not read', err);
    }
    if (mine !== moves) return 'dropped';
    listedFor = mine;
    const id = listedAt(target);
    if (!id) return 'missing';
    await open(id);
    return 'opened';
  };

  let resolver: Resolver | null = null;
  const render = (page: { title: string; html: string }, pages: Resolver) => {
    resolver = pages;
    title.textContent = page.title;
    CSS.highlights?.delete(FOUND);
    const lines = pageBlocks(page.html).map(({ paragraph: source, sources }) => {
      const line = el('p', 'hoard-wiki-line');
      for (const name of source.classList) if (BLOCK_CLASS.test(name)) line.classList.add(name);
      for (const key of BLOCK_DATA) {
        const value = source.getAttribute(`data-${key}`);
        if (value !== null) line.setAttribute(`data-${key}`, value);
      }
      copyInline(source, line, pages, sources, line.classList.contains('wiki-code'));
      return line;
    });
    body.replaceChildren(...lines);
  };

  // A long note's editor holds the window for a second or more as it starts, so that is on the
  // screen before it does. A window out of sight draws nothing to wait for.
  const sayLong = async (id: string, page: StoredRead | null) => {
    if (!page || page.html.length < LONG || stored?.id === id || !isHtmlNote(page.html)) return;
    status.textContent = t('“{title}” is long, so it takes a moment to open.', { title: titleOf(id) });
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 100);
      requestAnimationFrame(() => { setTimeout(resolve); });
    });
  };

  interface Read { page: StoredRead | null; library: readonly Listed[] }
  // One with no file is shown as the writer has it, with an answer or without.
  const readBoth = async (id: string): Promise<Read> => {
    if (starting?.id === id) return { page: starting, library };
    try {
      // read for each page drawn, so its links reach the library as it is now; this showing's
      // own list, so one read earlier and answered later never decides them
      const listed = await readList();
      // whose it is comes with it where it can, as a line above the text says so; an answer that never comes holds no page back
      const asking = whoseIs(neo, id);
      const [page, known] = await Promise.all([neo.invoke('pages.read', { id }) as Promise<StoredRead | null>, doneInTime(asking, OWNER_MS)]);
      return { page: page ? { ...page, whose: known ? await asking : asking } : noteView?.unmade(id, true) ?? null, library: listed };
    } catch (err) {
      const page = noteView?.unmade(id, false);
      if (!page) throw err;
      console.warn('hoard: page column: whether a note not made yet has a file did not read', err);
      return { page, library };
    }
  };

  // The page to show and the list its links are read against, or null when another page has
  // been asked for or it did not read. What the writer types while they are read is not in
  // them, so it is saved and they are read again, before anything is drawn over it.
  const readAgain = async (id: string, wanted: () => boolean): Promise<Read | null> => {
    for (;;) {
      const before = typed;
      await beforeLeaving();
      if (!wanted()) return null;
      try {
        const read = await readBoth(id);
        await sayLong(id, read.page);
        if (!wanted()) return null;
        if (typed === before) return read;
      } catch (err) {
        if (wanted()) stuck(t('“{title}” could not be read: {why}.', { title: titleOf(id), why: why(err) }));
        return null;
      }
    }
  };

  // A page that did not open, or is slow to: said, with the way to ask for it again
  const stuck = (words: string) => {
    status.textContent = words;
    againButton.hidden = false;
  };
  // readAgain, saying so once it has taken a while
  const readSaying: typeof readAgain = (id, wanted) => {
    againButton.hidden = true;
    return sayingWhenSlow(readAgain(id, wanted), () => { if (wanted()) stuck(t('“{title}” is taking a while to open.', { title: titleOf(id) })); });
  };

  // The focus to the title of the page just drawn, when what had it went with the page before.
  // A page opened from the tree leaves the focus on its row, a writer gone back to the book
  // while the page was read stays there, one typing in a note's editor or a comment's box, which
  // the page shown again leaves open, stays there, and Back or Forward keeps it. A link drawn
  // over falls to the body, and so does the button a page's own state disables.
  const lostFocus = () => {
    const here = document.activeElement as HTMLElement | null;
    return !here || here === document.body || (root.contains(here) && ((here as HTMLButtonElement).disabled === true || !here.checkVisibility()));
  };
  /** Each page that is no note has its own place for the keyboard. */
  const focusShown = () => {
    if (at.trail.current === FRONT) front.heading.focus();
    else if (unwritten.shown()) unwritten.focus();
    else title.focus();
  };
  const focusTitle = () => { if (lostFocus()) focusShown(); };

  // A note gone from with nothing typed in it and no file is nowhere to come back to.
  const forgetLeft = (left: StoredRead | null) => {
    if (!left?.unmade || left.id === stored?.id || noteView?.unmade(left.id, true)) return;
    for (const { trail } of [beside, onNotes]) trail.forget(left.id);
  };

  // Whether what is asked for now is still wanted later: a later request wins, and so does a writer who
  // has gone elsewhere.
  const asking = (wanted = () => true) => {
    const mine = ++asked;
    return () => mine === asked && wanted();
  };

  // No note shown, once what was typed in the page that was is saved; `next` is the page that comes in its place.
  const showNothing = async (next: string = FRONT, wanted = asking()) => {
    let before: number;
    do {
      before = typed;
      await beforeLeaving();
    } while (typed !== before);
    if (!wanted()) return;
    const left = stored;
    stored = null;
    unwritten.hide();
    title.textContent = '';
    status.textContent = '';
    againButton.hidden = true;
    body.replaceChildren();
    drawCrumbs(null);
    for (const fn of shownListeners) fn(null);
    forgetLeft(left);
    drawFront(next);
    tree.markShown(null);
    refreshNav();
  };

  // The page and its tree moved to the other place: the page left there is shown again, where the
  // writer was on it, or nothing where none was. Out of sight until then, as it is the other
  // place's page that is drawn.
  const stand = async (place: Place) => {
    if (place === at) return;
    at.scroll = scroller.scrollTop;
    at = place;
    leavingPlace = true;
    frame.classList.add('hoard-moving');
    status.textContent = '';
    againButton.hidden = true;
    place.page.append(frame);
    place.list.append(tree.element);
    front.stand(place === onNotes);
    // on the Notes screen they stand over the list or the section shown in its place (notes-sections.ts), and on a phone that side comes first
    if (place === onNotes) onNotes.list.before(over);
    else bar.after(over);
    closeButton.hidden = showPagesButton.hidden = !place.closePage;
    emptyWords.textContent = place.words.empty;
    actionsButton.title = place.words.actions;
    try {
      const { current } = place.trail;
      await showNothing();
      if (at === place) leavingPlace = false;
      if (at !== place || place.trail.current !== current) return;
      await showCurrent();
      if (at === place && (stored?.id ?? NOT_WRITTEN) === current) scroller.scrollTop = place.scroll;
    } finally {
      if (at === place) {
        leavingPlace = false;
        frame.classList.remove('hoard-moving');
        front.read(); // in sight from now on
      }
    }
  };

  // What stays of the page on the lines as this one is drawn over it. The page the writer is typing
  // in, drawn again, gets its caret back where it was; another page's changes leave the engine's
  // history, for an undo or a redo would put their words in this one.
  const drawingOver = (id: string) => {
    if (stored?.id === id) return selectionIn(body);
    lift(body);
    return null;
  };

  /** The words a search found brought into view: those marked on a line, or an ordinary HTML note's, by its editor. */
  const goToWords = (words: Spot | null, found: Element | undefined) => {
    if (found) found.scrollIntoView({ block: 'center' });
    else if (words && noteView && noteView.raw() !== null && !noteView.find(words)) scroller.scrollTop = 0;
  };

  // The front page, or the list of names with no note, once what was typed in the page that was is saved.
  const showOwn = async (id: string, hadFocus: boolean, wanted: () => boolean) => {
    if (id === NOT_WRITTEN && unwritten.shown()) status.textContent = '';
    else await sayingWhenSlow(showNothing(id, wanted), () => { if (wanted()) stuck(t('“{title}” is taking a while to open.', { title: stopName(id) })); });
    if (!wanted()) return;
    againButton.hidden = true;
    if (id === NOT_WRITTEN) unwritten.show();
    // the title goes with its note, and the page's side took the keyboard from it (takeKeys)
    if (hadFocus && (lostFocus() || document.activeElement === at.page)) focusShown();
  };

  const showNote = async (id: string, words: Spot | null, hadFocus: boolean, wanted: () => boolean) => {
    const got = await readSaying(id, wanted);
    if (!got) return;
    const { page } = got;
    const was = drawingOver(id);
    const caret = words ? null : was;
    const left = stored;
    starting = null;
    unwritten.hide();
    stored = page ? { id, title: page.title, html: page.html, unmade: page.unmade, whose: page.whose } : null;
    drawCrumbs(stored ? id : null);
    let found: Element | undefined;
    if (!page) {
      title.textContent = '';
      body.replaceChildren();
      status.textContent = 'That page is no longer there. It may have been moved or removed outside NEO.';
    } else {
      status.textContent = '';
      library = got.library;
      render(page, resolverOf(library, id));
      if (words) found = markAt(words);
    }
    for (const fn of shownListeners) fn(stored ? { ...stored } : null);
    forgetLeft(left);
    drawFront(id);
    // last, as what is shown with a page may scroll to itself
    goToWords(words, found);
    tree.markShown(currentPage());
    refreshNav();
    if (caret) selectAgain(body, caret);
    else if (hadFocus) focusTitle();
  };

  // Shows the trail's current page, once it has read and while it is wanted.
  const showCurrent = async (wanted?: () => boolean) => {
    const id = at.trail.current;
    const words = showAt;
    showAt = null;
    // a button the writer pressed that is now disabled, Back at the start say, hands the
    // focus to the title rather than drop it
    const hadFocus = root.contains(document.activeElement);
    const dropped = () => !root.contains(document.activeElement) || (document.activeElement as HTMLButtonElement).disabled === true;
    refreshNav();
    if (hadFocus && dropped()) focusTitle();
    if (!id) return;
    const still = asking(wanted);
    await (id === FRONT || id === NOT_WRITTEN ? showOwn(id, hadFocus, still) : showNote(id, words, hadFocus, still));
  };

  /** The writer goes to another page, by any way there is: a note still awaited has no more of what they type. */
  const goOn = () => {
    letGo();
    return ++moves;
  };
  const visit = (id: string, words: Spot | null = null) => {
    showAt = words;
    at.trail.visit(id);
    at.openPage();
  };
  /** A stored page shown, and with at the words there marked and scrolled to. One no longer `wanted` as it is read is not. */
  const open = async (id: string, words?: Spot, wanted?: () => boolean) => {
    visit(id, words);
    goOn(); // once the page is in view, to take the keyboard
    await showCurrent(wanted);
    if (wanted && !wanted() && stored?.id !== id) letGoOf(id);
  };
  /** Whether a note there is, or one begun, goes by this name, for one that goes to `to`. */
  const isTaken = (title: string, to: string) => resolverOf(rivalsOf(library, to)).get(title) !== undefined || noteView!.isOtherName(title)
    || rivalsOf(noteView!.starts(), to).some((s) => key(titleOf(s.id)) === key(title));
  /** The list read for a new note, and the note shown saved, for until then the writer may go back to it; false when they have. */
  const readyToStart = async (waiting: () => boolean): Promise<boolean> => {
    if (listedFor !== moves) {
      const mine = ++moves;
      library = await readList().catch((err: unknown) => { warn('the list for a new note did not read')(err); return library; });
      if (mine !== moves) return false;
    }
    const before = moves;
    await beforeLeaving();
    return before === moves && waiting();
  };
  /** The note that goes by the name asked for, or one begun now. */
  const noteFor = (ask: StartAsk): string => {
    // by other names too: words kept for a note whose file has gone are that note's, and are shown as such
    const to = `${ask.folder ?? ''}/`;
    const starts = rivalsOf(noteView?.starts() ?? [], to);
    const name = ask.title?.trim() ?? '';
    const same = starts.find((s) => (name ? key(s.name || titleOf(s.id)) === key(name) : !s.name && !s.typed));
    const there = (name && resolverOf(rivalsOf(library, to)).get(name)) || same?.id;
    if (there) return there;
    starting = startOf(ask, (title) => isTaken(title, to));
    return starting.id;
  };
  /** A page asked for that the writer went from before it showed: it is no stop, and nothing is said of it. */
  const letGoOf = (id: string) => {
    if (at.trail.current !== id) return;
    at.trail.forget(id);
    status.textContent = '';
    againButton.hidden = true;
    refreshNav();
  };
  /**
   * A note that has no file, shown with the caret in it. Its file is made once something is typed in
   * it (note-edit.ts), and one gone from untouched leaves nothing. `title` is its name as it was asked
   * for, letter for letter; with none the caret is in its heading, and that names it. `folder` is where
   * its file goes, from the library's top (lore, or lore/Harbours): a link's address names a folder as
   * well as a tree. `type` is the kind of note it is from the first. A name that a note has already, or one
   * being started, opens that one. What is typed from now on is for the note, and a writer who goes
   * elsewhere meanwhile is left there (new-note.ts).
   */
  const { start: begin, letGo } = newNotes(neo, {
    root, taken: isTaken,
    keep: (id, draft) => noteView!.keep(id, draft),
    focus: () => { noteView?.focus(); },
    rest() {
      const heading = front.up() ? front.heading : title;
      heading.focus({ preventScroll: true });
      if (document.activeElement !== heading) at.page.focus({ preventScroll: true });
    },
    walk,
    made(id) {
      for (const fn of filedListeners) fn(id);
      tree.refresh(true).catch(warn('the list did not take in a note just made'));
      front.read();
      o.changed();
    },
    async show(ask, ahead) {
      if (!await readyToStart(ahead.waiting)) return null;
      const id = noteFor(ask);
      visit(id);
      moves++;
      await showCurrent(ahead.waiting);
      if (stored?.id === id) await ahead.settled();
      if (stored?.id === id) return id;
      if (at.trail.current === id && ahead.waiting()) throw new Error(status.textContent || t('the note did not show'));
      letGoOf(id);
      return null;
    },
  });
  const start = async (...ask: Parameters<typeof begin>): Promise<void> => { await begin(...ask); };
  const went = (to: string | null) => {
    if (!to) return Promise.resolve();
    // where one side shows at a time, that is the list's
    if (to === FRONT) at.openList();
    goOn();
    return showCurrent();
  };
  const openFromFront = async (id: string) => {
    await open(id);
    // one pressed with the pointer left the keyboard on the page's side (app/startup.js)
    if (document.activeElement === at.page && stored?.id === id) title.focus();
  };
  const goFront = () => {
    at.trail.visit(FRONT);
    went(FRONT).catch(warn('the front page did not show'));
  };
  const back = () => went(at.trail.back());
  const forward = () => went(at.trail.forward());

  const warn = (what: string) => (err: unknown) => console.warn(`hoard: page column: ${what}`, err);
  backButton.addEventListener('click', () => { back(); });
  forwardButton.addEventListener('click', () => { forward(); });
  closeButton.addEventListener('click', () => { at.closePage?.(); });
  againButton.addEventListener('click', () => {
    title.focus();
    showCurrent();
  });
  showPagesButton.addEventListener('click', () => { tree.reveal(null).catch(warn('Pages did not show')); });
  actionsButton.addEventListener('click', async () => {
    const id = stored?.id;
    if (!id) return;
    const box = actionsButton.getBoundingClientRect();
    const raw = noteView?.raw() ?? null;
    const more = actions.flatMap((fn) => fn({ ...stored! }) ?? []);
    const choice = await notesMenu(box.left, box.bottom, [
      ...(raw !== null ? [{ label: raw ? t('Show live preview (Ctrl+Shift+H)') : t('Show raw HTML (Ctrl+Shift+H)'), value: 'raw' }, '-' as const] : []),
      { label: t('Rename page…'), value: 'rename' },
      { label: t('Move page…'), value: 'move' },
      ...more,
      '-',
      { label: at.words.inList, value: 'show' },
    ], { from: actionsButton });
    if (choice === 'rename' || choice === 'move') tree.edit(choice, id).catch(warn(`${choice} did not start`));
    else if (choice === 'raw') noteView?.setRaw(!raw);
    else if (choice === 'show') tree.reveal(id).catch(warn('Pages did not show'));
    else more.find((action) => action.value === choice)?.run(id, actionsButton);
  });
  // on the place itself, which holds the keyboard after a click on one of its buttons (app/startup.js)
  const rawKey = (e: KeyboardEvent) => {
    const raw = noteView?.raw() ?? null;
    if (raw === null || e.isComposing || e.altKey || !e.shiftKey || !(e.ctrlKey || e.metaKey) || e.code !== 'KeyH') return;
    e.preventDefault();
    noteView!.setRaw(!raw);
  };
  const pageKeys = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.isComposing) return;
    if (e.key === 'F2' && !e.altKey && !e.shiftKey && currentPage()) {
      e.preventDefault();
      tree.edit('rename', currentPage()!).catch(warn('rename did not start'));
      return;
    }
    walk(e);
  };
  /** Back and Forward, by key. */
  function walk(e: KeyboardEvent) {
    if (e.ctrlKey || e.metaKey || e.isComposing) return;
    if (!e.altKey || e.shiftKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    if (e.key === 'ArrowLeft') back();
    else forward();
  }
  // What had the keyboard was drawn over, hidden or disabled, and nothing else took it: the page's
  // side takes it, so that its keys and Esc still answer there. A blur asked for stands.
  const takeKeys = (place: Place, had: HTMLElement) => {
    if (place !== at || !place.shows() || document.activeElement !== document.body) return;
    if (!had.isConnected || (had as HTMLButtonElement).disabled || !had.checkVisibility({ visibilityProperty: true })) place.page.focus({ preventScroll: true });
  };
  for (const place of [beside, onNotes]) {
    place.page.addEventListener('keydown', pageKeys);
    place.page.addEventListener('keydown', rawKey);
    place.page.addEventListener('focusout', (e) => { if (!e.relatedTarget) queueMicrotask(() => takeKeys(place, e.target as HTMLElement)); });
  }
  refreshNav();

  // The Notes screen has no Refresh: its list is read when it shows, when NEO's window is come back
  // to and after each change. The page is read again as well, for the writer may have been away.
  const notesShow = () => {
    if (at === onNotes) showCurrent();
    else stand(onNotes);
    tree.refresh(true);
  };
  neo.on('notes-open', notesShow);
  neo.on('notes-close', beforeLeaving);
  window.addEventListener('focus', () => {
    if (notes.isOpen()) tree.refresh(true);
    // the Pages list, once read, reads it on the Notes screen
    else if (unwritten.shown()) unwritten.read();
    // its file may have been made meanwhile, somewhere else
    if (stored?.unmade?.name) showCurrent();
  });
  shownListeners.push((page) => { if (page && unwritten.row.checkVisibility({ visibilityProperty: true })) unwritten.read(); });
  if (notes.isOpen()) notesShow();

  return {
    open,
    /** The page a [[link]] names, by title, opened here: 'missing' when no page has it. */
    follow: (target: string) => follow(target),
    go,
    /** Counts the pages the writer has gone to: what waited for an answer gives way when it has moved on. */
    moves: () => moves,
    start,
    /** The same, giving the id of the note that came of it; null where the writer went elsewhere first. */
    begin,
    /** The writer goes elsewhere: whether a note was awaited, which has no more of what they type. */
    letGo,
    /** The list read with the page shown. */
    library: () => library,
    noteView(view: NoteView) { noteView = view; },
    /** A control of the note shown, in the toolbar before the page's menu. */
    head(control: HTMLElement) { actionsButton.before(control); },
    back,
    forward,
    /** The stored page shown (wiki/... or sources/...); null while none is, or it has no file. */
    currentPage,
    /** The Pages tab of the left pane: a row over its pages (book/hub-row.ts), and for tests and the console. */
    tree: {
      refresh: (quietly?: boolean) => tree.refresh(quietly), state: () => tree.state(), show: () => tree.reveal(stored?.id ?? null),
      above: tree.above, onListed: tree.onListed,
    },
    /** The page shown again, as saved now (after an import, say). */
    reload: () => showCurrent(),
    /** Where the page stands now: read it each time, as the page moves. */
    get place() { return at; },
    /** Whether what is said on the page now is there for the writer: not while it goes to its other place, nor under another of NEO's screens. */
    seen: () => !leavingPlace && root.checkVisibility(),
    /** The rest of the notes, where they stand now: the tree of pages, what is beside the page, and their menus. */
    parts: notesParts(() => at),
    /** Where the tree says things. */
    listStatus: tree.status,
    /** What the column shows, its toolbar too, and the element holding the page's lines, one per paragraph in order. */
    root,
    body,
    /** What the page scrolls in, and its title. */
    scroller,
    title,
    /** What holds them where the page stands: a panel beside the page goes here (note-panel.ts). */
    frame,
    /** The page shown has just been saved with this HTML: its lines are drawn from it. */
    took(html: string) {
      if (!stored || !resolver) return;
      stored = { ...stored, html };
      render(stored, resolver);
    },
    named,
    /** The note shown under this id has a file now, which holds `html`; or none, while it is `unmade`. */
    filed(id: string, html: string, unmade?: Unmade) {
      if (stored?.id === id) stored = { ...stored, html, unmade };
      refreshNav();
      if (!unmade) for (const fn of filedListeners) fn(id);
      tree.refresh(true).then(() => { tree.markShown(currentPage()); }).catch(warn('the list did not take in a note just made'));
      front.read();
      o.changed();
    },
    /** The notes that have words and no file, drawn where the writer finds them from any page. */
    offer(notes: readonly { id: string; words: string; shown: boolean }[]) {
      offers.replaceChildren(...notes.map(({ id, words, shown }, n) => {
        const row = el('div', `hoard-unmade-note${shown ? ' shown' : ''}`);
        const said = el('p', '', words);
        said.id = `hoard-unmade-${n}`;
        const openIt = button('hoard-unmade-open', t('Open it'));
        openIt.setAttribute('aria-describedby', said.id);
        openIt.addEventListener('click', () => {
          const free = keysFree(root);
          open(id).then(() => { if (stored?.id === id && free()) noteView?.focus(); }).catch(warn('a note not made yet did not open'));
        });
        row.append(said, openIt);
        return row;
      }));
    },
    /** Rows of another kind that say what is not saved, put after those. */
    alsoOver(rows: HTMLElement) { over.append(rows); },
    /** The page shown, as last drawn; null while none is. */
    shown: (): ShownPage | null => (stored ? { ...stored } : null),
    /** Told after each page is drawn in the column, with null when it is gone. */
    onShown(fn: (page: ShownPage | null) => void) { shownListeners.push(fn); },
    /** Waited for before the column shows a page, this one again too. */
    beforeLeave(fn: () => Promise<void>) { leaving.push(fn); },
    /** Told when the tree renames or moves a page, before the column reads it again. */
    onRenamed(fn: (from: string, to: string) => void) { renamedListeners.push(fn); },
    /** Told when a note that was begun has its file. */
    onFiled(fn: (id: string) => void) { filedListeners.push(fn); },
    /** Whether a note begun here under this id still has no file. */
    isBegun: (id: string) => !!noteView?.unmade(id, false),
    /** Adds to the page's menu: an item for the page shown, or null for one that has none. */
    addAction(fn: (page: ShownPage) => PageAction | null) { actions.push(fn); },
    /** Resolves once no rename or move is under way; a save waits for it. */
    held: () => held,
  };
}
