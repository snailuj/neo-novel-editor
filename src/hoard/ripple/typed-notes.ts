// The notes that have suggestions typed in their text, each with how many, at the foot of
// the Ripple section: one opens in the page column at its first suggestion, where its cards
// are (marks/typed-cards.ts). Nothing is shown when no note has any.
import type { TypedNote } from '../pages/typed.ts';

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
};
const button = (className: string) => {
  const b = el('button', className);
  b.type = 'button';
  return b;
};
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export function startTypedNotes(neo: Pick<NeoApiV4, 'invoke'>, o: {
  /** A note opened in the page column at its first typed suggestion. */
  open: (id: string) => Promise<void>;
  /** The list was drawn. */
  drawn: () => void;
}) {
  const element = el('div', 'hoard-typed-notes');
  element.hidden = true;
  const head = el('div', 'hoard-typed-notes-head');
  const heading = el('h4', 'hoard-ripple-group');
  const refresh = button('hoard-typed-refresh');
  refresh.textContent = 'Refresh';
  refresh.setAttribute('aria-label', 'Refresh the notes with suggestions');
  head.append(heading, refresh);
  const alert = el('p', 'hoard-typed-problem');
  alert.setAttribute('role', 'alert');
  const list = el('ul', 'hoard-search-list');
  element.append(head, alert, list);

  const row = ({ id, title, count }: TypedNote) => {
    const folder = id.split('/').slice(0, -1).join(' / ');
    const go = button('hoard-typed-note');
    go.dataset['page'] = id; // the row of the note shown, for the Notes screen (notes-sections.ts)
    go.setAttribute('aria-label', `${title}, ${plural(count, 'suggestion')}, in ${folder}`);
    const words = el('span', 'hoard-typed-note-title', title);
    words.append(el('span', 'hoard-search-where', folder));
    go.append(words, el('span', 'hoard-typed-note-count', String(count)));
    go.addEventListener('click', () => {
      o.open(id).catch((err: unknown) => { alert.textContent = `${title} did not open: ${message(err)}. Choose it again.`; });
    });
    const li = el('li');
    li.append(go);
    return li;
  };

  // a list asked for later stands over one still being read
  let asked = 0;
  const draw = async (): Promise<void> => {
    const mine = ++asked;
    refresh.setAttribute('aria-disabled', 'true');
    let notes: TypedNote[] | null = null;
    let why = '';
    try {
      notes = await neo.invoke('pages.typed') as TypedNote[];
    } catch (err) {
      console.warn('hoard: ripple: the notes with typed suggestions did not list', err);
      why = `The notes with suggestions could not be read: ${message(err)}. Choose Refresh to try again.`;
    }
    if (mine !== asked) return;
    refresh.setAttribute('aria-disabled', 'false');
    alert.textContent = why;
    if (notes) {
      heading.textContent = `${plural(notes.reduce((n, note) => n + note.count, 0), 'suggestion')} in the text of ${plural(notes.length, 'note')}`;
      list.replaceChildren(...notes.map(row));
    }
    element.hidden = !why && !list.childElementCount;
    o.drawn();
  };
  refresh.addEventListener('click', () => { if (refresh.getAttribute('aria-disabled') !== 'true') draw(); });

  return { element, draw };
}
