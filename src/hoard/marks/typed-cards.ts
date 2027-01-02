// A card in the page column for each suggestion typed in the note shown (note-signs.ts draws
// them in its text): what it changes, who made it and when, and Accept and Decline, or
// Dismiss for a highlight or a comment. Settling one changes the note's file through the
// pane's own save (pane-marks.ts, changeTyped), as the writer's change.
//
// Rules:
// - One-At-A-Time: nothing more is settled until the last one is saved, and a key held down
//   or the second click of a double click settles nothing;
// - The-Next-One-Is-Ready: the next card takes the settled one's place, with the focus on
//   the same choice, or on the card itself when it does not offer that choice or the last was
//   made with the pointer, so that Space never settles one the writer did not choose; the
//   focus is moved only while the writer is still here;
// - Every-Choice-Can-Be-Undone: the last one leaves a line in its place with Undo, kept for
//   each note until NEO closes;
// - Nothing-Is-Written-Over: in a file changed since it was shown, a suggestion is settled
//   or put back only where its own bytes say, once, that it stands (note-change.ts);
//   otherwise nothing is written, and the note is shown again as it is now.
// The note is typed in meanwhile: what was typed a moment before is saved first, and the
// cards are drawn again only when what they say has changed (note-signs.ts draws the words).
import { isHtmlNote } from '../../librarian/html-note.ts';
import { settleInLater, settleTyped, typedMarks, typedWords, type ReadText, type Settled, type TypedMark, type Unsettled, type Verdict } from '../../librarian/typed-marks.ts';
import { bringBack } from '../keep-place.ts';
import { noteAfter, type TypedNote } from '../pages/typed.ts';
import type { ShownPage } from '../wiki/pane.ts';
import type { Place } from '../wiki/places.ts';
import { takenBack } from './note-change.ts';
import { readText } from './note-places.ts';

// ---- a card's words ------------------------------------------------------------------------

export interface TypedCard {
  title: string;
  by: string;
  was: string;
  now: string;
  note: string;
  actions: readonly { label: string; done: string; verdict: Verdict }[];
}

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);
const VERB = { insertion: 'Insert', deletion: 'Delete', substitution: 'Replace', highlight: 'Highlight', comment: 'Comment' } as const;
const NOUN = { words: '', paragraph: ' paragraph', item: ' list item', heading: ' heading' } as const;
const CHOICES: TypedCard['actions'] = [{ label: 'Accept', done: 'Accepted', verdict: 'accept' }, { label: 'Decline', done: 'Declined', verdict: 'decline' }];
const DISMISS: TypedCard['actions'] = [{ label: 'Dismiss', done: 'Dismissed', verdict: 'accept' }];

/** A mark's day as the reader's own calendar writes it, or its date as typed when it is none. */
function dated(date: string): string {
  const at = new Date(date);
  if (Number.isNaN(at.getTime())) return date;
  // a day with no hour is that day wherever it is read
  const timeZone = /^\d{4}-\d\d-\d\d$/.test(date) ? 'UTC' : undefined;
  return at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone });
}

/** The highlight a comment follows, through any comments between; null for none. */
function highlightBefore(marks: readonly TypedMark[], i: number): TypedMark | null {
  for (let n = i; n > 0 && marks[n - 1]!.end === marks[n]!.start; n--) {
    const before = marks[n - 1]!;
    if (before.kind === 'highlight') return before;
    if (before.kind !== 'comment') return null;
  }
  return null;
}

/** What the card of the note's i-th suggestion says, its words read as `read` does. */
export function cardOf(html: string, marks: readonly TypedMark[], i: number, read?: ReadText): TypedCard {
  const mark = marks[i]!;
  const about = mark.kind === 'comment' ? highlightBefore(marks, i) : null;
  const on = about ? ` on “${clip(typedWords(html, about, read).was, 60)}”` : '';
  return {
    title: `${VERB[mark.kind]}${NOUN[mark.of]}${on}`,
    by: [mark.author || 'No name given', mark.date && dated(mark.date)].filter(Boolean).join(' · '),
    ...typedWords(html, mark, read),
    actions: mark.kind === 'highlight' || mark.kind === 'comment' ? DISMISS : CHOICES,
  };
}

const SHOWN_AGAIN = 'so nothing was changed. The note is shown again as it is now.';

/** Why a suggestion was not settled, and what the writer can do instead. */
export function refusal(why: Unsettled, verdict: Verdict): string {
  if (why === 'stale') return `The note was changed somewhere else, and this suggestion is no longer in it as it was, ${SHOWN_AGAIN}`;
  if (why === 'several') return `The note was changed somewhere else, and more than one suggestion in it reads just like this one, ${SHOWN_AGAIN} Choose again.`;
  const [cannot, other] = verdict === 'accept' ? ['accepted', 'decline'] : ['declined', 'accept'];
  const cuts = why === 'formatting' ? 'one end of it is inside bold, italic or a link and the other is outside' : 'it starts in one list and ends in another';
  return `This cannot be ${cannot} here: ${cuts}. Change the words in the note by hand, or ${other} it.`;
}

