// Outline and backlinks, beside the note on the page: its headings (outline.ts), and the notes
// that link to it, as the main half's index has them (pages.backlinks). It stands in the pane's
// own frame, so it goes with the page between the book and the Notes screen (places.ts). A button
// in the toolbar and a command show and hide it, and the count under the title opens it at the
// backlinks.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
// Where it stands follows from two things: whether the page's side fits the text's whole measure
// and the panel beside it, and what the writer asked for. Beside the text it is Shown or Hidden,
// which is remembered on this device for each of the page's two places. Where it does not fit it
// lies Over the page or is Put away, which is never remembered. With no note, or while the page
// goes to its other place, none of it is there (None).
//
// event                       Hidden          Shown              Put away          Over
// its button, the command     Shown (1)       Hidden             Over (2)          Put away (3)
// the count                   Shown (4)       same (4)           Over (4)          same (4)
// Close                       -               Hidden (3)         -                 Put away (3)
// Esc                         the page's      the page's         the page's        Put away (3)
// a press outside, or the     -               -                  -                 Put away, the focus
//   focus come to the page                                                           where it went
// a heading picked            -               same, gone to      -                 Put away, gone to
// a backlink picked           -               same, note opened  -                 Put away, note opened
// another note shown          same            same               same              Put away
// no note, or none in sight   None            None               None              None, Put away after
// the side widened            -               -                  Hidden or Shown   Shown
// the side narrowed           Put away        Put away (3)       -                 -
//
// A phone's Back is Close, for a panel that is Over (src/web/bridge.ts).
//
// Where the panel is as wide as a narrow phone, its two parts are Sheets, one in sight at a time;
// everywhere else both are, and which sheet it would be changes nothing.
//
// event                       Outline             Backlinks
// its button, the command     opens at Outline, whichever was last in sight
// the count                   Backlinks           same
// a sheet's name              same                the other way, each at its top
// the panel made wider        both parts in sight; the focus goes from a sheet's name to the part's
// and narrower again          the sheet that has the focus, or else the last one
//
// The palette opened over the page and closed again changes none of it, and leaves the focus in the
// panel where it was.
//
// (1) the focus stays on the button. (2) the focus goes in, to the heading being read. (3) the
// focus, if it was in the panel, goes back to what opened it, or to the button. (4) the focus goes
// to Backlinks. A second press of any of them does what the table says of the state it finds.
//
// The outline is read again a frame after each change to the note, and only while it shows; in
// the raw HTML, which is read whole for it, once typing has stopped: a newer edit alone puts that
// off. One picked before then has the outline read first, and is gone to where it stands now; where
// it has gone, the list is put right and nothing else is done. A row that is pressed keeps its
// heading until it is let go. The heading being read is the last one that has come up to the
// toolbar; one just picked is it until the page scrolls.
//
// The backlinks: Unknown -> Known by an answer; -> Slow after 3 s, -> Failed by an error, each
// said with Try again, and neither of them ever as none. As that button goes, the focus it had
// goes to the name of the list. Asked for again (a second later, as the main half looks at the
// disk only once it has answered; when the window is come back to; when the note is shown again) a
// list stays as it is until the answer differs. An answer to an earlier question is dropped.
// Unmade: a note with no file yet has none to ask for.
import { MapMode, StateEffect } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import type { HtmlEditor } from '../../note-editor/index.ts';
import { PHONE } from '../../note-editor/phone.ts';
import { button, el } from '../book/dialog.ts';
import type { Backlink } from '../names/types.ts';
import { count, t, why } from '../say.ts';
import { sayingWhenSlow } from '../slow.ts';
import { headingsIn, outlineOf, type Heading } from './outline.ts';
import { iconButton, type ShownPage } from './pane.ts';
import type { Place } from './places.ts';

