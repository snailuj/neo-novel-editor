// The Notes screen with nothing picked: the ten notes changed most recently, on the page's side. A
// window with room for one side at a time has no such page, so there the same list stands over the
// folders, four notes of it until all are asked for, and New note is at the foot, by the thumb.
// Which notes, when and by whom is the library's to say (pages/lately.ts); this file draws it.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
//   It has           | what is there          | a read answers     | a read fails | 3 s pass     | Try again
//   nothing yet      | "Reading your notes…"  | Notes or No notes  | Not read     | Slow         | -
//   Notes            | the rows               | the rows, as they  | Out of date  | nothing (1)  | -
//                    |                        |   are now          |              |              |
//   No notes         | how to start (2)       | Notes, if any      | Out of date  | nothing (1)  | -
//   Not read, or     | why, Try again, and    | Notes or No notes  | the same     | Slow         | reads, and says so; a second
//     Out of date    |   any rows it had      |                    |              |              |   press adds nothing
//   Slow             | that it is, Try again, | Notes or No notes  | Not read, or | the same     | reads anew, as the one out
//                    |   and any rows         |                    |   Out of date|              |   may never answer
//
//   A row pressed opens its note in every state that has rows; pressed twice it is one stop. Its own
//   row in the list, pressed again, stays and reads once more. Nothing here changes a note, so there
//   is nothing to undo.
//   It is read as it comes into sight, as NEO's window is come back to, after a change in the list,
//   and every half minute in sight; and each time once more a second later, for it is answered from
//   memory before the library is looked at. A new day changes the words alone.
//   Drawn again: while a pointer or a key is down nothing moves, and it is drawn once that is let
//   go; the row that has the focus keeps it; nothing here takes it from elsewhere.
//   (1) not asked for, so not told of: the rows are still what was last known.
//   (2) on the phone the list under it says so itself.
import type { LatelyNote } from '../pages/lately.ts';
import { titleOf } from '../pages/identity.ts';
import { count, t, why } from '../say.ts';
import { sayingWhenSlow } from '../slow.ts';
import type { startPagesTree } from './pane-tree.ts';
import { rowName, sharedReads, type Row } from './tree.ts';

/** The front page as a stop of the trail (history.ts). No note's id is without a folder. */
export const FRONT = 'recent';

const AGAIN = 1_000;
const EVERY = 30_000;
/** How many the phone's list begins with. */
const FEW = 4;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] => Object.assign(document.createElement(tag), { className, textContent: text });
const button = (className: string, text = '') => Object.assign(el('button', className, text), { type: 'button' as const });
const say = (line: HTMLElement, words: string) => { if (line.textContent !== words) line.textContent = words; };

/** The folders a note is in, as the list names them. */
const placeOf = (id: string) => id.split('/').slice(0, -1).map((name, i) => (i ? name : rowName({ parent: null, tree: name } as Row))).join(' / ');

/** When, in few words: `within` a line, or as one of its own. */
export function whenOf(at: number, now: Date, within = false): string {
  const day = new Date(at);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (day.toDateString() === now.toDateString()) {
    const time = day.toLocaleTimeString(undefined, { timeStyle: 'short' });
    return within ? t('today {time}', { time }) : t('Today {time}', { time });
  }
  if (day.toDateString() === yesterday.toDateString()) return within ? t('yesterday') : t('Yesterday');
  return day.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(day.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) });
}

export interface FrontHost {
  /** A note picked here. */
  open(id: string): void;
  /** The front page asked for. */
  show(): void;
  /** What it stands after on the page's side. */
  after: HTMLElement;
  tree: Pick<ReturnType<typeof startPagesTree>, 'again' | 'body' | 'element' | 'head' | 'list'>;
  /** The row of the names with no note, which goes between the notes changed lately and the folders. */
  unwritten: HTMLElement;
}

