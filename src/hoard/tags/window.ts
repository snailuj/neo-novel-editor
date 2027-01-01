// The Tags section of the Notes screen: every tag the notes have, with the number of notes that have
// it, by name or by number. A press shows those notes in Search. The rows are the library's to count
// (names/tags.ts), by the folding a search compares with, so the number is what the press shows.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
//   It has          | what is there           | a read answers    | a read fails | 3 s pass (1)| Try again
//   nothing yet     | "Reading your tags…"    | Rows or No tags   | Not read     | Slow        | -
//   Rows            | those the filter leaves,| the rows, as they | Not read     | Slow        | -
//                   |   or that it leaves none|   are now         |              |             |
//   No tags         | how to add one          | Rows, if any      | Not read     | Slow        | -
//   Not read        | why, Try again, and any | Rows or No tags   | the same     | Slow        | reads, and says so; a second
//                   |   rows it had           |                   |              |             |   press adds nothing
//   Slow (2)        | that it is, Try again,  | Rows or No tags   | Not read     | the same    | reads anew, as the one out
//                   |   and any rows          |                   |              |             |   may never answer
//
//   A row pressed shows its notes in Search in every state that has rows; pressed again it does so
//   again. The filter and the way of sorting stand in every state, and start the list at its top.
//   Nothing here changes a note, so there is nothing to undo.
//   It is read when it is chosen, and in sight as NEO's window or the list's side is come back to and
//   as a note is saved. It has no timer.
//   Drawn again: while a pointer or a key is down on a row nothing moves, and it is drawn once that is
//   let go; the first row in sight stays where it is, unless the list is at its top; the tag that has
//   the keyboard keeps it, or the row that took its place has it.
//   (1) ten for a read that was not asked for, as the rows are still what was last known.
//   (2) looked at again it reads anew too, for the one out may never answer; otherwise a look waits for that.
import { dropRest } from '../../note-editor/press.ts';
import { bringBack } from '../keep-place.ts';
import type { TagUse } from '../names/types.ts';
import { pressHold } from '../press-hold.ts';
import { count, t, why } from '../say.ts';
import { needleOf } from '../search/query.ts';
import { sayingWhenSlow } from '../slow.ts';
import { sharedReads } from '../wiki/tree.ts';

/** Kept on the device: 'count' for the most used first. */
const SORT = 'hoard-tags-sort';

/** A read that the writer did not ask for is told to be slow after this long, and no sooner. */
const QUIET_MS = 10_000;
/** What is left at the least for the rows under what stands over them: two, or one with its name in full. */
const ROWS_ROOM = 100;

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = ''): HTMLElementTagNameMap[K] => Object.assign(document.createElement(tag), { className, textContent: text });
const say = (line: HTMLElement, words: string) => { if (line.textContent !== words) line.textContent = words; };

/** What is kept on the device, read or written; null where storage is off, and the order lasts until NEO closes. */
function stored<T>(use: () => T): T | null {
  try {
    return use();
  } catch (err) {
    console.warn('hoard: tags: how the list is sorted is kept only until NEO closes', err);
    return null;
  }
}

/** A tag, with its name as a search compares it, which no other tag has. */
type Tag = TagUse & { key: string };
const { compare } = new Intl.Collator(undefined, { numeric: true });
const BY: Record<string, (a: Tag, b: Tag) => number> = {
  name: (a, b) => compare(a.value, b.value),
  count: (a, b) => b.count - a.count || compare(a.value, b.value),
};