/** A note that is only being started has no file, and so no links to it that can be found. */
type Page = ShownPage & { unmade?: unknown };
interface Pane {
  readonly place: Place;
  readonly frame: HTMLElement;
  readonly scroller: HTMLElement;
  readonly root: HTMLElement;
  readonly body: HTMLElement;
  readonly title: HTMLElement;
  shown(): Page | null;
  open(id: string): Promise<void>;
  head(control: HTMLElement): void;
  onShown(fn: (page: ShownPage | null) => void): void;
  onRenamed(fn: (from: string, to: string) => void): void;
}
type Editor = () => HtmlEditor | null;

/** Time for the look at the disk that asking sets off. */
const LOOK_AGAIN = 1000;
/** How long an answer may take before the writer is told that it is looked for. */
const LOOKING_AFTER = 300;
/** How long typing in the raw HTML has stopped before the whole of it is read. */
const RAW_AFTER = 300;
/** Where the panel fills the page's side and shows its parts as sheets (style.css has the same width). */
const NARROW = '(max-width: 479.98px)';
/** Where the choice is kept, for each of the page's places. */
const KEPT = { notes: 'neo.notePanel', book: 'neo.notePanelBook' } as const;

const stored = (key: string) => {
  try { return localStorage.getItem(key); } catch { return null; } // storage can be off: not remembered
};
const keep = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* as above */ }
};

const frames = () => new Promise<void>((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(() => { resolve(); }); }); });
/** Whether a caret put in the page would bring up a keyboard over it. */
const byTouch = () => PHONE || matchMedia('(pointer: coarse)').matches;

/** A part of the panel: its name, then what it lists. As a sheet it is named by `tab` instead. */
function part(name: string) {
  const element = el('section', 'hoard-panel-part');
  const heading = el('h3', 'hoard-panel-name', name);
  heading.tabIndex = -1;
  const list = el('ul');
  element.append(heading, list);
  const tab = button('hoard-panel-tab', name);
  return {
    element,
    heading,
    list,
    tab,
    /** Its name as it now stands takes the focus. */
    focus() { (heading.checkVisibility() ? heading : tab).focus({ preventScroll: true }); },
  };
}

// ---- the outline ---------------------------------------------------------------------------

