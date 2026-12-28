// A list to pick one thing from by name, in the palette's dialog (over.ts), with a last row that
// makes a new one. The hoard hands in the rows and the words (hoard/wiki/templates.ts, "Insert a
// template"); the list, its reading line and a new note's first letters are listing.ts's, shared
// with "Go to a note or book".
//
//   It has                   | Letters           | Enter or a click                     | Esc, outside, Close
//   nothing yet, "Reading…"  | kept              | waits, and says so (1)               | closes, caret back
//   rows                     | best match chosen | closes, caret back, then it is done  | the same
//   no row but the last      | kept              | the last row, chosen, makes a new one| the same
//   no match                 | kept              | nothing; a line says why (2)         | the same
//   did not load             | kept              | nothing; "Try again"                 | the same
//
//   The last row is there once the list has been read, whatever is typed. With nothing typed the
//   rest stand by name. The rows are asked for once more a second after they are first read, for
//   they answer from memory and then look at the disk.
//
//   (1) letters typed after it, a failure and Esc all let go of it. It takes the best match, never
//       the last row.
//   (2) a click on the last row, or the arrows to it and Enter, still make one.
import { match, type Match } from '../hoard/names/match.ts';
import type { NameRow } from '../hoard/names/types.ts';
import { t } from '../hoard/say.ts';
import { plain } from './keys.ts';
import { asked, drawRow, startTyped, telling } from './listing.ts';
import { failed, hush, openOver, type Frame, type Opener } from './over.ts';
import type { Ahead } from './typed-ahead.ts';

/** A new note to start once the dialog has closed; what is typed till it shows goes in it. */
export interface Begin { title: string; start(ahead: Ahead): Promise<void> }

export interface Choosing {
  /** What the ids of the dialog's parts begin with. */
  id: string;
  /** The id of all of it. */
  box: string;
  name: string;
  words: {
    reading: string; slow: string; failed(why: string): string; none: string; unmatched: string; waiting: string;
    /** What Enter does, for the foot. */
    enter: string;
  };
  read(): Promise<readonly NameRow[]>;
  /** What stands at the end of a row. */
  place(row: NameRow): string;
  pick(row: NameRow): Begin | void;
  last: { words: string; run(): Begin | void };
}

const LOOK_AGAIN = 1000;
/** A row of the list; null for the last one. */
type Item = Match | null;

const byName = (rows: readonly NameRow[]): Match[] =>
  rows.toSorted((a, b) => a.title.localeCompare(b.title)).map((row) => ({ row, alias: null, ranges: [] }));

function chooser(from: Choosing, { field, list, chosen, choose, hint, readLater, close, back }: Frame) {
  let items: Item[] = [];
  let waits = false;
  let shut = false;
  let looksAgain: ReturnType<typeof setTimeout> | undefined;
  const rows = asked(from.id, 'list', () => took(), () => from.read());
  const told = telling(list, field);

  function listed(): Item[] {
    if (!rows.had) return [];
    const typed = field.value.trim();
    return [...(typed ? match(rows.had, typed, { limit: rows.had.length }) : byName(rows.had)), null];
  }
  /** The best match; the last row where there is nothing else at all; -1 where the letters match nothing. */
  const usual = () => (items.length > 1 || !rows.had?.length ? 0 : -1);

  const drawn = (item: Item, index: number) => drawRow(from.id, item
    ? { kind: 'note', name: item.alias ?? item.row.title, ranges: item.ranges, under: item.alias ? item.row.title : undefined, place: from.place(item.row) }
    : { kind: 'make', name: from.last.words, ranges: [], place: '' }, index);

  /** The words above the list; '' where the rows say it all. */
  function state(): string {
    if (rows.state === 'failed') return from.words.failed(rows.why);
    if (rows.state === 'slow') return from.words.slow;
    if (!rows.had) return from.words.reading;
    if (!rows.had.length) return from.words.none;
    return items.length === 1 ? from.words.unmatched : '';
  }

  /** `stay`: nothing was typed, so the same row stays chosen. */
  function draw(stay = false) {
    const at = stay ? items[chosen()] : undefined;
    items = listed();
    list.replaceChildren(...items.map(drawn));
    const kept = at === undefined ? -1 : items.findIndex((item) => item?.row.id === at?.row.id);
    choose(kept === -1 ? usual() : kept);
    told.say(state(), { wrong: rows.state === 'failed' || rows.state === 'slow', failed: rows.state === 'failed' });
    readLater(() => (items.length ? t('{n} found', { n: items.length - 1 }) : ''));
  }

  function took() {
    if (shut) return;
    draw(true);
    if (!waits || !(rows.had || rows.state === 'failed')) return;
    waits = false;
    choose(chosen());
    const best = items[chosen()];
    if (best) pick(best);
  }

  function pick(item: Item) {
    close();
    hush(['Enter']);
    try {
      const begin = item ? from.pick(item.row) : from.last.run();
      if (begin) startTyped({ command: from.name, who: from.id, title: begin.title, start: (ahead) => begin.start(ahead), back });
    } catch (err) {
      failed(item?.row.id ?? 'the last row', from.name, err, from.id);
    }
  }

  list.addEventListener('click', (e) => {
    const el = (e.target as Element).closest('.palette-row');
    const item = el && e.detail < 2 ? items[[...list.querySelectorAll('.palette-row')].indexOf(el)] : undefined;
    if (item !== undefined) pick(item);
  });
  told.again.addEventListener('click', () => {
    rows.read();
    took();
  });
  hint([['↑ ↓', t('Move')], ['Enter', from.words.enter], ['Esc', t('Close')]]);
  rows.read().then(() => { if (!shut) looksAgain = setTimeout(() => { if (rows.state === 'known') rows.read(); }, LOOK_AGAIN); });

  return {
    typed() { waits = false; draw(); },
    size: () => items.length,
    why: () => (waits ? from.words.waiting : ''),
    enter(e: KeyboardEvent) {
      if (!plain(e)) return;
      if (!rows.had && rows.state !== 'failed') {
        waits = true;
        choose(-1);
        return;
      }
      const item = items[chosen()];
      if (item !== undefined) pick(item);
    },
    stops: () => [field, ...(told.again.checkVisibility() ? [told.again] : [])],
    gone() {
      shut = true;
      clearTimeout(looksAgain);
    },
  };
}

export const choosing = (from: Choosing): Opener => ({
  id: from.id, words: () => from.name,
  show: () => { openOver({ id: from.id, box: from.box, name: from.name, key: null, list: 'listbox' }, (frame) => chooser(from, frame)); },
});
