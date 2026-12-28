// Choosing a book's hub: a list like "Go to a note or book" (go-to.ts), which draws its rows, over the
// page the same way (over.ts). What it lists, and in what order, is choose-list.ts.
//
//   it has         | letters         | Enter, a click      | Shift+Enter     | Esc, outside, Close, Ctrl+O or
//                  |                 |                     |                 | Ctrl+P, a dialog that comes up
//   notes, and the | the best one is | that note is chosen | a new one is    | nothing is chosen
//     row to make  | chosen          |                     | asked for, from |
//     one          |                 |                     | any row         |
//   only that row, | the same        | a new one is asked  | the same        | the same
//     and says why |                 | for                 |                 |
import { t } from '../hoard/say.ts';
import { withKeys } from './commands.ts';
import { choicesFor, type NoteChoice } from './choose-list.ts';
import type { Item } from './go-list.ts';
import { drawItem } from './go-to.ts';
import { plain } from './keys.ts';
import { make } from './make.ts';
import { ask, hush, openOver, type Frame } from './over.ts';
import { MAC } from './sources.ts';

/** What was chosen: a note, or `null` in its place for one to be made. */
export interface Chosen { id: string | null }

const ID = 'choose';

function chooseList({ field, list, chosen, choose, hint, readLater, close }: Frame, choice: NoteChoice, answer: (chosen: Chosen | null) => void) {
  let items: Item[] = [];
  const tell = make('div', 'go-tell');
  const told = make('p', '', '', { role: 'status' });
  tell.append(told);
  list.before(tell);

  function draw() {
    items = choicesFor(choice, field.value);
    const group = make('div', 'palette-group', '', { role: 'group', 'aria-label': choice.name });
    group.append(...items.map((item, index) => drawItem(item, index, ID)));
    list.replaceChildren(group);
    choose(0);
    const none = field.value.trim() ? t('No note here has those letters. Try fewer, or make a new hub.') : t('There are no notes in Projects yet. Make a new hub.');
    const text = items.length > 1 ? '' : none;
    tell.hidden = !text;
    if (told.textContent !== text) told.textContent = text;
    readLater(() => t('{n} found', { n: items.length - 1 }));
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
  hint([['↑ ↓', t('Move')], ['Enter', t('Choose')], [withKeys('Shift+Enter', MAC), t('Make a new hub')], ['Esc', t('Close')]]);
  return {
    typed: draw,
    size: () => items.length,
    enter(e: KeyboardEvent) {
      if (plain(e)) pick(items[chosen()]);
      else if (e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) pick(items.at(-1));
    },
    gone: () => { answer(null); },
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
