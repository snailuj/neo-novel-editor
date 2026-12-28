// The property names and values under the Search field, as offers.ts works them out, and the keys
// and presses that take one.
//
// ---- State machine (ui-state-design) ------------------------------------------------------
//   event               words, no list        a list, no row lit      a list, a row lit
//   a sign typed        a list, if anything   offered again           the same row stays lit
//                       begins so                                     while it is offered
//   letters typed       at a pause, a hint of the same, or closed     the same
//                       a name they begin
//   Down, Up            the first result, as  the first row, or the   the next or the one before;
//                       before                last                    past the ends none
//   Enter               opens the first       the same, and closes    takes the row
//                       result, as before
//   Tab                 moves on, to a hint   moves on, and closes    takes the row
//                       if there is one
//   Esc                 as before             closes, and no more     the same
//   a row pressed       -                     takes it                takes it
//   a hint pressed      the name is put in    -                       -
//   By property         names, for a filter   closes                  closes
//                       beside the words
//   the caret moves     a hint goes           offered for where it    the same
//                                             now is, or closed
//   focus leaves        a hint stays          closes                  closes
//   the lists are read  stays as it is        offered again           the same row stays lit
//   This Book, or text  no hint; on This Book closes                  closes
//     put in by NEO     the button goes too
//   an input method     left alone until its word is done
//
// A name taken leads to the list of its values; a value taken closes the list, and the search runs
// as after typing. The caret stays in the field, and Ctrl+Z takes out what was put in, as it does
// typing. Enter or a press again does what it does where the first one led: a second Enter opens the
// first result. The rest of a double click goes nowhere. Rules:
// - Words-Keep-Their-Keys: plain letters open no list, so typing words, Enter and Down are as they
//   were. A hint is a button of its own beside the field, reached by Tab, and takes no key;
// - No-Row-Is-Lit-By-Itself: only an arrow lights one, so a list never turns Enter to its own use;
// - Closed-Stays-Closed: an answer that comes late opens nothing the writer closed or left;
// - Search-Needs-No-Lists: where the lists cannot be read the search goes on without them. That is
//   logged, and said only to a writer who asked by the button. They are read at the first letter
//   after the keyboard comes to the field, for a note may have changed since, and where that fails
//   once more for each word begun.
import type { EditorView } from '@codemirror/view';
import { dropRest, onPress } from '../../note-editor/press.ts';
import type { KnownProperties } from '../names/types.ts';
import { step } from '../wiki/property-rows.ts';
import { asksFor, emptyPiece, hintsFor, knownFrom, offersFor, pieceAt, ROWS, spotFor, wantsValue, type Known, type Offer, type Piece } from './offers.ts';

export interface OffersOptions {
  form: HTMLElement;
  field: HTMLInputElement;
  /** What the library's notes may carry, and do. */
  known(): Promise<KnownProperties>;
  /** How long typing rests before a hint is shown, in milliseconds. */
  pause: number;
  /** A value is no longer waited for (waits), so what is typed is to be searched for as it stands. */
  settled(): void;
}

/** How long the lists may take before a writer who asked for them is told they are not there. */
const SLOW = 5000;

function el<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, ...inside: (Node | string)[]): HTMLElementTagNameMap[Tag] {
  const made = document.createElement(tag);
  made.className = className;
  made.append(...inside);
  return made;
}

function button(className: string, words: string, press: () => void): HTMLButtonElement {
  const made = el('button', className, words);
  made.type = 'button';
  onPress(made, press);
  return made;
}

/** An offer's words with the letters that were typed underlined. */
function marked({ text, letters }: Offer): (Node | string)[] {
  if (!letters) return [text];
  const [from, to] = letters;
  return [text.slice(0, from), el('u', '', text.slice(from, to)), text.slice(to)];
}

