// The box a property's value is typed or picked in, and the tray of choices that opens under it.
// There is one of these: the properties block opens it for a field (note-properties.ts), and a
// table the librarian fills in opens it for the draft status in a row (status-cells.ts). It shows
// what it is given and keeps what is typed; what becomes of a word is for whoever opened it.
import { onPress } from '../../note-editor/press.ts';
import type { KnownProperties } from '../names/types.ts';
import { t } from '../say.ts';
import { offList, own, step, type Offer, type Row } from './property-rows.ts';

const TOUCHED = '(pointer: coarse)';

export function el<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className = '', ...inside: (Node | string)[]): HTMLElementTagNameMap[Tag] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  made.append(...inside);
  return made;
}

export function button(className: string, words: string, press: () => void): HTMLButtonElement {
  const made = el('button', className, words);
  made.type = 'button';
  onPress(made, press);
  return made;
}

/** A sign that is seen and not read out. */
export function sign(className: string, text: string): HTMLElement {
  const made = el('span', className, text);
  made.setAttribute('aria-hidden', 'true');
  return made;
}

// what is drawn as it was is not touched, or a page reader would say it again
export const setWords = (at: HTMLElement, words: string) => { if (at.textContent !== words) at.textContent = words; };
export const mark = (at: HTMLElement, name: string, value: string) => { if (at.getAttribute(name) !== value) at.setAttribute(name, value); };
export const hide = (at: HTMLElement, on: boolean) => { if (at.hidden !== on) at.hidden = on; };

export const texts = (row: Row) => row.values.map(({ text }) => text).join(', ');
/** What the box holds with nothing typed: the one value, or nothing where each is taken by itself. */
export const heldBy = (row: Row | null) => (row && !row.many ? texts(row) : '');

export interface Tray {
  input: HTMLInputElement;
  tray: HTMLElement;
  list: HTMLElement;
  note: HTMLElement;
  offers: Offer[];
  /** What is typed, null for nothing. */
  typed: string | null;
  /** What the property held as the typing began. */
  was: string;
  /** The row lit, -1 for none. */
  lit: number;
  /** Why what was typed was not taken. */
  refused: string;
  /** The box itself was pressed, to type in it. */
  pressed: boolean;
}

export interface TrayOptions {
  /** What its parts are called in the page, each by its own ending. */
  id: string;
  label: string;
  /** Where the keyboard goes back to once the box is gone, a selector (data-gone-to, palette/here.ts). */
  goneTo: string;
  /** What the box holds with nothing typed in it. */
  holds(): string;
  /** Something was typed, or taken out again. */
  typed(): void;
  pick(offer: Offer): void;
}

/** A press on these, but for the box itself, leaves the keyboard in the box. */
export function keepsKeyboard(part: HTMLElement, input: HTMLInputElement) {
  part.addEventListener('mousedown', (e) => { if (e.target !== input) e.preventDefault(); });
}

const picks = new WeakMap<Tray, TrayOptions['pick']>();

export function trayFor(o: TrayOptions): Tray {
  const input = el('input', 'hoard-prop-input');
  const list = el('ul', 'hoard-props-offers');
  const note = el('p', 'hoard-props-note');
  [input.id, list.id, note.id] = [`${o.id}-input`, `${o.id}-offers`, `${o.id}-note`];
  note.setAttribute('role', 'status');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', o.label);
  for (const [name, value] of Object.entries({
    role: 'combobox', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'done',
    'aria-autocomplete': 'list', 'aria-controls': list.id, 'aria-describedby': note.id,
  })) input.setAttribute(name, value);
  input.dataset['goneTo'] = o.goneTo;
  const made: Tray = { input, tray: el('div', 'hoard-props-tray', note, list), list, note, offers: [], typed: null, was: '', lit: -1, refused: '', pressed: false };
  input.addEventListener('pointerdown', () => { made.pressed = true; input.inputMode = ''; });
  input.addEventListener('input', () => {
    const holds = o.holds();
    if (made.typed === null) made.was = holds;
    // back to what the note holds is nothing typed, and the next Ctrl+Z is the note's
    Object.assign(made, { typed: input.value === holds ? null : input.value, lit: -1, refused: '' });
    o.typed();
  });
  keepsKeyboard(made.tray, input);
  picks.set(made, o.pick);
  return made;
}

/** Some words with letters of them underlined. */
function underlined(words: string, ranges: Offer['ranges']): (Node | string)[] {
  let at = 0;
  const out = ranges.flatMap(([from, to]) => {
    const piece = [words.slice(at, from), el('u', '', words.slice(from, to))];
    at = to;
    return piece;
  });
  return [...out, words.slice(at)];
}

/** What is said under the box. */
function noteOn({ typed, was, refused, offers }: Tray, row: Row | null, known: KnownProperties | null): string {
  if (refused || !row) return refused || (offers.length ? '' : t('Type a name, then press Enter.'));
  const word = (typed ?? '').trim();
  const now = texts(row);
  if (typed !== null && !row.many && now !== was) {
    return now ? t('The note now says “{value}”. Enter puts your word in its place.', { value: now }) : t('The note no longer has this property. Enter puts it back with your word.');
  }
  if (offList(word, own(known?.fixed, row.key))) return t('“{word}” is not on the list. Enter keeps it as you typed it.', { word });
  if (offers.length) return '';
  if (row.key === 'topics' && word) return t('No other note has that name. Enter keeps it, for a note you can write later.');
  return row.many ? t('Type one, then press Enter.') : t('Type a value, then press Enter.');
}

