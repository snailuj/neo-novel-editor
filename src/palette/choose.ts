// Choosing one note of a few, a book's hub say, in a dialog as the command palette's (over.ts), with
// notes for rows.
//
//   it has         | letters         | Enter, a click      | Esc, outside, Close, | a dialog that
//                  |                 |                     | Ctrl+P               | comes up
//   notes, and the | the best one is | that note is chosen | nothing is chosen    | the same as Esc
//     row to make  | chosen          |                     |                      |
//   only that row  | the same        | a new one is asked  | the same             | the same
//                  |                 | for                 |                      |
import { t } from '../hoard/say.ts';
import { choicesFor, type Choice, type Chosen, type NoteChoice } from './choose-list.ts';
import { plain } from './keys.ts';
import { make as element } from './make.ts';
import { ask, hush, openOver, type Frame } from './over.ts';

/** The rows, in the dialog (over.ts). */
function chooseList({ field, list, chosen, choose, hint, readLater, close }: Frame, choice: NoteChoice, done: (chosen: Chosen | null) => void) {
  let shown: Choice[] = [];
  function draw() {
    shown = choicesFor(choice, field.value);
    const group = element('div', 'palette-group', '', { role: 'rowgroup', 'aria-label': choice.name });
    group.append(...shown.map((one, index) => {
      const el = element('div', 'palette-row', '', { id: `palette-row-${index}`, 'data-id': one.id ?? 'make', role: 'row', 'aria-selected': 'false' });
      const words = element('span', 'palette-words', '', { role: 'gridcell' });
      let at = 0;
      for (const [from, to] of one.ranges) {
        words.append(one.words.slice(at, from), element('b', '', one.words.slice(from, to)));
        at = to;
      }
      words.append(one.words.slice(at));
      el.append(words, ...(one.place ? [' ', element('span', 'palette-place', one.place, { role: 'gridcell' })] : []));
      return el;
    }));
    const some = shown.length > 1;
    const none = field.value.trim() ? t('No note here has those letters. Try fewer.') : t('There is no note to choose yet.');
    list.replaceChildren(...(some ? [] : [element('p', 'palette-none', none)]), group);
    choose(0);
    readLater(() => (some ? t('{n} found', { n: shown.length - 1 }) : none));
  }
  function pick(one: Choice | undefined) {
    if (!one) return;
    done({ id: one.id });
    close();
    hush(['Enter']);
  }
  list.addEventListener('click', (e) => {
    const el = (e.target as Element).closest('.palette-row');
    if (el && e.detail < 2) pick(shown[[...list.querySelectorAll('.palette-row')].indexOf(el)]);
  });
  hint([['↑ ↓', t('Move')], ['Enter', t('Choose')], ['Esc', t('Close')]]);
  return {
    typed: draw,
    size: () => shown.length,
    enter(e: KeyboardEvent) { if (plain(e)) pick(shown[chosen()]); },
    gone: () => { done(null); }, // of two answers the first counts
  };
}

/** Asks the writer for one note of a few, or for a new one; null where they leave it, or a dialog has their answer first. */
export const chooseNote = (choice: NoteChoice): Promise<Chosen | null> => new Promise((resolve) => {
  let up = false;
  ask({
    id: 'choose', words: () => choice.name,
    show() {
      openOver({ id: 'palette', box: 'command-palette', name: choice.name, key: null, list: 'grid' }, (frame) => chooseList(frame, choice, resolve));
      up = true;
    },
  });
  if (!up) resolve(null);
});