export function startFront(neo: Pick<NeoApiV7, 'invoke'>, { open, show, after, tree, unwritten }: FrontHost) {
  const oneSide = window.matchMedia('(max-width: 699.98px)');
  const element = el('section', 'hoard-front');
  const heading = el('h2', 'hoard-front-heading', t('Recently changed'));
  heading.id = 'hoard-front-heading';
  heading.tabIndex = -1;
  element.setAttribute('aria-labelledby', heading.id);
  const head = el('div', 'hoard-front-head');
  const more = button('hoard-front-more');
  head.append(heading, more);
  const status = el('p', 'hoard-status');
  status.setAttribute('role', 'status');
  const alert = el('p', 'hoard-front-alert');
  alert.setAttribute('role', 'alert');
  const again = button('hoard-again', t('Try again'));
  const list = el('ol', 'hoard-front-list');
  const none = el('p', 'hoard-front-none', t('No notes yet. Choose New note to start one. It goes in your inbox once you type.'));
  const folders = el('h2', 'hoard-front-heading hoard-front-folders', t('Folders'));
  element.append(head, status, alert, again, list, none, folders);
  // its row at the head of the list, where the list stands beside it
  const top = el('div', 'hoard-tree-top');
  const row = button('hoard-tree-name');
  row.append(el('span', 'hoard-tree-chevron'), el('span', 'hoard-tree-label', t('Recently changed')));
  top.append(row);

  let notes: readonly LatelyNote[] | null = null;
  let problem = '';
  let waits: '' | 'reading' | 'slow' = '';
  /** Try again was pressed, and nothing has come of it yet. */
  let byHand = false;
  let all = false;
  /** On the Notes screen, not beside a book. */
  let here = false;
  let picked = false;
  /** The note opened from this list on the phone, which is come back to here. */
  let opened: string | null = null;
  let held = false;
  let due = false;
  let drawn = '';

  const inSight = () => here && element.checkVisibility({ visibilityProperty: true });

  const rowOf = (note: LatelyNote, now: Date) => {
    const place = note.by === 'librarian' ? t('{folder}, by the librarian', { folder: placeOf(note.id) }) : placeOf(note.id);
    const when = whenOf(note.at, now, oneSide.matches);
    const words = oneSide.matches ? [t('{place}, {when}', { place, when })] : [place, when];
    return { id: note.id, words: [titleOf(note.id), ...words], current: note.id === opened };
  };

  const drawRows = () => {
    const now = new Date();
    const rows = (notes ?? []).slice(0, oneSide.matches && !all ? FEW : undefined).map((note) => rowOf(note, now));
    const next = JSON.stringify(rows);
    if (next === drawn) return;
    drawn = next;
    const focused = list.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset['id'] : null;
    list.replaceChildren(...rows.map(({ id, words, current }) => {
      const b = button('hoard-front-row');
      b.dataset['id'] = id;
      if (current) b.setAttribute('aria-current', 'page');
      for (const [i, text] of words.entries()) b.append(el('span', ['hoard-front-title', 'hoard-front-where', 'hoard-front-when'][i]!, text), ' ');
      const li = el('li', '');
      li.append(b);
      return li;
    }));
    if (focused) (list.querySelector<HTMLElement>(`[data-id="${CSS.escape(focused)}"]`) ?? heading).focus({ preventScroll: true });
  };

  /** Whether Try again is there. */
  const offered = () => !!problem || waits === 'slow' || byHand;
  const drawSaid = () => {
    say(status, waits === 'reading' ? t('Reading your notes…') : waits ? t('This is taking a while.') : '');
    say(alert, problem);
    element.classList.toggle('unread', !notes && !offered());
    if (!offered() && document.activeElement === again) heading.focus({ preventScroll: true });
    again.hidden = !offered();
    again.setAttribute('aria-disabled', String(byHand && waits === 'reading'));
  };
  const drawMore = () => {
    more.hidden = !oneSide.matches || !notes || notes.length <= FEW;
    more.textContent = all ? t('Show four') : notes?.length === 10 ? t('Show all ten') : t('Show all {n}', { n: count(notes?.length ?? 0) });
  };
  /** On the phone it is not there with nothing to list: the list under it says so. */
  const away = () => !here || (oneSide.matches ? notes?.length === 0 && !offered() : picked);
  const draw = () => {
    due = held;
    if (held) return;
    element.hidden = away();
    if (picked) row.removeAttribute('aria-current');
    else row.setAttribute('aria-current', 'page');
    drawRows();
    list.hidden = !notes?.length;
    none.hidden = notes?.length !== 0;
    drawMore();
    drawSaid();
  };

  // ---- reading ----
  let asked = 0;
  let next: ReturnType<typeof setTimeout> | undefined;
  const reads = sharedReads(async () => {
    const mine = ++asked;
    if (!notes && !problem) waits = 'reading';
    draw();
    try {
      const answer = await sayingWhenSlow(neo.invoke('pages.lately'), () => {
        if (mine !== asked || !waits) return;
        waits = 'slow';
        draw();
      }) as LatelyNote[];
      if (mine !== asked) return;
      notes = answer;
      problem = '';
    } catch (err) {
      if (mine !== asked) return;
      problem = t('The notes changed lately could not be read: {why}.', { why: why(err) });
      console.warn('hoard: front page: the notes changed lately did not read', err);
    }
    waits = '';
    byHand = false;
    draw();
  });
  const readThen = async (wait: number) => {
    if (inSight()) await reads.shared();
    clearTimeout(next);
    if (here) next = setTimeout(() => { readThen(EVERY); }, wait);
  };
  const read = () => { readThen(AGAIN); };
  again.addEventListener('click', () => {
    if (byHand && waits === 'reading') return;
    byHand = true;
    waits = 'reading';
    problem = '';
    reads.again();
  });
  // on the phone the list says for both that they did not read (web/web.css)
  tree.again.addEventListener('click', read);
  window.addEventListener('focus', read);

  // ---- what is pressed ----
  const hold = () => { held = true; };
  // the click comes after the pointer is up, and is of what it went down on
  const letGo = () => { setTimeout(() => { held = false; if (due) draw(); }, 0); };
  window.addEventListener('pointerdown', hold, true);
  element.addEventListener('keydown', hold);
  for (const over of ['pointerup', 'pointercancel', 'keyup']) window.addEventListener(over, letGo, true);
  window.addEventListener('blur', letGo);

  list.addEventListener('click', (e) => {
    const id = (e.target as Element).closest<HTMLElement>('.hoard-front-row')?.dataset['id'];
    if (!id) return;
    opened = oneSide.matches ? id : null;
    open(id);
  });
  more.addEventListener('click', () => { all = !all; draw(); });
  row.addEventListener('click', show);

  // ---- where it stands ----
  const settle = () => {
    const had = document.activeElement as HTMLElement | null;
    const list = here && oneSide.matches;
    if (list) tree.list.before(element);
    else after.after(element);
    if (list) folders.before(unwritten);
    else tree.list.before(unwritten);
    if (here && !list) unwritten.before(top);
    else top.remove();
    if (list) tree.element.append(tree.head);
    else tree.body.before(tree.head); // under the filter, and under a book's hub
    draw();
    // what moved with the focus in it let go of it
    if (had !== document.activeElement && had?.isConnected && [element, tree.head, unwritten].some((moved) => moved.contains(had))) had.focus({ preventScroll: true });
    read();
  };
  oneSide.addEventListener('change', settle);
  // the phone's list turned back to
  const view = document.getElementById('notes-view');
  if (view) new MutationObserver(read).observe(view, { attributes: true, attributeFilter: ['data-side'] });

  return {
    heading,
    row,
    read,
    /** Whether it has the page's side. */
    up: () => here && !picked && !oneSide.matches,
    /** On the Notes screen, or beside a book, which has none. */
    stand(onNotes: boolean) { here = onNotes; held = false; settle(); },
    /** `id`: the note picked, or null with none. */
    show(id: string | null) {
      picked = id !== null;
      held = false; // the writer's own going
      if (id !== opened) opened = null;
      draw();
      read();
    },
    /** Whether this list is where the writer is come back to from the note, and not its row among the folders. */
    holds: (id: string) => id === opened,
  };
}