function drawOffers(at: Tray) {
  const { list, offers, input, lit } = at;
  const one = (i: number) => `${list.id.replace(/s$/, '')}-${i}`;
  const as = JSON.stringify(offers);
  if (list.dataset['as'] !== as) {
    list.dataset['as'] = as;
    list.replaceChildren(...offers.map((offer, i) => {
      // in one piece, or its underlined letters would be read out as words of their own
      const row = el('li', 'hoard-props-offer', el('span', '', ...underlined(offer.value, offer.ranges)));
      if (offer.detail) row.append(el('small', '', offer.detail));
      row.id = one(i);
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(offer.now));
      onPress(row, () => { picks.get(at)!(offer); });
      return row;
    }));
  }
  hide(list, !offers.length);
  mark(input, 'aria-expanded', String(offers.length > 0));
  [...list.children].forEach((row, i) => { row.classList.toggle('lit', i === lit); });
  if (lit === -1) input.removeAttribute('aria-activedescendant');
  else {
    mark(input, 'aria-activedescendant', one(lit));
    list.children[lit]!.scrollIntoView({ block: 'nearest' });
  }
}

/** The phone's shell gives each field its keys once that is in the page (pocket-bridge.js, applyKeyboardMode), so they are held down again after it has. */
function keepKeysDown(at: Tray) {
  const hold = () => { if (!at.pressed) at.input.inputMode = 'none'; };
  hold();
  queueMicrotask(hold);
}

/** Draws the box and its tray for a property as it now stands, null while a name is chosen. `waits`: it is only read. */
export function drawTray(at: Tray, row: Row | null, known: KnownProperties | null, offers: () => Offer[], waits = false) {
  const { input, note, tray } = at;
  const lit = at.offers[at.lit];
  // while the note waits the list stands as it was, for a press may be on its way to where it is
  if (!waits) at.offers = offers();
  // what is lit stays so wherever it now is, or Enter would write another
  at.lit = lit ? at.offers.findIndex((one) => one.value === lit.value && one.key === lit.key && one.href === lit.href) : -1;
  const holds = heldBy(row);
  if (at.typed === null && input.value !== holds) input.value = holds;
  input.readOnly = waits;
  // the list is what a finger wants first, and the keys on the screen would cover it: they come at a press on the box
  if (row && own(known?.fixed, row.key) && window.matchMedia(TOUCHED).matches) keepKeysDown(at);
  mark(input, 'aria-invalid', String(!!at.refused));
  drawOffers(at);
  mark(at.list, 'aria-disabled', String(waits));
  if (!waits) setWords(note, noteOn(at, row, known));
  hide(tray, !at.offers.length && !note.textContent);
}

/** The keyboard in the box, with all it holds selected, and the tray in sight. */
export function enterTray({ input, tray }: Tray, cell: HTMLElement) {
  input.focus({ preventScroll: true });
  input.select();
  tray.scrollIntoView({ block: 'nearest' });
  cell.scrollIntoView({ block: 'nearest' });
}

/** Whether a key moves to another row of the tray: up and down, and sideways once one is lit. */
export const walks = ({ lit }: Tray, key: string) => key === 'ArrowDown' || key === 'ArrowUp' || ((key === 'ArrowLeft' || key === 'ArrowRight') && lit !== -1);

/** Lights the row such a key goes to. */
export function light(at: Tray, way: string) {
  const { direction, gridTemplateColumns } = getComputedStyle(at.list);
  const flipped = way === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
  const sideways = way === 'ArrowLeft' || way === 'ArrowRight';
  at.lit = step(at.lit, sideways && direction === 'rtl' ? flipped : way, at.offers.length, gridTemplateColumns.split(' ').length);
}

/**
 * Answers when the keyboard goes from a field that is open. A press elsewhere takes it before that
 * press is done, and what was pressed would move from under the pointer as the field closes, so
 * that waits for the pointer to come up. The window itself losing the keyboard leaves it in the
 * box. Gives what to call once the field has closed.
 */
export function whenLeft(root: HTMLElement, isIn: (at: unknown) => boolean, leave: () => void): () => void {
  let [pressing, left] = [false, false];
  const lifted = () => {
    pressing = false;
    if (left) setTimeout(() => { if (left) leave(); });
  };
  window.addEventListener('mousedown', () => { pressing = true; }, true);
  window.addEventListener('mouseup', lifted, true);
  window.addEventListener('dragend', lifted, true);
  root.addEventListener('focusin', ({ target }) => { if (isIn(target)) left = false; });
  root.addEventListener('focusout', ({ target, relatedTarget }) => {
    if (isIn(relatedTarget) || !isIn(target) || document.activeElement === target) return;
    if (pressing) left = true;
    else leave();
  });
  return () => { left = false; };
}