export function startTags(neo: Pick<NeoApiV4, 'addPane' | 'invoke'>, { open }: { open(tag: string): void }) {
  const { element } = neo.addPane({ id: 'tags', title: t('Tags'), side: true });
  element.classList.add('hoard-tags');
  // each label holds its field, so all of its row is the field's
  const labelled = (name: string, words: string, field: HTMLElement) => {
    const label = el('label', name);
    label.append(el('span', '', words), field);
    return label;
  };
  const filter = Object.assign(el('input', 'hoard-tags-field'), { type: 'search', autocomplete: 'off' as const, spellcheck: false });
  const status = el('p', 'hoard-status');
  status.setAttribute('role', 'status');
  const alert = el('p', 'hoard-alert');
  alert.setAttribute('role', 'alert');
  const again = Object.assign(el('button', 'hoard-again', t('Try again')), { type: 'button' as const });
  // in sight however far down the list the writer is
  const top = el('div', 'hoard-tags-top');
  top.append(labelled('hoard-tags-filter', t('Filter'), filter), status, alert, again);
  const sort = el('select', 'hoard-tags-sort');
  for (const [value, text] of [['name', t('By name')], ['count', t('By number of notes')]] as const) sort.append(Object.assign(el('option', '', text), { value }));
  sort.value = stored(() => localStorage.getItem(SORT)) === 'count' ? 'count' : 'name';
  const list = el('ul', 'hoard-tags-list');
  list.setAttribute('aria-label', t('Tags'));
  element.append(top, labelled('hoard-tags-order', t('Sort'), sort), list);

  let tags: Tag[] | null = null;
  let problem = '';
  let waits: '' | 'reading' | 'slow' = '';
  /** Try again was pressed, and nothing has come of it yet. */
  let byHand = false;
  /** The read that is out has been so for long, and may never answer. */
  let late = false;
  let rows: Tag[] = [];
  let drawn = '';
  /** The tag whose row Tab stops at. */
  let active = '';
  let due = false;

  // Try again too: as it goes, the rows come up under the pointer
  const press = pressHold({ pointer: [list, again], keys: [list], letGo: () => { if (due) draw(); } });

  const scroller = () => element.closest('#notes-section');
  const buttons = () => [...list.querySelectorAll('button')];
  const setActive = (key: string) => {
    active = key;
    for (const b of buttons()) b.tabIndex = b.dataset['tag'] === key ? 0 : -1;
  };
  /** The keyboard, for what has gone from under it. */
  const settleOn = () => { (buttons().find((b) => b.tabIndex === 0) ?? filter).focus({ preventScroll: true }); };

  const rowOf = ({ value, count: n, key }: Tag) => {
    const b = Object.assign(el('button', 'hoard-tags-row'), { type: 'button' as const });
    b.dataset['tag'] = key;
    b.setAttribute('aria-label', t('{name}, {n} notes', { name: value, n }));
    b.append(Object.assign(el('span', 'hoard-tags-name', value), { title: value }), el('span', 'hoard-tags-count', count(n)));
    const li = el('li', '');
    li.append(b);
    return li;
  };

  /** Where each row is, from the first under the filter; none at the top of the list, which stays its top. */
  const places = () => {
    if (!scroller()?.scrollTop) return [];
    const edge = top.getBoundingClientRect().bottom;
    return buttons().map((b) => ({ key: b.dataset['tag'], at: b.getBoundingClientRect().top })).filter(({ at }) => at >= edge);
  };

  const drawRows = () => {
    const wanted = needleOf(filter.value);
    rows = (tags ?? []).filter(({ key }) => key.includes(wanted)).sort(BY[sort.value]);
    const next = JSON.stringify(rows);
    if (next === drawn) return;
    drawn = next;
    const had = buttons().indexOf(document.activeElement as HTMLButtonElement);
    const were = places();
    list.replaceChildren(...rows.map(rowOf));
    const now = new Map(buttons().map((b) => [b.dataset['tag'], b]));
    setActive(now.has(active) ? active : rows[Math.min(Math.max(had, 0), rows.length - 1)]?.key ?? '');
    const stays = were.find(({ key }) => now.has(key));
    if (stays) bringBack(scroller()!, now.get(stays.key)!.getBoundingClientRect().top, stays.at);
    if (had >= 0) settleOn();
  };

  const words = () => {
    if (waits) return waits === 'slow' ? t('This is taking a while.') : t('Reading your tags…');
    if (!tags || rows.length) return '';
    return tags.length ? t('No tag holds “{words}”. Clear the filter to see every tag.', { words: filter.value.trim() })
      : t('No tags yet. Add a tag in a note\'s properties, and it shows here.');
  };
  const draw = () => {
    due = press.held;
    if (due) return;
    drawRows();
    say(status, words());
    say(alert, problem);
    const offered = !!problem || waits === 'slow' || byHand;
    if (!offered && document.activeElement === again) settleOn();
    again.hidden = !offered;
    again.setAttribute('aria-disabled', String(byHand && waits === 'reading'));
  };

  // ---- reading ----
  let asked = 0;
  const reads = sharedReads(async () => {
    const mine = ++asked;
    late = false;
    if (!tags && !problem && !waits) waits = 'reading';
    draw();
    try {
      const answer = await sayingWhenSlow(neo.invoke('pages.tags'), () => {
        if (mine !== asked) return;
        late = true;
        waits = 'slow';
        problem = '';
        draw();
      }, waits ? undefined : QUIET_MS) as TagUse[];
      if (mine !== asked) return;
      tags = answer.map((tag) => ({ ...tag, key: needleOf(tag.value) }));
      problem = '';
    } catch (err) {
      if (mine !== asked) return;
      problem = t('Your tags could not be read: {why}.', { why: why(err) });
      console.warn('hoard: tags: the tags did not read', err);
    }
    waits = '';
    byHand = false;
    draw();
  });
  again.addEventListener('click', () => {
    dropRest({ dom: again }); // the rows come up where it was, and the rest of a press would open one
    if (byHand && waits === 'reading') return;
    byHand = true;
    waits = 'reading';
    problem = '';
    reads.again();
  });
  // a read that is out may have looked at the disk before what changed, and no timer would put that right
  const read = () => (late ? reads.again() : reads.fresh());
  const look = () => { if (element.checkVisibility({ visibilityProperty: true })) read(); };
  window.addEventListener('focus', look);
  // a phone's list side turned back to
  const view = document.getElementById('notes-view');
  if (view) new MutationObserver(look).observe(view, { attributes: true, attributeFilter: ['data-side'] });

  // ---- what is pressed ----
  const fromTop = () => {
    const at = scroller();
    if (at) at.scrollTop = 0;
    draw();
  };
  filter.addEventListener('input', fromTop);
  sort.addEventListener('change', () => { stored(() => { localStorage.setItem(SORT, sort.value); }); fromTop(); });
  list.addEventListener('focusin', ({ target }) => { setActive((target as HTMLElement).dataset['tag']!); });
  list.addEventListener('click', ({ target }) => {
    const key = (target as Element).closest('button')?.dataset['tag'];
    const tag = rows.find((row) => row.key === key);
    if (tag) open(tag.value);
  });
  element.addEventListener('keydown', (e) => {
    if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const all = buttons();
    const at = all.indexOf(e.target as HTMLButtonElement);
    const ways: Record<string, HTMLElement | undefined> = at < 0 ? { ArrowDown: e.target === filter ? all[0] : undefined }
      : { ArrowDown: all[at + 1], ArrowUp: all[at - 1] ?? filter, Home: all[0], End: all.at(-1) };
    const to = ways[e.key];
    if (!to) return;
    e.preventDefault();
    to.focus();
  });
  draw();

  // A row the keyboard comes to, or has, is clear of what stands over the rows, however much that says.
  // Where that would leave too little room for the rows, its own top, the filter, is scrolled away.
  let over = 0;
  const stand = new ResizeObserver(() => {
    if (!top.offsetHeight) return; // out of sight
    const away = Math.max(0, top.offsetHeight + ROWS_ROOM - (scroller()?.clientHeight ?? Infinity));
    const more = top.offsetHeight - away - over;
    over += more;
    top.style.insetBlockStart = `${-away}px`;
    list.style.setProperty('--hoard-tags-top', `${over}px`);
    // the browser first scrolls the rows back to where they were, under what has come over them
    requestAnimationFrame(() => {
      const at = buttons().find((b) => b === document.activeElement);
      const under = top.getBoundingClientRect().bottom - (at?.getBoundingClientRect().top ?? Infinity);
      if (under > 0 && under <= more * top.currentCSSZoom) at!.scrollIntoView({ block: 'nearest' });
    });
  });
  stand.observe(top);
  const place = document.getElementById('notes-section');
  if (place) stand.observe(place);

  /** `saved`: a note was saved, whose tags may have changed. */
  return { read, saved: look };
}