/** Why a suggestion was not put back. */
export function undoRefusal(why: Unsettled): string {
  if (why === 'several') return 'The words this suggestion was in are now in the note more than once, so there is no telling where it goes back, and nothing was changed.';
  return 'The words this suggestion was in, or those beside them, have changed since, so it was not put back and nothing was changed.';
}

const suggestions = (n: number) => (n === 1 ? '1 suggestion' : `${n} suggestions`);
/** A card in a few words, to go on in a sentence. */
const inWords = (card: TypedCard) => `${card.title[0]!.toLowerCase()}${card.title.slice(1)} “${clip(card.now || card.was || card.note, 60)}”`;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

// ---- the cards -----------------------------------------------------------------------------

/** One choice made, with the note's text on either side of it. */
interface Settling { at: number; label: string; before: string; after: string }

/** What became of a change: the two texts on either side of it, or why it was not made; `moved` when the file is no longer the text shown. */
export type TypedChange = { from: string; to: string } | ({ moved: boolean } & ({ refused: Unsettled } | { why: string }));

interface Pane {
  readonly place: Place;
  root: HTMLDivElement;
  body: HTMLDivElement;
  open(id: string): Promise<void>;
  reload(): Promise<void>;
  beforeLeave(fn: () => Promise<void>): void;
}

export interface TypedOptions {
  page(): ShownPage | null;
  /** The note changed as the writer's: `make` gives its new text from the one shown, or from the file's own when that has changed since. */
  change(id: string, make: (html: string) => Settled): Promise<TypedChange>;
  /** The words of the suggestion at this place in the note, brought into sight. */
  showWords(at: number): void;
  /** Whether this card stands over the text (pinned.ts), for the writer is at its words. */
  isOver(card: HTMLElement | undefined): boolean;
  /** The writer goes on in the text, with this line over it where the card was. */
  goOn(line: HTMLElement | null): void;
  /** A suggestion was settled or put back, so the notes' counts have changed. */
  changed(): void;
}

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

