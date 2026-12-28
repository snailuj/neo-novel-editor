// The draft statuses asked for in a hub's table (status-cells.ts) that their notes do not have yet, or
// that could not be written. One that failed is said until it is settled, wherever the writer is: by
// its table while its hub is shown, and over the list, beside the notes that are not saved, while it is
// not. It is kept past a restart, under a name of its own, apart from the words typed in notes.
//
//   a wish is       | its hub is left | come back to  | Try again     | answered            | NEO closes
//   out, under 1 s  | -               | -             | -             | goes                | looked for in its note
//   out for longer  | said over list  | said by table | pressed twice | goes, and is told   | the same
//                   |                 |               | is once       | where it was said   |
//   failed          | said over list  | said by table | out again     | -                   | kept, and said
//   note is gone    | the same        | the same      | not offered   | -                   | the same
//
// Rules:
// - One-Wish-A-Piece: a later one for the piece, picked or undone, takes the place of the one before;
// - Settled-By-The-Note: it goes once the note has that status, or another one than it was asked over,
//   by whatever hand. What the note has then is said, unless the writer has just set it in the note;
// - One-Press-One-Row: a row that goes brings the next one under the pointer, or the keyboard to it, so
//   what is pressed right after does nothing;
// - Last-Asked-Wins: what another window has asked for the piece since takes the place of what this one
//   holds, before that is said, pressed or kept again, and is not let go with it;
// - Heard-Once: a reader is told as it fails, not again as it moves between the table and the list.
import { titleOf } from '../pages/identity.ts';
import { t } from '../say.ts';
import { button, el } from './choice-tray.ts';

/** The row of a piece in one table of a hub. `table` is where that begins, or -1 where that is not known; it moves with the text above it for as long as anything is to be said there. */
export interface Spot { id: string; title: string; table: number; hub: string }

/** `why` it failed, or null while it is out; `said` once it has been out for so long that it is worth a word. */
export interface Wish { at: Spot; word: string; was: string; why: string | null; gone: boolean; said: boolean; again: () => void }

/** What is kept of one past a restart, by the piece's id. */
export interface KeptWish { hub: string; word: string; was: string; why: string | null }

/** What a table's line can do besides being read. */
export interface LineHow { alert?: boolean; act?: [string, () => void]; undo?: boolean }

export interface WishesOptions {
  store: { ids(): string[]; get(id: string): KeptWish | undefined; keep(id: string, wish: KeptWish): void; drop(id: string): void; letGo(id: string): void; take(id: string): KeptWish | undefined };
  /** What a note's file holds, or null for one that is not there. */
  read(id: string): Promise<string | null>;
  statusOf(html: string): string;
  /** Whether a piece is being written. */
  isBusy(id: string): boolean;
  /** Whether the table it was asked for in is there to say it by. */
  isHere(at: Spot): boolean;
  /** Whether that is in sight, which on a phone it is not while the list is. */
  inSight(): boolean;
  /** Says it by its table, aloud too. */
  say(at: Spot, words: string, how: LineHow): void;
  /** What its table says of it goes. */
  unsay(id: string): void;
  /** Asked again for one kept from before a restart. */
  again(wish: Wish): void;
  /** Its note has a status now that settles it: the hub is brought up to that, and `isOther` is said. */
  settledBy(wish: Wish, html: string, isOther: boolean): void;
  /** What is drawn above the text, which stays where it is while it is typed in. */
  still(draw: () => void): void;
}

/** How long what came of one stays over the list. */
const TOLD_FOR = 10_000;
/** How soon a press on a button that has just moved is still the one before it, in milliseconds. */
const TWICE = 500;

/** What is said of one, by its table and over the list alike. */
export function wishWords({ at: { title }, word, why, gone }: Wish): string {
  if (gone) return t('{title} was deleted or moved somewhere else, so its draft status was not changed.', { title });
  if (why === null) return t('Saving the draft status of {title}…', { title });
  return word ? t('The draft status of {title} was not changed to {word}: {why}.', { title, word, why }) : t('The draft status of {title} was not taken off: {why}.', { title, why });
}

