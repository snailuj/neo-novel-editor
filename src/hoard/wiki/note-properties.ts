// The properties of the note shown, over its words: each a name over its value, changed where it
// stands. What a field shows and offers is worked out in property-rows.ts. A change goes into the
// note's own editor as one step of its history, so it is saved, kept, merged and undone as typed
// words are; this file writes nothing itself.
//
//   a field is     | Enter        | Tab          | Esc          | focus leaves | Ctrl+Z      | the note changes
//   at rest        | opened       | the next     | NEO's        | -            | the note's  | drawn again
//   open, clean    | closed       | closed, next | closed       | closed       | the note's  | shows it
//   a row is lit   | row written  | written, next| closed       | as typed     | the note's  | offers again
//   a word typed   | word written | written, next| word dropped | word written | the box's   | word stays, and
//                  |              |              |              |              |             | the change is said
//   a name typed   | its field    | its field    | dropped      | dropped      | as above    | offers again
//   refused        | stays open with what was typed, and why is said                       |
//   the note waits | only read; a word typed already stays in its box, and goes with the writer's own text
//
// A field of several values stays open on Enter, for the next one. Rules:
// - Nothing-Typed-Is-Lost: a word goes into the note it was typed in however the writer leaves
//   the box; only Esc lets it go;
// - As-It-Now-Stands: a change is to that one property as the note has it when it is made;
// - Typing-Costs-Nothing: words typed under the head are not looked at here;
// - Works-Without-Lists: with no lists every field still shows and changes, and that is said;
// - One-Home-Per-Fact: a hub shows its book's title and word goal as the open book has them, and
//   neither opens here nor goes into the note.
import { Transaction, type Extension } from '@codemirror/state';
import { EditorView, type ViewUpdate } from '@codemirror/view';
import { noteHref, pathFrom } from '../../librarian/html-note.ts';
import { notesChanged, type NoteHost } from '../../note-editor/host.ts';
import type { HtmlEditor } from '../../note-editor/index.ts';
import { leaveDraft } from '../../note-editor/leaving.ts';
import { onPress } from '../../note-editor/press.ts';
import type { KnownProperties } from '../names/types.ts';
import { t, why } from '../say.ts';
import { asksUndo } from './page-undo.ts';
import { propertyChange, propertySteps, type Taken } from './property-undo.ts';
import { addable, edited, footOf, headOf, labelOf, nameTyped, offersFor, offList, own, rowsOf, settled, step, summaryOf, withField, type Change, type LeadsTo, type Offer, type Row, type RowValue } from './property-rows.ts';

export interface PropertiesOptions {
  /** The note in the editor, or null; `waits` while the writer is to choose which text of it to keep. */
  note(): { id: string; editor: HtmlEditor; waits: boolean } | null;
  /** What the library's notes may carry, and do. */
  known(): Promise<KnownProperties>;
  host: Pick<NoteHost, 'noteNamed' | 'noteAt' | 'openName' | 'openLink' | 'suggestNotes'>;
  /** Whether the block is folded until the writer says otherwise. */
  folded(): boolean;
  tell(text: string): void;
  /** Makes each tag a button. */
  openTag?(name: string): void;
  /** What the open book says of itself, where the note is its hub. */
  book?(id: string): BookFacts | null;
}

/** The two facts of a book that its hub shows and never keeps. */
export interface BookFacts { title: string; goal: number }

/** The field that is open; `key` is null while the name of a new property is chosen. */
interface Open {
  key: string | null;
  cell: HTMLElement;
  tray: HTMLElement;
  input: HTMLInputElement;
  chips: HTMLElement;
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

const FOLD = 'hoard-note-properties';
/** Two columns wide: they hold several values, or long ones. */
const WIDE: ReadonlySet<string | null> = new Set(['tags', 'topics', 'aliases']);
/** How long the library's lists may take before the writer is told they are not there. */
const SLOW = 5000;
/** What the head ends at, `<body`: a tag put in before it can share its first letters, and seems to begin inside it. */
const BODY = 5;
const TOUCHED = '(pointer: coarse)';

function el<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className = '', ...inside: (Node | string)[]): HTMLElementTagNameMap[Tag] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  made.append(...inside);
  return made;
}

