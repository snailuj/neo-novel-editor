// Choosing one note of a few, or a new one: a book's hub (hoard/book/choose-hub.ts), a template
// (hoard/wiki/templates.ts). A list like "Go to a note or book" (go-to.ts), which draws its rows, over
// the page the same way (over.ts). What it lists, and in what order, is choose-list.ts.
//
//   it has         | letters         | Enter, a click      | Shift+Enter     | Esc, outside, Close, Ctrl+O or
//                  |                 |                     |                 | Ctrl+P, a dialog that comes up
//   notes, and the | the best one is | that note is chosen | a new one is    | nothing is chosen
//     row to make  | chosen          |                     | asked for, from |
//     one          |                 |                     | any row         |
//   only that row, | the same        | a new one is asked  | the same        | the same
//     and says why |                 | for (1)             |                 |
//   nothing yet:   | are kept        | Enter waits, and    | nothing         | the same
//     it is read   |                 | says so (2)         |                 |
//   did not load   | are kept        | nothing, but for    | nothing         | the same
//                  |                 | "Try again"         |                 |
//
//   The last two are of a list that is read once it is up. It is asked for once more a second after it
//   is first read, for the names answer from memory and then look at the disk; the same row stays chosen.
//
//   (1) where letters that fit no note may be a slip (`misses`), Enter does nothing there: the row takes a
//       press, or the arrows and Enter.
//   (2) letters typed after it, a failure and Esc all let go of it. It takes the best match, never the
//       row that makes one.
import type { NameRow } from '../hoard/names/types.ts';
import { t } from '../hoard/say.ts';
import { withKeys } from './commands.ts';
import { choicesFor, type NoteChoice } from './choose-list.ts';
import type { Item } from './go-list.ts';
import { drawItem } from './go-to.ts';
import { plain } from './keys.ts';
import { asked, telling, type Asked } from './listing.ts';
import { make } from './make.ts';
import { ask, hush, openOver, type Frame } from './over.ts';
import { MAC } from './sources.ts';

/** What was chosen: a note, or `null` in its place for one to be made. */
export interface Chosen { id: string | null }

const ID = 'choose';
const LOOK_AGAIN = 1000;

/** The words above the list; '' where the rows say it all. */
function stateWords({ rows, words }: NoteChoice, read: Asked<readonly NameRow[]>, typed: boolean, found: number): string {
  if ('read' in rows) {
    if (read.state === 'failed') return rows.failed(read.why);
    if (read.state === 'slow') return rows.slow;
    if (!read.had) return rows.reading;
  }
  if (found) return '';
  return typed ? words.unmatched : words.none;
}

function chooseList({ field, list, chosen, choose, hint, readLater, close }: Frame, choice: NoteChoice, answer: (chosen: Chosen | null) => void) {
  const { rows: from, words } = choice;
  let items: Item[] = [];
  let waits = false;
  let shut = false;
  let looksAgain: ReturnType<typeof setTimeout> | undefined;
  const rows = asked<readonly NameRow[]>(ID, 'list', () => took(), async () => ('read' in from ? from.read() : from));
  if (!('read' in from)) [rows.had, rows.state] = [from, 'known'];
  const told = telling(list, field);

  /** `stay`: nothing was typed, so the same row stays chosen. */
  function draw(stay = false) {
    const at = stay ? items[chosen()]?.id : undefined;
    items = rows.had ? choicesFor({ ...choice, rows: rows.had }, field.value) : [];
    const group = make('div', 'palette-group', '', { role: 'group', 'aria-label': choice.name });
    group.append(...items.map((item, index) => drawItem(item, index, ID)));
    list.replaceChildren(...(items.length ? [group] : []));
    const isMiss = choice.misses === 'nothing' && items.length === 1 && !!rows.had?.length;
    const kept = at === undefined ? -1 : items.findIndex(({ id }) => id === at);
    choose(kept >= 0 ? kept : isMiss ? -1 : 0);
    const isWrong = rows.state === 'failed' || rows.state === 'slow';
    told.say(stateWords(choice, rows, !!field.value.trim(), items.length - 1), { wrong: isWrong, failed: rows.state === 'failed' });
    readLater(() => (items.length ? t('{n} found', { n: items.length - 1 }) : ''));
  }

  function took() {
    if (shut) return;
    draw(true);
    if (!waits || !(rows.had || rows.state === 'failed')) return;
    waits = false;
    choose(chosen());
    const best = items[chosen()];
    if (best?.kind !== 'make') pick(best);
  }

  function pick(item: Item | undefined) {
    if (!item) return;
    answer({ id: item.kind === 'make' ? null : item.id }); // the first answer counts, and closing gives one too
    close();
    hush(['Enter']);
  }

  list.addEventListener('click', (e) => {
    const el = (e.target as Element).closest('.palette-row');
    if (el && e.detail < 2) pick(items[[...list.querySelectorAll('.palette-row')].indexOf(el)]);
  });
  told.again.addEventListener('click', () => {
    rows.read();
    took();
  });
  hint([['↑ ↓', t('Move')], ['Enter', words.enter], [withKeys('Shift+Enter', MAC), words.make], ['Esc', t('Close')]]);
  if ('read' in from) rows.read().then(() => { if (!shut) looksAgain = setTimeout(() => { if (rows.state === 'known') rows.read(); }, LOOK_AGAIN); });
  return {
    typed() { waits = false; draw(); },
    size: () => items.length,
    why: () => (waits && 'read' in from ? from.waiting : ''),
    enter(e: KeyboardEvent) {
      if (plain(e) && !rows.had && rows.state !== 'failed') {
        waits = true;
        choose(-1);
      } else if (plain(e)) pick(items[chosen()]);
      else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) pick(items.at(-1));
    },
    stops: () => [field, ...(told.again.checkVisibility() ? [told.again] : [])],
    gone() {
      shut = true;
      clearTimeout(looksAgain);
      answer(null);
    },
  };
}

/** Asks the writer for one of the notes, or for a new one; null where they leave it, or a dialog has their answer first. */
export const chooseNote = (choice: NoteChoice): Promise<Chosen | null> => new Promise((resolve) => {
  let up = false;
  ask({
    id: ID, words: () => choice.name,
    show() {
      openOver({ id: ID, box: 'choose-note', name: choice.name, key: null, list: 'listbox' }, (frame) => chooseList(frame, choice, resolve));
      up = true;
    },
  });
  if (!up) resolve(null);
});