export function startWishes(o: WishesOptions) {
  const wishes = new Map<string, Wish>();
  const isBefore = (at: Spot) => o.isHere(at) && o.inSight();
  const isSaid = (wish: Wish) => wish.said || wish.why !== null;

  const element = el('div', 'hoard-wishes');
  // the keyboard goes here from a button that has gone, where no other row has one
  element.tabIndex = -1;
  const heard = el('p', 'hoard-note-said');
  heard.setAttribute('role', 'status');
  const told = el('div', 'hoard-unmade-note', el('p'));
  element.append(heard);

  function hear(words: string) {
    // the same words again are news too
    heard.textContent = '';
    requestAnimationFrame(() => { heard.textContent = words; });
  }

  let telling: ReturnType<typeof setTimeout> | undefined;
  function show(words: string) {
    clearTimeout(telling);
    o.still(() => {
      told.firstElementChild!.textContent = words;
      if (words) heard.after(told);
      else told.remove();
    });
  }
  /** What came of one, over the list for a while. */
  function tell(words: string) {
    show(words);
    hear(words);
    telling = setTimeout(() => { show(''); heard.textContent = ''; }, TOLD_FOR);
  }

  // ---- the rows over the list -----------------------------------------------------------

  interface Drawn { row: HTMLElement; said: HTMLElement; again: HTMLButtonElement; leave: HTMLButtonElement }
  const rows = new Map<Wish, Drawn>();
  let made = 0;
  let movedAt = -Infinity;
  const acts = (act: () => void) => () => { if (performance.now() - movedAt > TWICE) act(); };

  function rowFor(wish: Wish): Drawn {
    const said = el('p');
    said.id = `hoard-wish-${++made}`;
    const again = button('hoard-unmade-open', t('Try again'), acts(() => { if (wish.why !== null) wish.again(); }));
    const leave = button('hoard-unmade-open', t('Leave it as it is'), acts(() => {
      if (wish.why === null) return;
      settle(wish);
      o.unsay(wish.at.id);
    }));
    for (const each of [again, leave]) {
      each.setAttribute('aria-describedby', said.id);
      each.hidden = true;
    }
    return { row: el('div', 'hoard-unmade-note', said, el('div', 'hoard-wish-acts', again, leave)), said, again, leave };
  }

  function drawRows() {
    const over = [...wishes.values()].filter(isSaid);
    if (!over.length && !rows.size) return;
    o.still(() => {
      for (const wish of over) {
        if (!rows.has(wish)) rows.set(wish, rowFor(wish));
        const { row, said, again, leave } = rows.get(wish)!;
        const words = wishWords(wish);
        if (said.textContent !== words) said.textContent = words;
        // its table says it, where that is in sight (style.css, web.css)
        row.classList.toggle('shown', o.isHere(wish.at));
        for (const each of [again, leave]) {
          each.setAttribute('aria-disabled', String(wish.why === null));
          // there is nothing to press before it has failed, and one that has the keyboard stays as it is out again
          if (wish.why !== null) each.hidden = each === again && wish.gone;
        }
        if (!row.isConnected) element.append(row);
      }
      const old = [...rows].filter(([wish]) => !over.includes(wish));
      const hadKeys = old.some(([, { row }]) => row.contains(document.activeElement));
      if (old.some(([, { row }]) => row.checkVisibility())) movedAt = performance.now();
      for (const [wish, { row }] of old) {
        row.remove();
        rows.delete(wish);
      }
      if (hadKeys) ([...element.querySelectorAll('button')].find((each) => each.checkVisibility()) ?? element).focus({ preventScroll: true });
    });
  }
  let isDue = false;
  /** Drawn once what is going on is done: an editor cannot be measured from within a change to it. */
  function draw() {
    if (isDue) return;
    isDue = true;
    queueMicrotask(() => { isDue = false; drawRows(); });
  }

  // ---- what becomes of one --------------------------------------------------------------

  function keep(wish: Wish) {
    const { at: { id, hub }, word, was, why } = wish;
    wishes.set(id, wish);
    o.store.keep(id, { hub, word, was, why });
  }

  /** One asked for, or for the same row again. */
  function begin(at: Spot, word: string, was: string, again: () => void): Wish {
    const before = wishes.get(at.id);
    const isAgain = before?.at === at;
    const wish = isAgain ? before : { at } as Wish;
    // one asked for again from over the list goes on being said there
    Object.assign(wish, { word, was, again, why: null, gone: false, said: isAgain && !isBefore(at) });
    if (!isAgain) show('');
    keep(wish);
    if (wish.said) hear(wishWords(wish));
    draw();
    return wish;
  }

  function settle(wish: Wish) {
    if (wishes.get(wish.at.id) !== wish) return;
    wishes.delete(wish.at.id);
    o.store.letGo(wish.at.id);
    draw();
  }

  const lineOf = (wish: Wish): LineHow => (wish.why === null ? {} : { alert: true, ...(!wish.gone && { act: [t('Try again'), () => { wish.again(); }] }) });

  function say(wish: Wish) {
    if (o.isHere(wish.at)) o.say(wish.at, wishWords(wish), lineOf(wish));
    if (!isBefore(wish.at)) hear(wishWords(wish));
    draw();
  }

  /** Those that failed are what was asked for last, by whatever window. One still out has its own answer to come. */
  function follow() {
    for (const [id, wish] of wishes) {
      const later = wish.why === null ? undefined : o.store.take(id);
      if (!later || (later.word === wish.word && later.was === wish.was)) continue;
      // the other window's may be out still, and until it is made the reason here holds
      Object.assign(wish, { word: later.word, was: later.was, why: later.why ?? wish.why, again: () => { o.again(wish); } });
      // its table says it anew
      o.unsay(wish.at.id);
      draw();
    }
  }

  function failed(wish: Wish, why: string, gone = false) {
    Object.assign(wish, { why, gone });
    // a later one has taken its place
    if (wishes.has(wish.at.id) && wishes.get(wish.at.id) !== wish) return;
    follow();
    keep(wish);
    say(wish);
  }

  const cutShort = () => t('NEO closed before that was done');

  /** One held against what its note has now. `isOwn`: the writer has just set that there. */
  function judge(wish: Wish, html: string | null, isOwn: boolean) {
    if (html === null) {
      if (!wish.gone) failed(wish, wish.why ?? cutShort(), true);
      return;
    }
    const status = o.statusOf(html);
    if (status !== wish.was) {
      settle(wish);
      o.settledBy(wish, html, status !== wish.word && !isOwn);
    } else if (wish.why === null || wish.gone) failed(wish, wish.why ?? cutShort());
  }

  /** Each is looked for in its note, whose status may have been changed by whatever hand; `id`: only the one of a note the writer has just changed. */
  async function look(id?: string) {
    follow();
    for (const wish of [...wishes.values()].filter(({ at }) => id === undefined || at.id === id)) {
      const isStill = () => wishes.get(wish.at.id) === wish && !o.isBusy(wish.at.id);
      if (!isStill()) continue;
      try {
        const html = await o.read(wish.at.id);
        if (isStill()) judge(wish, html, id !== undefined);
      } catch (err) {
        console.warn('hoard: page column: a draft status not written was not looked for in its note', { id: wish.at.id }, err);
        if (wish.why === null && isStill()) failed(wish, cutShort());
      }
    }
  }

  for (const id of o.store.ids()) {
    const { hub, word, was, why } = o.store.get(id)!;
    const wish: Wish = { at: { id, title: titleOf(id), table: -1, hub }, word, was, why, gone: false, said: false, again: () => { o.again(wish); } };
    wishes.set(id, wish);
  }
  draw();

  return {
    element, begin, settle, failed, look, follow, draw, tell,
    /** One that has been out for a while. */
    slow(wish: Wish) {
      if (wish.said || wish.why !== null) return;
      wish.said = true;
      say(wish);
    },
    of: (id: string) => wishes.get(id),
    /** Those to be said by the tables now shown, with what each line says and does. */
    lines: () => [...wishes.values()].filter((wish) => isSaid(wish) && o.isHere(wish.at)).map((wish) => ({ at: wish.at, words: wishWords(wish), how: lineOf(wish) })),
    spots: () => [...wishes.values()].map(({ at }) => at),
    /** The spots know their new names by now. */
    renamed(from: string) {
      follow();
      const old = wishes.get(from);
      // one that has a new name is there, whatever was looked for under the old one
      if (old) old.gone = false;
      // what is kept goes along as it is: of one still out here, another window may have kept a later one
      if (old && old.at.id !== from) {
        const kept = o.store.take(from);
        wishes.delete(from);
        wishes.set(old.at.id, old);
        o.store.drop(from);
        if (kept) o.store.keep(old.at.id, kept);
      }
      for (const { at: { id, hub } } of wishes.values()) {
        const kept = o.store.take(id);
        if (kept && kept.hub !== hub) o.store.keep(id, { ...kept, hub });
      }
      draw();
    },
  };
}