export function startTypedCards(neo: Pick<NeoApiV5, 'invoke'>, pane: Pane, o: TypedOptions) {
  let marks: TypedMark[] = [];
  let busy = false;
  let saving: Promise<unknown> = Promise.resolve();
  // choices made in each note, the last at the end, for as long as NEO is open
  const settled = new Map<string, Settling[]>();
  let problem: { at: number; text: string } | null = null;
  // the way on from a note with none left: being looked for, found, or not found and why
  let next: { note: TypedNote | null; text: string } | null = null;
  // the cards as last drawn, before a press or a save marks them
  let shownCards = '';

  const element = el('div', 'hoard-typed-cards');
  const heading = el('h4', 'hoard-pane-marks-title');
  heading.tabIndex = -1;
  const status = el('p', 'hoard-typed-said');
  status.setAttribute('role', 'status');
  const list = el('div', 'hoard-list');
  const onward = el('p', 'hoard-typed-onward');
  element.append(heading, status, list, onward);
  element.hidden = true;

  const made = () => settled.get(o.page()?.id ?? '') ?? [];
  const cards = () => [...list.querySelectorAll<HTMLElement>('.hoard-typed-card')];

  // ---- drawing ------------------------------------------------------------------------
  const change = (card: TypedCard) => {
    const p = el('p', 'hoard-typed-change');
    if (card.was) p.append(el(card.title === 'Highlight' ? 'mark' : 'del', '', card.was));
    if (card.was && card.now) p.append(' ');
    if (card.now) p.append(el('ins', '', card.now));
    if (card.note) p.append(card.note);
    return p;
  };

  const cardNode = (html: string, i: number): HTMLElement => {
    const card = cardOf(html, marks, i, readText);
    const root = el('div', 'sticky hoard-mark hoard-typed-card');
    root.tabIndex = -1;
    root.setAttribute('role', 'group');
    root.setAttribute('aria-label', `${card.title}, ${i + 1} of ${marks.length}`);
    const actions = el('div', 's-actions');
    const act = (text: string, run: (byPointer: boolean) => void) => {
      const b = button('', text);
      b.dataset['action'] = text;
      b.setAttribute('aria-label', `${text}: ${inWords(card)}`);
      b.addEventListener('click', (e) => { if (e.detail < 2) run(e.detail > 0); });
      actions.append(b);
    };
    for (const choice of card.actions) act(choice.label, (byPointer) => { settle(i, choice, byPointer); });
    act('Show', () => o.showWords(i));
    root.append(el('div', 's-ch hoard-quote', card.title), el('span', 'hoard-who', card.by), change(card), actions);
    return root;
  };

  /** The last choice, in the place of the card it was made on, with the way back. */
  const undoLine = (last: Settling): HTMLElement => {
    const line = el('div', 'hoard-typed-done');
    const undoButton = button('hoard-typed-undo', 'Undo');
    undoButton.addEventListener('click', (e) => { if (e.detail < 2) undo(); });
    line.append(el('p', '', `${last.label}. Undo works until NEO closes.`), undoButton);
    return line;
  };

  const problemLine = (text: string) => {
    const p = el('p', 'hoard-typed-problem', text);
    p.setAttribute('role', 'alert');
    return p;
  };

  const drawOnward = () => {
    onward.replaceChildren();
    onward.hidden = !next || marks.length > 0;
    if (!next) return;
    if (next.text) onward.append(next.text);
    const { note } = next;
    if (!note) return;
    const go = button('hoard-typed-next', `Next note: ${note.title} (${note.count})`);
    go.addEventListener('click', () => { openAt(note.id); });
    onward.append(go);
  };

  /** The cards drawn from the note as the pane now has it. */
  function draw() {
    const page = o.page();
    const html = page && isHtmlNote(page.html) ? page.html : '';
    marks = typedMarks(html);
    const last = made().at(-1);
    element.hidden = !marks.length && !last && !problem;
    heading.textContent = marks.length ? `${suggestions(marks.length)} in the text` : 'No suggestions left in this note';
    const drawn = marks.map((_, i) => cardNode(html, i));
    // each line stands above the card that is now where its own was
    if (last) drawn.splice(Math.min(last.at, marks.length), 0, undoLine(last));
    if (problem) drawn.splice(Math.min(problem.at + (last && last.at <= problem.at ? 1 : 0), drawn.length), 0, problemLine(problem.text));
    const now = drawn.map((node) => node.outerHTML).join('');
    // the same cards stay, so that a save made as the writer presses one does not take it away
    if (now !== shownCards || problem) list.replaceChildren(...drawn);
    shownCards = now;
    drawOnward();
    markBusy();
  }

  function markBusy() {
    element.setAttribute('aria-busy', String(busy));
    for (const b of element.querySelectorAll('button')) b.setAttribute('aria-disabled', String(busy));
  }

  // ---- place and focus ------------------------------------------------------------------
  // The writer is still at the cards while the focus is, or while a redraw has dropped it, or
  // when a click there has left it on the page's side. A note read again puts it on its title.
  const here = () => {
    const at = document.activeElement;
    return !at || at === document.body || at === pane.place.page || element.contains(at) || at === pane.root.querySelector('.hoard-wiki-title');
  };

  /** Draws again with the list where it was on the screen, whatever changed height above it. */
  const drawInPlace = (top: number) => {
    draw();
    const scroller = pane.root.closest('.hoard-col-scroll');
    if (scroller && !element.hidden) bringBack(scroller, list.getBoundingClientRect().top, top);
  };

  const focusOn = (target: HTMLElement | undefined) => {
    const to = target ?? heading;
    to.focus({ preventScroll: true });
    to.scrollIntoView({ block: 'nearest' });
  };

  /** The card now at `at`, on the choice named, when it offers it. */
  const focusCard = (at: number, choice = '') => {
    const card = cards()[Math.min(at, marks.length - 1)];
    focusOn(card?.querySelector<HTMLElement>(`[data-action="${choice}"]`) ?? card);
  };

  // ---- settling --------------------------------------------------------------------------
  /** Changes the note's file: the two texts on either side of the change, or what stood in the way. */
  async function write(id: string, make: (html: string) => Settled, says: (why: Unsettled) => string): Promise<{ from: string; to: string } | { why: string }> {
    busy = true;
    markBusy();
    try {
      const changing = o.change(id, make);
      // the pane shows no other page until this one is written
      saving = changing.catch(() => {});
      const done = await changing;
      if ('to' in done) return done;
      if (done.moved) await pane.reload();
      return { why: 'refused' in done ? says(done.refused) : `Nothing was changed: ${done.why}. Try again.` };
    } catch (err) {
      console.warn('hoard: typed suggestions: a choice did not save', err);
      return { why: `Nothing was changed: ${message(err)}. Try again.` };
    } finally {
      busy = false;
    }
  }

  /** The cards drawn again after a choice, saying what came of it, with the focus where the writer goes on. `top`: where the list was, or null when the choice was made over the text. */
  function conclude(id: string, at: number, top: number | null, why: string | null, choice: string, said: () => string): boolean {
    if (o.page()?.id !== id) return false;
    const stay = here();
    problem = why === null ? null : { at, text: why };
    next = null;
    if (top === null) draw();
    else drawInPlace(top);
    status.textContent = why === null ? said() : '';
    if (top === null) o.goOn(list.querySelector(why === null ? '.hoard-typed-done' : '.hoard-typed-problem'));
    else if (stay) focusCard(at, why === null ? choice : '');
    return why === null;
  }

  /** Where the list is, to be kept there; null for a choice made over the text, which stays where it is. */
  const listTop = (at: number) => (o.isOver(cards()[at]) ? null : list.getBoundingClientRect().top);

  async function settle(at: number, choice: TypedCard['actions'][number], byPointer: boolean) {
    const page = o.page();
    const mark = marks[at];
    if (busy || !page || !mark) return;
    // the page shown takes the note's new text as it is saved
    const { id, html } = page;
    let read = html;
    const label = `${choice.done}: ${inWords(cardOf(html, marks, at))}`;
    const top = listTop(at);
    const shown = marks;
    const { verdict } = choice;
    const written = await write(id,
      (now) => {
        // the cards were drawn again if something was typed a moment before: it is the same one there
        const mine = marks.length === shown.length && marks[at]?.raw === mark.raw ? marks[at] : undefined;
        read = o.page()?.html ?? html;
        return now === read && mine ? settleTyped(now, mine, verdict) : settleInLater(now, mark, shown, verdict);
      },
      (why) => refusal(why, verdict));
    let place = at;
    if ('to' in written) {
      const { from, to } = written;
      // another device may have added or settled some before it
      if (from !== read) place = typedMarks(from).findIndex((m) => m.raw === mark.raw);
      settled.set(id, [...settled.get(id) ?? [], { at: place, label, before: from, after: to }]);
      o.changed();
    }
    const why = 'why' in written ? written.why : null;
    const done = conclude(id, place, top, why, byPointer ? '' : choice.label, () => `${choice.done}. ${marks.length ? `${suggestions(marks.length)} left.` : 'None left in this note.'}`);
    if (done && !marks.length) await findNext(id);
  }

  async function undo() {
    const page = o.page();
    const last = made().at(-1);
    if (busy || !page || !last) return;
    const { id } = page;
    const top = o.isOver(list.querySelector<HTMLElement>('.hoard-typed-done') ?? undefined) ? null : list.getBoundingClientRect().top;
    const written = await write(id, (now) => takenBack(now, last), undoRefusal);
    if ('to' in written) {
      settled.set(id, (settled.get(id) ?? []).slice(0, -1));
      o.changed();
    }
    const why = 'why' in written ? written.why : null;
    conclude(id, last.at, top, why, '', () => `Put back. ${suggestions(marks.length)} in the text.`);
  }

  // ---- from note to note -----------------------------------------------------------------
  async function findNext(id: string) {
    let found: typeof next;
    try {
      const note = noteAfter(await neo.invoke('pages.typed') as TypedNote[], id);
      found = { note, text: note ? '' : 'No other note has suggestions waiting.' };
    } catch (err) {
      console.warn('hoard: typed suggestions: the notes did not list', err);
      found = { note: null, text: `The next note could not be found: ${message(err)}. The Ripple section lists the notes that have suggestions.` };
    }
    if (o.page()?.id !== id || marks.length) return;
    next = found;
    drawOnward();
    if (document.activeElement === heading) focusOn(onward.querySelector('button') ?? heading);
  }

  /** The note opened with the focus on its first suggestion: the writer chose it from a list of them. */
  async function openAt(id: string) {
    await pane.open(id);
    if (o.page()?.id !== id) return;
    if (marks.length && !element.hidden) focusCard(0);
    else pane.root.querySelector<HTMLElement>('.hoard-wiki-title')?.focus();
  }

  // a key held down repeats, and must not run through the cards
  element.addEventListener('keydown', (e) => { if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault(); });
  pane.beforeLeave(async () => { await saving; });

  let shownId: string | null = null;
  return {
    element,
    draw,
    openAt,
    /** The card of the suggestion at this place in the note. */
    card: (at: number): HTMLElement | null => cards()[at] ?? null,
    /** The pane drew a page, or none. */
    shown() {
      const id = o.page()?.id ?? null;
      if (id !== shownId) {
        problem = null;
        next = null;
        status.textContent = '';
      }
      shownId = id;
      draw();
    },
    /** The note renamed or moved: the way back from its choices follows it. */
    renamed(from: string, to: string) {
      const was = settled.get(from);
      if (was) { settled.delete(from); settled.set(to, was); }
      if (shownId === from) shownId = to;
    },
    /** For tests and the console. */
    state: () => ({ waiting: marks.map((m) => m.kind), busy, undo: made().length }),
  };
}