/** A heading in a block that the editor draws whole, as it is drawn now; null while the block is out of sight. */
function drawnIn(view: EditorView, { at, nth }: Heading): HTMLElement | null {
  const block = [...view.contentDOM.querySelectorAll<HTMLElement>('.hne-block')].findLast((box) => view.posAtDOM(box) <= at);
  const headings = [...block?.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6') ?? []];
  return headings.filter((h) => !h.closest('td, th') && h.textContent!.trim())[nth] ?? null;
}

/** Which heading is the last to begin at or above `line`, a height in the window; -1 for none. */
function lastAbove(headings: readonly Heading[], line: number, view: EditorView | null): number {
  const isAbove = (el: HTMLElement | null | undefined) => !!el && el.getBoundingClientRect().top <= line;
  if (!view) return headings.findLastIndex((h) => isAbove(h.line));
  // what stands at that height: a line, or a widget, which is drawn for a gap between two lines too
  const { from, to, widget } = view.elementAtHeight((line - view.documentTop) / view.scaleY);
  return headings.findLastIndex((h) => h.at <= from || (h.at <= to && (!widget || isAbove(drawnIn(view, h)))));
}

/** `picked` is told of a heading picked, before it is gone to. */
function startOutline(pane: Pane, o: { editor: Editor; shows(): boolean; picked(): void }) {
  const named = part(t('Outline'));
  const { element, list } = named;
  const none = el('p', 'hoard-panel-line');
  element.append(none);
  const bar = pane.root.firstElementChild as HTMLElement;
  /** As the rows say them; the places of those of an editor go along with what is typed. */
  let headings: readonly Heading[] = [];
  const rows: HTMLButtonElement[] = [];
  let current = -1;
  /** The one gone to last, how many there were, and where the page then came to rest. */
  let gone: { to: number; of: number; top: number | null } | null = null;
  let due = 0;
  let stale = false;
  let soon: ReturnType<typeof setTimeout> | undefined;

  const read = () => {
    const editor = o.editor();
    return editor ? outlineOf(editor.view.state) : headingsIn(pane.body);
  };
  const live = () => o.editor()?.getMode() === 'live';

  function addRow(): HTMLButtonElement {
    const row = button('hoard-outline-row', '');
    const item = el('li');
    item.append(row);
    list.append(item);
    return row;
  }
  /** The key that makes a line a heading, the writer's own or NEO's. Asked for once, until one changes. */
  let headingKey: string | null | undefined;
  window.addEventListener('neo-keys', () => { headingKey = undefined; later(true); });
  /** Said of a note without any, with the key that makes one where it can be pressed. */
  function noHeadings(): string {
    if (live() && !o.editor()!.view.state.readOnly && !byTouch()) {
      if (headingKey === undefined) headingKey = window.NeoPalette?.keyOf('note/heading2') ?? null;
      if (headingKey) return t('No headings yet. Press {keys} on a line to make it one.', { keys: headingKey });
    }
    return t('No headings yet.');
  }
  /** The rows made to say what the headings do, each in place, so that the one with the focus keeps it. */
  function draw() {
    clearTimeout(soon);
    soon = undefined;
    stale = false;
    headings = read();
    const less = rows.splice(headings.length);
    if (less.some((row) => row === document.activeElement)) named.focus();
    for (const row of less) row.parentElement!.remove();
    for (const [i, { words, depth }] of headings.entries()) {
      const row = (rows[i] ??= addRow());
      if (row.textContent !== words) row.textContent = words;
      if (row.style.getPropertyValue('--depth') !== String(depth)) row.style.setProperty('--depth', String(depth));
    }
    none.textContent = headings.length ? '' : noHeadings();
  }

  function reading(): number {
    if (gone && gone.of === headings.length && (gone.top ?? pane.scroller.scrollTop) === pane.scroller.scrollTop) return gone.to;
    gone = null;
    const { top, height } = bar.getBoundingClientRect();
    // a little under where one gone to comes to stand
    const line = top + (under() + 2) * (height / bar.offsetHeight);
    return lastAbove(headings, line, o.editor()?.view ?? null);
  }
  function mark() {
    const now = headings.length ? reading() : -1;
    if (now === current && (now < 0 || rows[now]!.hasAttribute('aria-current'))) return;
    rows[current]?.removeAttribute('aria-current');
    rows[now]?.setAttribute('aria-current', 'location');
    current = now;
  }
  /** How much of the page's side lies under its toolbar, with a little room. */
  const under = () => parseFloat(getComputedStyle(pane.scroller).scrollPaddingBlockStart);

  function later(changed: boolean) {
    if (!o.shows()) return;
    stale ||= changed;
    due ||= requestAnimationFrame(() => {
      due = 0;
      if (!o.shows()) return;
      if (list.matches(':active')) { later(false); return; }
      if (stale) draw();
      mark();
    });
  }

  function hear({ docChanged, geometryChanged, transactions, changes }: ViewUpdate) {
    if (!o.shows()) return;
    // one whose words are deleted is nowhere from then on: NaN is at no place, and before and after none
    if (docChanged) headings = headings.map((h) => (Number.isNaN(h.at) ? h : { ...h, at: changes.mapPos(h.at, -1, MapMode.TrackDel) ?? NaN }));
    const turned = transactions.some((tr) => tr.reconfigured);
    if (docChanged && !turned && !live()) {
      clearTimeout(soon);
      soon = setTimeout(later, RAW_AFTER, true);
    } else if (docChanged || geometryChanged || turned) later(docChanged || turned);
  }
  /** Which heading the one of a row is now; -1 once it has gone. The outline is read again for it where that is due. */
  function asNow(row: number): number {
    const was = headings[row];
    if (!was || !(stale || soon !== undefined)) return was ? row : -1;
    draw();
    return headings.findIndex((h) => (was.line ? h.line === was.line : h.at === was.at));
  }
  const heard = new WeakSet<EditorView>();
  pane.scroller.addEventListener('scroll', () => { later(false); }, { passive: true });
  new MutationObserver(() => { later(true); }).observe(pane.body, { childList: true, subtree: true, characterData: true });

  /** The heading brought under the toolbar, with the caret at its words where one can be. */
  function land(to: Heading, editor: HtmlEditor | null) {
    const drawn = to.line ?? (editor && to.nth >= 0 ? drawnIn(editor.view, to) : null);
    drawn?.scrollIntoView({ block: 'start' });
    if (to.line || !editor) {
      if (!pane.body.isContentEditable || byTouch()) return;
      pane.body.focus({ preventScroll: true });
      getSelection()!.collapse(to.line!, 0);
      return;
    }
    const { view } = editor;
    const typed = to.nth < 0 && !view.state.readOnly && !byTouch();
    if (!drawn) view.dispatch({ ...(typed ? { selection: { anchor: to.at } } : {}), effects: EditorView.scrollIntoView(to.at, { y: 'start', yMargin: under() }) });
    if (typed) editor.focus();
  }
  async function go(row: number) {
    const i = asNow(row);
    const to = headings[i];
    if (!to) { mark(); return; }
    o.picked();
    const mine = gone = { to: i, of: headings.length, top: null as number | null };
    land(to, o.editor());
    mark();
    // what comes into sight is drawn then, and takes the room it takes
    for (let last = NaN; last !== pane.scroller.scrollTop;) {
      last = pane.scroller.scrollTop;
      await frames();
      if (gone !== mine) return;
    }
    if (to.nth >= 0) {
      const { view } = o.editor()!;
      drawnIn(view, to)?.scrollIntoView({ block: 'start' });
    }
    mine.top = pane.scroller.scrollTop;
  }
  list.addEventListener('click', (e) => {
    go(rows.indexOf((e.target as Element).closest('button')!)).catch((err: unknown) => { console.warn('hoard: note panel: a heading was not gone to', err); });
  });

  return {
    ...named,
    /** The focus goes in as the panel opens over the page: to the heading being read. */
    enter() {
      const row = rows[Math.max(current, 0)];
      if (row) row.focus({ preventScroll: true });
      else named.focus();
    },
    /** Drawn at once, as the panel shows or another note does. */
    now() {
      draw();
      mark();
    },
    /** Another note is on the page, or its editor is another. */
    shown(same: boolean) {
      if (!same) gone = null;
      const view = o.editor()?.view;
      if (!view || heard.has(view)) return;
      heard.add(view);
      view.dispatch({ effects: StateEffect.appendConfig.of(EditorView.updateListener.of(hear)) });
    },
  };
}

// ---- the backlinks -------------------------------------------------------------------------

/** A note's sentences, each once with every link in it: the index has one entry for each link. */
function sentencesOf({ sentences }: Backlink): Map<string, [number, number][]> {
  const by = new Map<string, [number, number][]>();
  for (const { text, at } of sentences) by.set(text, [...by.get(text) ?? [], at]);
  return by;
}

/** A sentence with its linked words underlined. */
function sentence(text: string, links: readonly [number, number][]): HTMLElement {
  const line = el('span', 'hoard-backlink-words');
  let at = 0;
  for (const [from, to] of links.toSorted((a, b) => a[0] - b[0])) {
    if (from < at) continue;
    line.append(text.slice(at, from), el('u', '', text.slice(from, to)));
    at = to;
  }
  line.append(text.slice(at));
  return line;
}

function backlinkRow(link: Backlink): HTMLElement {
  const row = button('hoard-backlink', '');
  row.dataset.id = link.id;
  const lines = [...sentencesOf(link)].map(([text, links]) => sentence(text, links));
  row.append(el('strong', '', link.title), ...(lines.length ? lines : [el('span', 'hoard-backlink-words', t('Lists this note as one of its topics.'))]));
  const item = el('li');
  item.append(row);
  return item;
}

/** `open` is asked for a note picked, `counted` for the panel at the backlinks. */
function startBacklinks(neo: NeoApiV7, pane: Pane, o: { open(id: string): void; counted(from: HTMLElement): void }) {
  const named = part(t('Backlinks'));
  const { heading, list } = named;
  const numbers = [el('b'), el('span')] as const;
  heading.append(' ', numbers[0]);
  named.tab.append(' ', numbers[1]);
  const said = el('p', 'hoard-panel-line');
  said.setAttribute('role', 'status');
  const trouble = el('p', 'hoard-panel-line');
  trouble.setAttribute('role', 'alert');
  const again = button('hoard-again', t('Try again'));
  heading.after(said, trouble, again);
  // the line under the title, which has its room before the count is known
  const line = el('div', 'hoard-note-meta');
  const countButton = button('hoard-note-count', '');
  line.append(countButton);
  pane.title.after(line);

  let known: { id: string; links: readonly Backlink[] } | null = null;
  let asked = 0;
  let second: ReturnType<typeof setTimeout> | undefined;

  /** What is said beside the list: words, or trouble with the way to ask again. */
  function say(words: string, how: 'words' | 'slow' | 'failed' = 'words') {
    for (const [line, text] of [[said, how === 'failed' ? '' : words], [trouble, how === 'failed' ? words : '']] as const) if (line.textContent !== text) line.textContent = text;
    if (how === 'words' && document.activeElement === again) named.focus();
    if (again.hidden !== (how === 'words')) again.hidden = !again.hidden;
  }
  function draw() {
    const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ? document.activeElement.dataset.id : undefined;
    list.replaceChildren(...(known?.links ?? []).map(backlinkRow));
    for (const number of numbers) number.textContent = known ? count(known.links.length) : '';
    countButton.textContent = known ? t('{n} backlinks', { n: known.links.length }) : '';
    countButton.hidden = !known;
    if (had === undefined) return;
    const row = [...list.querySelectorAll<HTMLElement>('button')].find(({ dataset }) => dataset.id === had);
    if (row) row.focus({ preventScroll: true });
    else named.focus();
  }
  function take(id: string, links: readonly Backlink[]) {
    if (JSON.stringify(known) !== JSON.stringify({ id, links })) {
      known = { id, links };
      draw();
    }
    say(links.length ? '' : t('No notes link here yet. Type [[{title}]] in another note to link to it.', { title: pane.shown()?.title ?? '' }));
  }

  async function ask(): Promise<void> {
    const mine = ++asked;
    clearTimeout(second);
    const page = pane.shown();
    if (!page) return;
    if (page.unmade) { say(t('This note is made once you write in it. The notes that link to it are listed then.')); return; }
    const looking = setTimeout(() => { if (mine === asked && !known && again.hidden) say(t('Looking for notes that link here…')); }, LOOKING_AFTER);
    try {
      const links = await sayingWhenSlow(neo.invoke('pages.backlinks', { id: page.id }) as Promise<Backlink[]>, () => {
        if (mine === asked) say(known ? t('This list may be out of date. Reading it again is taking a while.') : t('Finding the notes that link here is taking a while.'), 'slow');
      });
      if (mine === asked) take(page.id, links);
    } catch (err) {
      console.warn(`hoard: note panel: the notes that link to ${page.id} did not read`, err);
      if (mine === asked) say(known ? t('This list may be out of date. It could not be read again: {why}.', { why: why(err) }) : t('The notes that link here could not be read: {why}.', { why: why(err) }), 'failed');
    } finally {
      clearTimeout(looking);
    }
  }
  async function look() {
    const asking = ask();
    const mine = asked;
    await asking;
    if (mine === asked) second = setTimeout(ask, LOOK_AGAIN);
  }

  again.addEventListener('click', () => {
    named.focus();
    say(known ? t('Reading the list again…') : t('Looking for notes that link here…'));
    look();
  });
  countButton.addEventListener('click', () => { o.counted(countButton); });
  list.addEventListener('click', (e) => { o.open((e.target as Element).closest('button')!.dataset.id!); });
  window.addEventListener('focus', () => { look(); });
  pane.onRenamed((from, to) => { if (known?.id === from) known = { ...known, id: to }; });

  return {
    ...named,
    line,
    countButton,
    shown(page: ShownPage | null) {
      line.hidden = !page;
      if (known?.id !== page?.id) {
        known = null;
        draw();
        say('');
      }
      look();
    },
    /** The note shown has been saved, which gives one that had no file its first. */
    saved(id: string) { if (!known && id === pane.shown()?.id) look(); },
  };
}

// ---- the panel -----------------------------------------------------------------------------

/** `editor` is the note's own; a page of NEO's has none. */
export function startNotePanel(neo: NeoApiV7, pane: Pane, { editor }: { editor: Editor }) {
  const { frame, scroller, root } = pane;
  const panel = el('aside', 'hoard-note-panel');
  panel.id = 'hoard-note-panel';
  panel.tabIndex = -1;
  panel.hidden = true;
  panel.setAttribute('aria-label', t('Outline and backlinks'));
  const inner = el('div', 'hoard-panel-scroll');
  const closeButton = iconButton('hoard-panel-close', 'close', t('Close outline and backlinks'));
  closeButton.title = t('Close outline and backlinks');
  const toggle = iconButton('hoard-panel-toggle', 'side', '');
  toggle.setAttribute('aria-controls', panel.id);
  pane.head(toggle);

  let shownId: string | null = null;
  let fits = false;
  let over = false;
  /** What the panel over the page was opened from. */
  let opener: HTMLElement | null = null;
  const wanted = { notes: stored(KEPT.notes) !== 'hidden', book: stored(KEPT.book) === 'shown' };
  const where = () => (pane.place.closePage ? 'book' : 'notes');
  const shows = () => !panel.hidden;

  const outline = startOutline(pane, { editor, shows, picked: () => { if (over) hide(); } });
  const links = startBacklinks(neo, pane, { open: openNote, counted: (from) => { show(from); toLinks(); } });
  inner.append(outline.element, links.element);
  const tabs = el('div', 'hoard-panel-tabs');
  tabs.append(outline.tab, links.tab);
  panel.append(tabs, closeButton, inner);
  frame.append(panel);

  /** Whether the text's whole measure and the panel go side by side. All of it in the page's own pixels, which NEO's zoom scales. */
  function hasRoom(): boolean {
    const [style, side] = [getComputedStyle(scroller), getComputedStyle(frame)];
    const text = parseFloat(getComputedStyle(root).maxInlineSize) + parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd);
    return frame.clientWidth >= text + (scroller.offsetWidth - scroller.clientWidth) + parseFloat(side.getPropertyValue('--panel-side'));
  }

  /** The sheet in sight, where there is room for one alone. */
  let sheet: typeof outline | typeof links = outline;
  function turnTo(to: typeof sheet) {
    if (to !== sheet) inner.scrollTop = 0;
    sheet = to;
    for (const one of [outline, links]) {
      one.element.classList.toggle('hoard-panel-away', one !== to);
      if (one === to) one.tab.setAttribute('aria-current', 'true');
      else one.tab.removeAttribute('aria-current');
    }
  }
  turnTo(outline);
  for (const one of [outline, links]) one.tab.addEventListener('click', () => { turnTo(one); });
  /** The width has made sheets of the parts, or parts of the sheets: what had the focus is in sight, or its name has it. */
  function refit() {
    const had = document.activeElement;
    const one = [outline, links].find(({ element, tab }) => tab === had || element.contains(had));
    if (!one || !shows()) return;
    turnTo(one);
    if (!had!.checkVisibility()) one.focus();
  }
  matchMedia(NARROW).addEventListener('change', refit);

  const focusBack = () => { (opener?.isConnected && opener.checkVisibility() ? opener : toggle).focus({ preventScroll: true }); };

  /** The panel put where it is to stand now. */
  function arrange() {
    // a page column that is closed keeps its width, out of sight
    const none = shownId === null || !pane.place.shows() || !frame.clientWidth;
    fits = !none && hasRoom();
    if (none) over = false;
    else if (fits && over) {
      // still there, and beside the text now; what is remembered is what the writer chose there
      over = false;
      wanted[where()] = true;
    }
    const beside = fits && wanted[where()];
    const opens = beside || over;
    if (!opens && panel.contains(document.activeElement)) focusBack();
    const opened = opens && panel.hidden;
    panel.hidden = !opens;
    if (!over) opener = null;
    frame.classList.toggle('hoard-panel-beside', beside);
    toggle.hidden = none;
    toggle.setAttribute('aria-expanded', String(opens));
    const name = opens ? t('Hide outline and backlinks') : t('Show outline and backlinks');
    toggle.setAttribute('aria-label', name);
    toggle.title = name;
    if (opened) outline.now();
  }
  function choose(on: boolean) {
    if (fits) {
      wanted[where()] = on;
      keep(KEPT[where()], on ? 'shown' : 'hidden');
    } else over = on;
    arrange();
  }
  function show(from: HTMLElement) {
    if (shows()) return;
    if (!fits) opener = from;
    choose(true);
  }
  const hide = () => { choose(false); };
  function flip(from: HTMLElement) {
    if (shows()) { hide(); return; }
    turnTo(outline);
    show(from);
    if (over) outline.enter();
  }
  function toLinks() {
    turnTo(links);
    inner.scrollTop = links.element.offsetTop;
    links.focus();
  }

  async function openNote(id: string) {
    if (over) hide();
    await pane.open(id);
    // the row went with the note it was picked beside; a writer gone elsewhere meanwhile stays there
    const here = document.activeElement;
    if (!here || [document.body, pane.place.page, toggle, links.countButton].includes(here as HTMLElement) || panel.contains(here)) pane.title.focus();
  }

  toggle.addEventListener('click', () => { flip(toggle); });
  closeButton.addEventListener('click', hide);

  /** The command palette, and the cover while a check is due, are as another window over both: a press on them is none on the page. */
  const WINDOWS = '#command-palette, #sign-in';
  const isOutside = (at: EventTarget | null) => at instanceof Element && ![panel, toggle, links.countButton].some((own) => own.contains(at)) && !at.closest(WINDOWS);
  // Closed, it puts back the caret that the page had under the panel, and the focus goes along: in
  // the same task, so what it did to the document is still to be told of here.
  const windows = new MutationObserver(() => {});
  windows.observe(document.body, { childList: true });
  const byWindow = () => windows.takeRecords().some(({ removedNodes }) => [...removedNodes].some((node) => node instanceof Element && node.matches(WINDOWS)));
  document.addEventListener('pointerdown', (e) => { if (over && isOutside(e.target)) hide(); }, true);
  // what the panel lies over is not to have the focus unseen
  scroller.addEventListener('focusin', ({ target, relatedTarget: from }) => {
    if (!over || !isOutside(target)) return;
    if (byWindow()) (from instanceof HTMLElement && !isOutside(from) ? from : panel).focus({ preventScroll: true });
    else hide();
  });
  // before the page's own Esc, which goes back to the book or the list
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !over || e.isComposing || e.defaultPrevented) return;
    if (e.target !== document.body && !pane.place.page.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    hide();
  }, true);

  pane.onShown((page) => {
    const id = page?.id ?? null;
    if (id !== shownId) over = false;
    outline.shown(id === shownId);
    shownId = id;
    const was = shows();
    arrange();
    if (was && shows()) outline.now();
    links.shown(page);
  });
  pane.onRenamed((from, to) => { if (shownId === from) shownId = to; });
  new ResizeObserver(arrange).observe(frame);
  neo.on('column-open', arrange);
  neo.on('column-close', arrange);
  arrange();

  window.NeoPalette?.add(({ element }) => [{
    id: 'note/outline-and-backlinks', words: t('Show or hide outline and backlinks'), key: null, place: 'note',
    blocked: shownId !== null && pane.place.shows() ? null : t('Open a note first.'),
    run: () => { flip(element instanceof HTMLElement ? element : toggle); },
  }]);

  return {
    saved: links.saved,
    /** The line under the title. It has nothing in it for a note with no file, and keeps its room. */
    line: links.line,
    /** Puts away the panel that lies over the page; false when none does. */
    close(): boolean {
      if (!over || !shows()) return false;
      hide();
      return true;
    },
  };
}