export function searchOffers({ form, field, known: read, pause, settled }: OffersOptions) {
  let known: Known | null = null;
  /** The filter at the caret when it was last looked at. */
  let piece: Piece | null = null;
  let rows: Offer[] = [];
  let hints: Offer[] = [];
  let lit = -1;
  /** The writer is typing or has asked, and has not since closed the list or left. */
  let live = false;
  /** Names were asked for by the button, so letters need no sign. */
  let asked = false;
  /** Whether filters are read where the search looks. */
  let reads = true;
  /** The text and the caret as last looked at. */
  let seen = '';
  // the lists read since the keyboard came, a request that is out, and the word one was last made for
  let [fresh, pending, turn] = [false, false, 0];
  let tried: number | null = null;
  let rest: ReturnType<typeof setTimeout> | undefined;
  let fitting: ResizeObserver | undefined;
  /** An input method is making a word. */
  let composing = false;

  const lead = el('span', '', 'Search by');
  const names = el('div', 'hoard-search-hints');
  names.setAttribute('role', 'group');
  names.setAttribute('aria-label', lead.textContent!);
  const ask = button('hoard-search-property', 'By property', () => { pressed(); });
  ask.append(el('span', 'hoard-search-down', '▾'));
  ask.lastElementChild!.setAttribute('aria-hidden', 'true');
  const list = el('ul', 'hoard-search-offers');
  list.id = 'hoard-search-offers';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Properties');
  const note = el('p', 'hoard-search-note');
  const tray = el('div', 'hoard-search-tray', list, note);
  for (const [name, value] of Object.entries({ role: 'combobox', 'aria-autocomplete': 'list', 'aria-controls': list.id, 'aria-expanded': 'false' })) field.setAttribute(name, value);
  ask.setAttribute('aria-controls', list.id);
  field.after(names, ask);
  form.append(tray);
  // a press on any of them leaves the keyboard, and what a phone shows of it, where it is
  for (const part of [names, ask, tray]) part.addEventListener('mousedown', (e) => { e.preventDefault(); });

  const isOpen = () => !tray.hidden;
  const waits = () => isOpen() && piece?.value === '';
  /** Whether a value was waited for when last drawn. */
  let waited = false;
  const at = () => `${field.selectionStart} ${field.selectionEnd} ${field.value}`;

  // ---- drawing ------------------------------------------------------------------------

  /** What is said under the rows, or in place of them. */
  function said(): [string, 'alert' | 'status'] {
    if (rows.length) return [rows.length > ROWS ? 'Type more letters to narrow these.' : '', 'status'];
    if (known) return [piece && wantsValue(piece, known) ? `Type a value for ${piece.name}.` : asked && !piece?.text ? 'Your notes have no properties yet. Add one to a note, and you can search by it.' : '', 'status'];
    if (!asked) return ['', 'status'];
    return pending ? ['Looking up the properties of your notes…', 'status']
      : ['The properties of your notes did not load. Press By property to try again, or type one, such as draft_status:revising.', 'alert'];
  }

  function drawRows() {
    const as = JSON.stringify(rows);
    if (list.dataset['as'] !== as) {
      list.dataset['as'] = as;
      list.replaceChildren(...rows.slice(0, ROWS).map((offer, i) => {
        const row = el('li', 'hoard-search-offer', el('span', '', ...marked(offer)));
        if (offer.detail) row.append(el('small', '', offer.detail));
        row.id = `hoard-search-offer-${i}`;
        row.setAttribute('role', 'option');
        onPress(row, () => { take(offer); });
        return row;
      }));
    }
    [...list.children].forEach((row, i) => { row.setAttribute('aria-selected', String(i === lit)); });
    if (lit === -1) field.removeAttribute('aria-activedescendant');
    else {
      field.setAttribute('aria-activedescendant', `hoard-search-offer-${lit}`);
      list.children[lit]!.scrollIntoView({ block: 'nearest' });
    }
  }

  function draw() {
    const [words, role] = live ? said() : ['', 'status'];
    const was = isOpen();
    drawRows();
    if (note.getAttribute('role') !== role) note.setAttribute('role', role);
    if (note.textContent !== words) note.textContent = words;
    list.hidden = !rows.length;
    tray.hidden = !rows.length && !words;
    field.setAttribute('aria-expanded', String(rows.length > 0));
    ask.setAttribute('aria-expanded', String(isOpen()));
    if (isOpen() !== was) fitWhileOpen();
    // whatever ended the wait, be it no letter at all, what stands is searched for
    const over = waited && !waits();
    waited = waits();
    if (over) settled();
  }

  /** Keeps the list to what its pane has room for under the field, and both in view, as either changes: a phone's keyboard takes from the pane. */
  function fitWhileOpen() {
    fitting?.disconnect();
    const pane = isOpen() && form.closest('#side-pane, #notes-section');
    if (!pane) return;
    fitting = new ResizeObserver(() => {
      tray.style.setProperty('--room', `${pane.clientHeight - tray.offsetTop + field.offsetTop - 8}px`);
      for (const part of [tray, field]) part.scrollIntoView({ block: 'nearest' });
    });
    for (const part of [pane, tray]) fitting.observe(part);
  }

  /** The names that letters begin, shown at a pause and changed at once where some show already. */
  function hint(offers: Offer[]) {
    clearTimeout(rest);
    hints = offers;
    const show = () => {
      names.hidden = !hints.length;
      names.replaceChildren(lead, ...hints.map((offer) => button('hoard-search-hint', `${offer.text}:`, () => { take(offer); })));
    };
    if (hints.length && names.hidden) rest = setTimeout(show, pause);
    else show();
  }

  // ---- what is offered ----------------------------------------------------------------

  /** The filter that the caret is in, or that can begin there for a writer who asked. */
  function pieceHere(): Piece | null {
    const [from, to] = [field.selectionStart!, field.selectionEnd!];
    if (!reads || from !== to) return null;
    return pieceAt(field.value, from) ?? (asked ? emptyPiece(field.value, from) : null);
  }

  /** Rows in place of those there are. What is lit stays so wherever it now is, or Enter would take another. */
  function offer(offers: Offer[]) {
    const was = rows[lit];
    rows = offers;
    lit = was ? rows.slice(0, ROWS).findIndex(({ words }) => words === was.words) : -1;
  }

  /** The offers for the text and the caret as they are, while the writer is at them. */
  function refresh() {
    if (!live) return;
    seen = at();
    piece = pieceHere();
    const open = !!piece && (asked || asksFor(piece));
    offer(piece && known && open ? offersFor(piece, known) : []);
    // letters that begin no name were no answer to the button
    if (known && !rows.length && piece?.text !== '') asked = false;
    hint(piece && known && !open ? hintsFor(piece, known) : []);
    draw();
  }

  function shut() {
    [live, asked, rows, lit] = [false, false, [], -1];
    draw();
  }

  async function load() {
    const mine = turn += 1;
    pending = true;
    const over = () => {
      if (mine !== turn) return;
      pending = false;
      refresh();
    };
    const slow = setTimeout(over, SLOW);
    try {
      const answer = knownFrom(await read());
      if (mine === turn) [known, fresh] = [answer, true];
    } catch (err) {
      console.warn('hoard: search: the names and values of properties were not read, so none are offered', err);
    } finally {
      clearTimeout(slow);
      over();
    }
  }

  function typed() {
    if (composing) return;
    live = true;
    // whoever was told that there are no lists goes on without them
    if (!known && !pending) asked = false;
    refresh();
    if (piece && !fresh && !pending && tried !== piece.start) {
      tried = piece.start;
      load();
    }
    if (!piece) tried = null;
  }

  // ---- taking one ---------------------------------------------------------------------

  /** Words put in the field as typing puts them, so that Ctrl+Z takes them out. */
  function put(from: number, to: number, words: string, caret: number) {
    field.focus();
    field.setSelectionRange(from, to);
    if (!document.execCommand('insertText', false, words)) {
      field.setRangeText(words);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    }
    field.setSelectionRange(from + caret, from + caret);
  }

  function take({ words, caret }: Offer) {
    const { start, end, text, value } = piece!;
    if (field.value.slice(start, end) !== text) return;
    // what comes under the pointer once the list is gone, or a held Enter goes on to, was not chosen
    dropRest({ dom: field as HTMLElement } as EditorView);
    asked = false;
    put(start, end, words, caret);
    if (value === null) refresh();
    else shut();
  }

  /** The button: names for a filter beside what is typed, or what can stand in the one the caret is in. */
  function pressed() {
    if (isOpen()) {
      shut();
      return;
    }
    // a finger asked for the list, which the keys on the screen would leave little room: they come back at a press on the field
    if (matchMedia('(pointer: coarse)').matches) field.inputMode = 'none';
    const caret = field.selectionEnd!;
    field.focus();
    field.setSelectionRange(caret, caret);
    live = true;
    refresh();
    if (!isOpen()) {
      asked = true;
      const { at: spot, space } = spotFor(field.value, caret);
      if (space) put(spot, spot, ' ', 1);
      refresh();
    }
    if (!fresh && !pending) load();
    draw();
  }

  // ---- keys ---------------------------------------------------------------------------

  /** What a key does while a list is open, or null for what it does anyway. */
  function keyed({ key, shiftKey }: KeyboardEvent): (() => void) | null {
    if (key === 'Escape') return shut;
    if (rows.length && (key === 'ArrowDown' || key === 'ArrowUp')) {
      return () => {
        lit = step(lit, key, Math.min(rows.length, ROWS), 1);
        draw();
      };
    }
    const row = rows[lit];
    return row && (key === 'Enter' || (key === 'Tab' && !shiftKey)) ? () => { take(row); } : null;
  }

  // From the window, before NEO's own keys: Esc there leaves the pane for the page.
  document.defaultView!.addEventListener('keydown', (e) => {
    if (e.target !== field || composing || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || !isOpen()) return;
    const answer = keyed(e);
    if (!answer) return;
    e.preventDefault();
    e.stopPropagation();
    answer();
  }, true);
  field.addEventListener('focus', () => { [fresh, tried] = [false, null]; });
  field.addEventListener('blur', () => {
    field.inputMode = '';
    shut();
  });
  field.addEventListener('pointerdown', () => { field.inputMode = ''; });
  field.addEventListener('input', typed);
  field.addEventListener('compositionstart', () => { composing = true; });
  field.addEventListener('compositionend', () => {
    composing = false;
    typed();
  });
  document.addEventListener('selectionchange', () => {
    if (!live || composing || document.activeElement !== field || at() === seen) return;
    if (isOpen()) refresh();
    else hint([]);
  });
  hint([]);
  draw();

  return {
    /** Whether a value is being chosen and none of it is typed, so that there is nothing to search for yet. */
    waits,
    shut,
    /** The place that is searched, and the text as it now is: another than was typed here is offered nothing for. */
    follow(on: boolean) {
      reads = on;
      ask.hidden = !on;
      if (composing || (on && at() === seen)) return;
      seen = at();
      hint([]);
      shut();
    },
  };
}