function button(className: string, words: string, press: () => void): HTMLButtonElement {
  const made = el('button', className, words);
  made.type = 'button';
  onPress(made, press);
  return made;
}

/** A sign that is seen and not read out. */
function sign(className: string, text: string): HTMLElement {
  const made = el('span', className, text);
  made.setAttribute('aria-hidden', 'true');
  return made;
}

// what is drawn as it was is not touched, or a page reader would say it again
const setWords = (at: HTMLElement, words: string) => { if (at.textContent !== words) at.textContent = words; };
const mark = (at: HTMLElement, name: string, value: string) => { if (at.getAttribute(name) !== value) at.setAttribute(name, value); };

const hide = (at: HTMLElement, on: boolean) => { if (at.hidden !== on) at.hidden = on; };

/** Makes these the children, moving none that is in its place already: a box that is moved loses the keyboard. */
function arrange(parent: HTMLElement, children: readonly HTMLElement[]) {
  for (const old of [...parent.children]) if (!children.includes(old as HTMLElement)) old.remove();
  children.forEach((child, i) => { if (parent.children[i] !== child) parent.insertBefore(child, parent.children[i] ?? null); });
}

/** Today by the writer's own clock. */
function today(): string {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
}

/** A day as the page's cards write one; what does not read as a day, as it stands. */
function dayOf(value: string): string {
  const date = new Date(/^\d{4}-\d\d-\d\d$/.test(value) ? `${value}T00:00` : value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function datesOf({ created, modified, from }: ReturnType<typeof footOf>): string {
  const [made, last] = [created && dayOf(created), modified && dayOf(modified)];
  const days = made && last ? t('Created {created}, modified {modified}', { created: made, modified: last })
    : made ? t('Created {created}', { created: made }) : last ? t('Modified {modified}', { modified: last }) : '';
  return [days, from && t('From {source}', { source: from })].filter(Boolean).join('. ');
}

/** Whether the block is folded, as the writer last left it; null where they never said, or it cannot be read. */
function keptFold(): boolean | null {
  try {
    const kept = localStorage.getItem(FOLD);
    return kept === null ? null : kept === 'folded';
  } catch (err) {
    console.warn('hoard: page column: whether the properties are folded could not be read', err);
    return null;
  }
}

function keepFold(folded: boolean) {
  try {
    localStorage.setItem(FOLD, folded ? 'folded' : 'open');
  } catch (err) {
    console.warn('hoard: page column: whether the properties are folded is kept only until NEO closes', err);
  }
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

const texts = (row: Row) => row.values.map(({ text }) => text).join(', ');
const offTheList = () => el('span', 'hoard-prop-odd', t('not on the list'));

export function noteProperties(o: PropertiesOptions) {
  let known: KnownProperties | null = null;
  let failed = false;
  let asked = 0;
  let shown: HtmlEditor | null = null;
  let head = '';
  let rows: Row[] = [];
  let folded = false;
  let open: Open | null = null;
  /** What was just taken out of the note, for as long as undoing it is the next thing Undo would do. */
  let gone = '';
  /** The fields at rest as they were last drawn. */
  let drawn = new Map<string, { as: string; cell: HTMLElement }>();
  /** The book's own, over the note's, and what they were drawn from. */
  let ofBook: { as: string; cells: HTMLElement[] } = { as: '', cells: [] };
  let drawing = false;
  /** The pointer is down, and the keyboard has left the open field for where it was pressed. */
  let [pressing, left] = [false, false];
  /** The last change was one to a property, or in the head while that is not shown, taken back or put back: the note is not scrolled for it. */
  let still = false;

  const element = el('section', 'hoard-props');
  element.setAttribute('aria-label', t('Properties'));
  element.hidden = true;
  const summary = el('span', 'hoard-props-summary');
  const fold = button('hoard-props-fold', t('Properties'), () => { toggle(); });
  fold.append(summary, sign('hoard-props-chevron', '▾'));
  const grid = el('div', 'hoard-props-grid');
  grid.id = 'hoard-props-grid';
  fold.setAttribute('aria-controls', grid.id);
  const none = el('p', 'hoard-props-line', t('No properties yet. A type and a project help you find this note again.'));
  const waiting = el('p', 'hoard-props-line', t('Choose which text to keep first. Then these can be changed.'));
  const unread = el('p', 'hoard-props-line', t('Suggestions did not load. You can still type a value.'), button('hoard-props-act', t('Try again'), () => { load(); }));
  unread.setAttribute('role', 'alert');
  const dates = el('span', 'hoard-props-dates');
  const goneWords = el('span');
  const undoGone = button('hoard-props-act', t('Undo'), () => {
    const keyed = document.activeElement === undoGone;
    history('undo');
    if (keyed) add.focus();
  });
  const said = el('span', 'hoard-props-said', goneWords, undoGone);
  said.setAttribute('role', 'status');
  const add = button('hoard-props-act hoard-props-add', t('+ Add property'), () => { change(null); });
  const foot = el('div', 'hoard-props-foot', dates, said, add);
  element.append(fold, grid);

  // ---- a field at rest ----------------------------------------------------------------

  /** Whether a value is a link, and to a note there is. A project is one only where it names a page among the projects. */
  function leads(key: string, to: LeadsTo | null): 'note' | 'none' | null {
    if (!to) return null;
    if ('href' in to) return o.host.noteAt(to.href) ? 'note' : 'none';
    const found = o.host.noteNamed(to.name);
    if (key === 'topics') return found ? 'note' : 'none';
    return found && /^projects\//i.test(pageAt(found.href)) ? 'note' : null;
  }

  function valueAt(row: Row, { raw, text, to }: RowValue): HTMLElement {
    const goes = leads(row.key, to);
    if (goes) {
      const link = button('hoard-wiki-link', text, () => { if ('href' in to!) o.host.openLink(to.href, false); else o.host.openName(to!.name, false); });
      link.setAttribute('role', 'link');
      link.classList.toggle('hoard-wiki-missing', goes === 'none');
      if (goes === 'none') link.title = t('There is no note at that link yet.');
      return link;
    }
    if (row.key === 'tags' && o.openTag) return button('hoard-prop-tag', text, () => { o.openTag!(raw); });
    const words = el('span', '', text);
    if (row.strange.includes(raw)) words.append(' ', offTheList());
    return words;
  }

  function atRest(row: Row, waits: boolean): HTMLElement {
    const name = el('span', 'hoard-prop-name', row.label);
    if (row.odd) name.append(' ', offTheList());
    const values = el('span', 'hoard-prop-value', ...row.values.map((value) => valueAt(row, value)));
    const cell = el('div', 'hoard-prop', name, values);
    cell.dataset['key'] = row.key;
    if (waits || row.locked) return cell;
    if (own(known?.fixed, row.key)) values.append(sign('hoard-prop-down', '▾'));
    const press = button('hoard-prop-press', '', () => { change(row.key); });
    press.setAttribute('aria-label', t('Change {name}, now {value}', { name: row.label, value: texts(row) }));
    cell.append(press);
    return cell;
  }

  /** All that a field at rest shows, to tell when it is to be drawn again. */
  const shownBy = (row: Row, waits: boolean) => JSON.stringify([row, row.values.map(({ to }) => leads(row.key, to)), waits, !!own(known?.fixed, row.key)]);

  /** The fields of the book this note is the hub of, to be read alone. */
  function bookFields(id: string): HTMLElement[] {
    const facts = o.book?.(id) ?? null;
    const as = JSON.stringify(facts);
    if (as === ofBook.as) return ofBook.cells;
    const one = (label: string, value: string | HTMLElement) =>
      el('div', 'hoard-prop of-book', el('span', 'hoard-prop-name', label, ' ', el('span', 'hoard-prop-odd', t('from the book'))), el('span', 'hoard-prop-value', value));
    const cells = facts ? [
      one(t('Book'), facts.title || t('Untitled')),
      one(t('Word goal'), facts.goal > 0 ? facts.goal.toLocaleString() : el('span', 'hoard-prop-odd', t('none set'))),
    ] : [];
    ofBook = { as, cells };
    return cells;
  }

  // ---- the field that is open ---------------------------------------------------------

  function openField(row: Row | null): Open {
    const label = row ? row.label : t('Add which property?');
    const input = el('input', 'hoard-prop-input');
    const list = el('ul', 'hoard-props-offers');
    const note = el('p', 'hoard-props-note');
    const name = el('label', 'hoard-prop-name', label);
    [input.id, list.id, note.id] = ['hoard-prop-input', 'hoard-prop-offers', 'hoard-prop-note'];
    name.htmlFor = input.id;
    note.setAttribute('role', 'status');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', label);
    for (const [name, value] of Object.entries({
      role: 'combobox', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'done',
      'aria-autocomplete': 'list', 'aria-controls': list.id, 'aria-describedby': note.id,
    })) input.setAttribute(name, value);
    input.addEventListener('pointerdown', () => { made.pressed = true; input.inputMode = ''; });
    const box = el('span', 'hoard-prop-box', input);
    if (row && !row.many) {
      // by keys, an emptied box does the same
      const off = button('hoard-prop-off', '×', () => { take(''); shut(row.key); });
      off.setAttribute('aria-label', t('Remove {name}', { name: row.label }));
      off.title = t('Remove {name}', { name: row.label });
      off.tabIndex = -1;
      box.append(off);
    }
    const chips = el('span', 'hoard-prop-value');
    const made: Open = { key: row?.key ?? null, cell: el('div', 'hoard-prop on', name, chips, box), tray: el('div', 'hoard-props-tray', note, list), input, chips, list, note, offers: [], typed: null, was: '', lit: -1, refused: '', pressed: false };
    input.addEventListener('input', () => { typedIn(made); });
    // a press on the list, or on a button beside the box, leaves the keyboard in the box
    for (const part of [made.cell, made.tray]) part.addEventListener('mousedown', (e) => { if (e.target !== input) e.preventDefault(); });
    return made;
  }

  function typedIn(at: Open) {
    const row = rowOpen(at);
    const holds = row && !row.many ? texts(row) : '';
    // back to what the note holds is nothing typed, and the next Ctrl+Z is the note's
    const typed = at.input.value === holds ? null : at.input.value;
    if (at.typed === null) at.was = holds;
    Object.assign(at, { typed, lit: -1, refused: '' });
    draw();
  }

  /** The property the open field is of; null while its name is chosen. */
  const rowOpen = ({ key }: Open): Row | null => (key === null ? null : withField(rows, key, known).find((row) => row.key === key)!);

  const offersOf = ({ typed }: Open, row: Row | null): Offer[] =>
    (row ? offersFor(row, typed, known, (query) => o.host.suggestNotes(query)) : addable(rows, typed, known));

  /** What the open field says under its box. */
  function noteOn({ typed, was, refused, offers }: Open, row: Row | null): string {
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

  function drawChips({ chips, input }: Open, row: Row | null) {
    const as = row?.many ? JSON.stringify(row.values) : '';
    if (chips.dataset['as'] === as) return;
    chips.dataset['as'] = as;
    const held = [...chips.querySelectorAll('button')].indexOf(document.activeElement as HTMLButtonElement);
    chips.replaceChildren(...(as ? row!.values : []).map(({ raw, text }, at) => {
      const off = button('hoard-prop-off', '×', () => { write(row!.key, { off: raw, at }); });
      off.setAttribute('aria-label', t('Take {name} off', { name: text }));
      return el('span', 'hoard-prop-chip', text, off);
    }));
    if (held !== -1) (chips.querySelectorAll('button')[held] ?? input).focus();
  }

  function drawOffers(at: Open) {
    const { list, offers, input, lit } = at;
    const as = JSON.stringify(offers);
    if (list.dataset['as'] !== as) {
      list.dataset['as'] = as;
      list.replaceChildren(...offers.map((offer, i) => {
        // in one piece, or its underlined letters would be read out as words of their own
        const one = el('li', 'hoard-props-offer', el('span', '', ...underlined(offer.value, offer.ranges)));
        if (offer.detail) one.append(el('small', '', offer.detail));
        one.id = `hoard-prop-offer-${i}`;
        one.setAttribute('role', 'option');
        one.setAttribute('aria-selected', String(offer.now));
        onPress(one, () => { enter(offer); });
        return one;
      }));
    }
    hide(list, !offers.length);
    mark(input, 'aria-expanded', String(offers.length > 0));
    [...list.children].forEach((one, i) => { one.classList.toggle('lit', i === lit); });
    if (lit === -1) input.removeAttribute('aria-activedescendant');
    else {
      mark(input, 'aria-activedescendant', `hoard-prop-offer-${lit}`);
      list.children[lit]!.scrollIntoView({ block: 'nearest' });
    }
  }

  function drawOpen(at: Open, waits: boolean): HTMLElement[] {
    const row = rowOpen(at);
    const { cell, tray, input, note } = at;
    const lit = at.offers[at.lit];
    at.offers = waits ? [] : offersOf(at, row);
    // what is lit stays so wherever it now is, or Enter would write another
    at.lit = lit ? at.offers.findIndex((one) => one.value === lit.value && one.key === lit.key && one.href === lit.href) : -1;
    cell.classList.toggle('two', WIDE.has(at.key));
    cell.classList.toggle('whole', !row);
    const holds = row && !row.many ? texts(row) : '';
    if (at.typed === null && input.value !== holds) input.value = holds;
    input.readOnly = waits;
    // the list is what a finger wants first, and the keys on the screen would cover it: they come at a press on the box
    if (!at.pressed && row && own(known?.fixed, row.key) && window.matchMedia(TOUCHED).matches) input.inputMode = 'none';
    mark(input, 'aria-invalid', String(!!at.refused));
    drawChips(at, row);
    drawOffers(at);
    setWords(note, waits ? '' : noteOn(at, row));
    hide(tray, !at.offers.length && !note.textContent);
    return [cell, tray];
  }

  // ---- the block ----------------------------------------------------------------------

  function fieldsOf(waits: boolean): HTMLElement[] {
    const held = open?.key == null ? rows : withField(rows, open.key, known);
    const next: typeof drawn = new Map();
    const cells = held.flatMap((row) => {
      if (open?.key === row.key) return drawOpen(open, waits);
      const [as, was] = [shownBy(row, waits), drawn.get(row.key)];
      const cell = was?.as === as ? was.cell : atRest(row, waits);
      next.set(row.key, { as, cell });
      return [cell];
    });
    drawn = next;
    return open?.key === null ? [...cells, ...drawOpen(open, waits)] : cells;
  }

  function drawFoot(waits: boolean) {
    setWords(dates, datesOf(footOf(head)));
    setWords(goneWords, gone);
    hide(undoGone, !gone);
    hide(add, waits);
  }

  function draw() {
    const note = o.note();
    hide(element, !note);
    if (!note) return;
    const held = element.contains(document.activeElement) ? document.activeElement!.closest<HTMLElement>('[data-key]')?.dataset['key'] : undefined;
    drawing = true;
    mark(fold, 'aria-expanded', String(!folded));
    setWords(summary, folded ? summaryOf(rows) : '');
    hide(grid, folded);
    if (!folded) {
      drawFoot(note.waits);
      arrange(grid, [
        ...bookFields(note.id), ...fieldsOf(note.waits), ...(rows.length || open ? [] : [none]), ...(note.waits ? [waiting] : []), ...(failed ? [unread] : []), foot,
      ]);
    }
    drawing = false;
    if (held !== undefined && !element.contains(document.activeElement)) focusOn(held);
  }

  /** The keyboard on a field at rest, or where another is added when the note has it no more. */
  function focusOn(key: string | null) {
    (drawn.get(key ?? '')?.cell.querySelector<HTMLElement>('.hoard-prop-press') ?? add).focus();
  }

  function read(html: string) {
    head = headOf(html);
    rows = rowsOf(head, known);
  }

  /** The library's lists read again. Those read before stand until then, and where they cannot be read. */
  async function load() {
    const mine = asked += 1;
    const missing = () => { if (mine === asked && !known) { failed = true; draw(); } };
    const slow = setTimeout(missing, SLOW);
    try {
      const answer = await o.known();
      if (mine !== asked) return;
      [known, failed] = [answer, false];
      rows = rowsOf(head, known);
      draw();
    } catch (err) {
      console.warn('hoard: page column: what properties may hold was not read', err);
      missing();
    } finally {
      clearTimeout(slow);
    }
  }

  // ---- changes ------------------------------------------------------------------------

  const pageAt = (href: string) => pathFrom(o.note()!.id, noteHref(href)?.file ?? '');

  /** The page a topic's name leads to: the one picked, where one was, and else the one that a typed link would find. */
  const finder = (picked: Offer | undefined) => (name: string): string | null => {
    const href = picked?.href !== undefined && picked.value === name ? picked.href : o.host.noteNamed(name)?.href;
    return href === undefined ? null : pageAt(href);
  };

  /** One change made in the note's editor, as one step of its history. False when it was not to be, which the writer is told. */
  function write(key: string, what: Change, picked?: Offer): boolean {
    const { id, editor: { view } } = o.note()!;
    // half a link is not in the note yet
    leaveDraft(view);
    const html = view.state.sliceDoc();
    const no = (reason: string) => { o.tell(reason); return false; };
    try {
      const { html: now, refused } = edited(html, key, what, { today: today(), vocabulary: known?.keys ?? [], path: id, find: finder(picked) });
      if (refused !== null) return no(refused);
      const step = propertyChange(key, html, now);
      if (!step) return true;
      view.dispatch(step);
    } catch (err) {
      console.error('hoard: page column: a property was not written', { id, key }, err);
      return no(t('That was not changed: {why}. The note is as it was.', { why: why(err) }));
    }
    gone = 'off' in what ? t('{name} taken off.', { name: what.off.replace(/^\[\[(?:.*\|)?(.*)\]\]$/, '$1') })
      : 'set' in what && !what.set ? t('{name} removed.', { name: labelOf(key) }) : '';
    draw();
    return true;
  }

  /** What is typed in the open field, or the value picked for it, put in the note. False when it was not, and the field keeps it. */
  function take(picked?: Offer | ''): boolean {
    const at = open!;
    const row = rowOpen(at)!;
    if (picked === undefined && at.typed === null) return true;
    const word = picked ? picked.value : picked ?? settled(at.input.value, own(known?.fixed, row.key));
    const { typed } = at;
    Object.assign(at, { typed: null, lit: -1 });
    if (row.many) at.input.value = '';
    const done = row.many ? !word || write(row.key, { add: word }, picked || undefined) : write(row.key, { set: word });
    if (!done && typed !== null) {
      at.typed = typed;
      at.input.value = typed;
    }
    draw();
    return done;
  }

  /** The name chosen for a new property, whose field is opened. */
  function takeName(at: Open, picked?: Offer): void {
    const found = picked ? { key: picked.key! } : nameTyped(at.input.value, rows, known);
    if ('key' in found) change(found.key);
    else {
      at.refused = found.why;
      draw();
    }
  }

  /** The open field closed, with nothing more written; the keyboard goes to it at rest where `to` is given. */
  function shut(to?: string | null) {
    [open, left] = [null, false];
    draw();
    if (to !== undefined) focusOn(to);
  }

  /** What is typed put in the note, and the field closed. False when it could not be, and the field stays, unless the writer goes `anyway`. */
  function leave(anyway = false): boolean {
    if (!open) return true;
    if (open.key !== null && !take() && !anyway) return false;
    shut();
    return true;
  }

  /** A field opened, with the keyboard in it; null for one whose name is still to be chosen. */
  function change(key: string | null) {
    const note = o.note();
    if (!note || note.waits) return;
    // a name being chosen is let go for the property it names
    if (open?.key === null) shut();
    if (!leave()) return;
    open = openField(key === null ? null : withField(rows, key, known).find((row) => row.key === key)!);
    draw();
    const { input, cell, tray } = open;
    input.focus({ preventScroll: true });
    input.select();
    tray.scrollIntoView({ block: 'nearest' });
    cell.scrollIntoView({ block: 'nearest' });
    load();
  }

  /** Enter, or a press on a row of the list. */
  function enter(picked?: Offer) {
    const at = open!;
    const { key } = at;
    if (key === null) {
      if (picked || at.input.value.trim()) takeName(at, picked);
      else shut(null);
      return;
    }
    const goesOn = rowOpen(at)!.many && (picked !== undefined || !!at.input.value.trim());
    if (take(picked) && !goesOn) shut(key);
  }

  /** Tab: as Enter, and then the next field. */
  function onward(back: boolean) {
    const { key, input, offers, lit } = open!;
    if (key === null && (offers[lit] || input.value.trim())) {
      enter(offers[lit]);
      return;
    }
    if (key !== null && !take(offers[lit])) return;
    // found before the field goes, as it may with its value
    const all = [...grid.children].flatMap((cell) => (cell === open!.cell ? [key] : cell.querySelector('.hoard-prop-press') ? [(cell as HTMLElement).dataset['key']!] : []));
    const at = all.indexOf(key) + (back ? -1 : 1);
    if (at < 0) {
      shut();
      fold.focus();
    } else shut(all[at] ?? null);
  }

  /** The note's own undo or redo, which a note that is only read makes too when it is asked for here. */
  function history(command: 'undo' | 'redo') {
    const { editor } = o.note()!;
    const { readOnly } = editor.view.state;
    if (readOnly) editor.setReadOnly(false);
    editor.run(command);
    if (readOnly) editor.setReadOnly(true);
  }

  // ---- keys and presses ---------------------------------------------------------------

  function light(at: Open, way: string) {
    const columns = getComputedStyle(at.list).gridTemplateColumns.split(' ').length;
    const flipped = way === 'ArrowLeft' ? 'ArrowRight' : 'ArrowLeft';
    const sideways = way === 'ArrowLeft' || way === 'ArrowRight';
    at.lit = step(at.lit, sideways && getComputedStyle(at.list).direction === 'rtl' ? flipped : way, at.offers.length, columns);
    draw();
  }

  /** What a key does in the box of the open field, or null for the box's own. */
  function keyIn(at: Open, { key, shiftKey, repeat }: KeyboardEvent): (() => void) | null {
    if (key === 'ArrowDown' || key === 'ArrowUp') return () => { light(at, key); };
    if ((key === 'ArrowLeft' || key === 'ArrowRight') && at.lit !== -1) return () => { light(at, key); };
    if (key === 'Enter') return () => { enter(at.offers[at.lit]); };
    // back from the box of a list are the buttons of what is in it
    if (key === 'Tab' && !(shiftKey && at.chips.firstChild)) return () => { onward(shiftKey); };
    const last = rowOpen(at)?.many && rowOpen(at)!.values.at(-1);
    // a key held down takes letters out, and stops at the values
    if (key === 'Backspace' && last && !at.input.value) return () => { if (!repeat) write(at.key!, { off: last.raw, at: rowOpen(at)!.values.length - 1 }); };
    return null;
  }

  const inField = (at: unknown) => !!open && at instanceof Node && [open.cell, open.tray].some((part) => part.contains(at));

  function answerTo(e: KeyboardEvent): (() => void) | null {
    const inBox = e.target === open?.input;
    if (asksUndo(e) && !(inBox && open!.typed !== null)) return () => { history(e.key.toLowerCase() === 'y' || e.shiftKey ? 'redo' : 'undo'); };
    if (!inField(e.target) || e.ctrlKey || e.metaKey || e.altKey) return null;
    if (e.key === 'Escape') return () => { shut(open!.key); };
    return inBox && !open!.input.readOnly ? keyIn(open!, e) : null;
  }

  // From the window, before NEO's own keys: Esc there leaves the note, and Ctrl+Z is the book's.
  window.addEventListener('keydown', (e) => {
    if (e.isComposing || !(e.target instanceof Node) || !element.contains(e.target)) return;
    const answer = answerTo(e);
    if (!answer) return;
    e.preventDefault();
    e.stopPropagation();
    answer();
  }, true);

  // A press elsewhere takes the keyboard before it is done. The field closes after it, or what was
  // pressed would move from under the pointer.
  window.addEventListener('mousedown', () => { pressing = true; }, true);
  const lifted = () => {
    pressing = false;
    if (left) setTimeout(() => { if (left) leave(); });
  };
  window.addEventListener('mouseup', lifted, true);
  window.addEventListener('dragend', lifted, true);
  element.addEventListener('focusin', (e) => { if (inField(e.target)) left = false; });
  element.addEventListener('focusout', (e) => {
    // the window itself losing the keyboard leaves it in the box
    if (!open || drawing || inField(e.relatedTarget) || !inField(e.target) || document.activeElement === e.target) return;
    if (pressing) left = true;
    else leave();
  });
  said.addEventListener('mousedown', (e) => { if (open) e.preventDefault(); });

  // ---- the note -----------------------------------------------------------------------

  /** Which of the properties is not as it was. */
  const other = (was: readonly Row[]) => [...rows, ...was].find(({ key }) => {
    const [a, b] = [rows, was].map((some) => JSON.stringify(some.find((row) => row.key === key)?.values));
    return a !== b;
  });

  function inSight(): boolean {
    const [mine, page] = [element, element.closest('.hoard-col-scroll') ?? document.body].map((at) => at.getBoundingClientRect());
    return !folded && mine!.bottom > page!.top + 52 && mine!.top < page!.bottom;
  }

  /** What the writer is told of a step of the note's history: what they cannot see of it, and why nothing came of it. */
  function sayOf(step: Taken | null, was: readonly Row[]) {
    const label = step ? labelOf(step.key) : other(was)?.label;
    if (step?.kept) o.tell(t('{name} was changed somewhere else since, so it stays as it is.', { name: label! }));
    else if (label !== undefined && !inSight()) o.tell(t('{name} was changed back.', { name: label }));
  }

  function followed(update: ViewUpdate, step: Taken | null) {
    let [first, last] = [Infinity, 0];
    update.changes.iterChangedRanges((from, _to, _at, to) => { [first, last] = [Math.min(first, from), Math.max(last, to)]; });
    const back = update.transactions.some((tr) => tr.isUserEvent('undo') || tr.isUserEvent('redo'));
    const under = !step && first > head.length + BODY;
    // a change from outside is no step of the history, and leaves what Undo does next as it is
    if (gone && update.transactions.some((tr) => tr.annotation(Transaction.addToHistory) !== false)) {
      gone = '';
      if (under) draw();
    }
    if (under) return;
    const was = rows;
    read(update.view.state.sliceDoc());
    still = !!step || (back && last <= head.length + BODY && shown!.getMode() === 'live');
    // the editor scrolls in the next frame
    if (still) requestAnimationFrame(() => requestAnimationFrame(() => { still = false; }));
    draw();
    if (back) sayOf(step, was);
  }

  const extension: Extension = [
    propertySteps((update, step) => { if (update.view === shown?.view) followed(update, step); }),
    EditorView.updateListener.of((update) => {
      if (update.view === shown?.view && update.transactions.some((tr) => tr.effects.some((effect) => effect.is(notesChanged)))) draw();
    }),
    EditorView.scrollHandler.of(() => still),
  ];

  /** The note shown, or what the page says of it, may be another. */
  function refresh() {
    const editor = o.note()?.editor ?? null;
    if (editor !== shown) {
      shown = editor;
      [open, gone, left] = [null, '', false];
      if (editor) {
        folded = keptFold() ?? o.folded();
        read(editor.view.state.sliceDoc());
        if (!folded || !known) load();
      }
    }
    // a field with nothing typed in it is only in the way while the texts are chosen from
    if (open && open.typed === null && o.note()?.waits) open = null;
    draw();
  }

  function toggle() {
    if (!folded) leave(true);
    folded = !folded;
    keepFold(folded);
    if (!folded && !known) load();
    draw();
  }

  return {
    element,
    extension,
    refresh,
    /** The writer goes from the note: what is typed in a field goes into it. */
    leave: () => { leave(true); },
    toggle,
    /** Whether an undo or redo just made leaves the note where it is scrolled. */
    still: () => still,
    /** A new property, from the palette. */
    add() {
      if (o.note()?.waits) o.tell(waiting.textContent);
      if (folded) toggle();
      change(null);
    },
  };
}
