// A dialog over NEO's page that lists things to choose from: what the command palette (window.ts) and
// "Go to a note or book" (go-to.ts) have in common. One is open at a time.
//
// - As-Another-Window: to the page the dialog is as another window come in front of NEO's. What had
//   the focus hears it leave, so what was typed there is saved; and it is still the active element,
//   so nothing takes the writer for gone: a table's cell, a card and a name being typed stay open,
//   and no redraw drops them. Each place of NEO's that is typed in has to bear that anyway.
// - Put-Back-Exactly: closed, the focus, the caret and what was chosen are where they were. While the
//   dialog is open its keys, its letters and where its caret is are its own.
// - One-Press-One-Thing: a key that was down as the dialog closed does nothing more until it is let
//   go. Esc held would go on to the shelf, and Enter into the text. Nor does a second quick Enter,
//   whatever is held with either, or the second click of a double click. All else is the writer's from
//   the first key on, a space too.
// - One-Answer-At-A-Time: it does not open over a dialog that waits for an answer, and one that comes
//   up while it is open closes it, with nothing done, and has the keyboard.
import { t, why } from '../hoard/say.ts';
import { withKeys } from './commands.ts';
import { plain, type Here as KeyPlace } from './keys.ts';
import { make } from './make.ts';
import { MAC, type Spot } from './sources.ts';

const app = window as unknown as {
  neo?: { logError?(text: string): void };
  popMenu?: { close?: (() => void) | null };
  NeoSplit?: { contains(node: Node | null): boolean };
  toast?(text: string, ms: number): void;
};
const SAY_AFTER = 400;
const TELL_FOR = 8000;

export const toast = (text: string) => { app.toast?.(text, TELL_FOR); };

// ---- where the writer is, and back there ----------------------------------------------------
const activeNow = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')!.get!;
/** What has the keyboard, whatever the page is told of it. */
const focused = () => activeNow.call(document) as Element | null;

/** While a dialog of ours is open, the page is told that the writer is still in `element`. */
const tellPage = (element: Element | null) => {
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => (element?.isConnected ? element : document.body) });
};
const untellPage = () => { Reflect.deleteProperty(document, 'activeElement'); };

const isField = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.selectionStart !== null);

const IDS = ['data-id', 'data-shelf-id', 'data-book-id'];
/** An element, or the one drawn in its place since: the same part of the same book, chapter or shelf. */
function asDrawnNow(el: HTMLElement): HTMLElement | null {
  if (el.isConnected) return el;
  for (const name of IDS) {
    const whole = el.closest(`[${name}]`);
    if (!whole) continue;
    const same = `[${name}="${CSS.escape(whole.getAttribute(name)!)}"]`;
    const found = document.querySelector<HTMLElement>(whole === el ? same : `${same} ${[el.localName, ...el.classList].map((part) => CSS.escape(part)).join('.')}`);
    if (found) return found;
  }
  return null;
}

/** How many letters of `el` stand before a place in it. */
function lettersTo(el: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.setEnd(node, offset);
  return range.toString().length;
}
function atLetter(el: HTMLElement, letters: number): [Node, number] {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let last: Node = el;
  for (let text = walk.nextNode(); text; text = walk.nextNode()) {
    const { length } = text as Text;
    if (letters <= length) return [text, letters];
    letters -= length;
    last = text;
  }
  return [last, last === el ? 0 : (last as Text).length];
}

export function placeOf(node: Node | null): KeyPlace {
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  if (element?.closest('#chapters .chapter-body')) return 'words';
  return element?.closest('#notes-page') || app.NeoSplit?.contains(element) ? 'note' : 'elsewhere';
}

export function spotNow(): Spot {
  const active = focused();
  const element = active instanceof HTMLElement && active !== document.body ? active : null;
  const field = isField(element);
  return {
    element,
    typing: field ? !element.readOnly && !element.disabled : !!element?.isContentEditable,
    chosen: field ? element.selectionStart !== element.selectionEnd : !getSelection()!.isCollapsed,
    inChapter: placeOf(getSelection()!.anchorNode) === 'words',
    styled: !!element?.isContentEditable && document.queryCommandEnabled('bold'),
  };
}

interface Here { spot: Spot; back(): void }
function hereNow(): Here {
  const spot = spotNow();
  const { element } = spot;
  const field = isField(element);
  const selection = getSelection()!;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const inside = !field && element?.isContentEditable && element.contains(anchorNode) && element.contains(focusNode);
  const letters = inside ? [lettersTo(element, anchorNode!, anchorOffset), lettersTo(element, focusNode!, focusOffset)] as const : null;
  return {
    spot,
    back() {
      const to = element && asDrawnNow(element);
      to?.focus({ preventScroll: true });
      if (field) return; // it keeps its own caret
      if (to === element && anchorNode?.isConnected && focusNode?.isConnected) selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
      // drawn again, or its words put in anew as they were saved
      else if (to && letters) selection.setBaseAndExtent(...atLetter(to, letters[0]), ...atLetter(to, letters[1]));
      else selection.removeAllRanges();
    },
  };
}

/** What went wrong goes in the log, and the writer is told. */
export function failed(what: string, command: string, err: unknown, who = 'palette') {
  app.neo?.logError?.(`${who}: ${what}: ${err instanceof Error ? err.stack : String(err)}`);
  app.toast?.(t('{command} did not work: {why}. Try again.', { command, why: why(err) }), TELL_FOR);
}

// ---- the dialog -----------------------------------------------------------------------------
const LAST_WORD = /\S*\s*$/;
const NEXT_WORD = /^\s*\S*/;
/** What each kind of delete takes from before the caret, and from after it. */
const DELETES: Partial<Record<string, (before: string, after: string) => [string, string]>> = {
  deleteByCut: () => ['', ''],
  deleteContentBackward: (before) => [Array.from(before).at(-1) ?? '', ''],
  deleteContentForward: (_before, after) => ['', Array.from(after)[0] ?? ''],
  deleteWordBackward: (before) => [LAST_WORD.exec(before)![0], ''],
  deleteWordForward: (_before, after) => ['', NEXT_WORD.exec(after)![0]],
  deleteSoftLineBackward: (before) => [before, ''],
  deleteHardLineBackward: (before) => [before, ''],
};

/** Types in a field without the browser: it has one history for the whole page, where a letter typed here would end the redo of the text the writer was in. False for what is the browser's to do. */
export function typeIn(field: HTMLInputElement | HTMLTextAreaElement, e: InputEvent): boolean {
  const [from, to] = [field.selectionStart!, field.selectionEnd!];
  const taken = DELETES[e.inputType];
  if (e.isComposing || (!taken && !e.inputType.startsWith('insert'))) return false;
  e.preventDefault();
  const typed = taken ? '' : e.data ?? '';
  const words = field instanceof HTMLTextAreaElement ? typed || (/^insert(?:LineBreak|Paragraph)$/.test(e.inputType) ? '\n' : '') : typed.replace(/\s+/g, ' ');
  const [before, after] = from === to && taken ? taken(field.value.slice(0, from), field.value.slice(to)) : ['', ''];
  field.setRangeText(words, from - before.length, to + after.length, 'end');
  return true;
}

const isTab = (e: KeyboardEvent) => e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey;
/** A button with the keyboard has these two to itself. */
const isButtons = (e: KeyboardEvent) => e.target instanceof HTMLButtonElement && plain(e) && (e.key === 'Enter' || e.key === ' ');
/** A key of the menu's, which would work on what is under the palette: any but those of the field's text, and to close NEO. */
const isMenus = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey && !/^(?:[acvxqw]|Backspace|Delete|Home|End|Arrow.*)$/i.test(e.key);


export type Hint = [keys: string, does: string];
/** A part of a dialog that has the keys to itself for a while. */
export interface Inner { key(e: KeyboardEvent): void; held(e: Event): void }
/** What a dialog is. */
interface Look {
  /** What the ids of its parts begin with. */
  id: string;
  /** The id of all of it. */
  box: string;
  name: string;
  /** The key that brings it up, as it shows it. */
  key: string | null;
  /** The role of its list, whose rows have the class palette-row. */
  list: 'grid' | 'listbox';
}
/** What it does of its own. */
interface Part {
  /** Something was typed, or it has just opened: draws the rows, and chooses one. */
  typed(): void;
  /** Enter, with anything held but never a key held down. */
  enter(e: KeyboardEvent): void;
  size(): number;
  /** What the foot says of a row, in place of the keys. */
  why?(index: number): string;
  /** What Tab goes round, where that is more than the field. The first has the keyboard. */
  stops?(): HTMLElement[];
  inner?(): Inner | null;
  /** The field is pressed while an inner part has the keys. */
  leaveInner?(): void;
  gone?(): void;
}
export interface Frame {
  readonly box: HTMLElement;
  readonly field: HTMLInputElement;
  readonly list: HTMLElement;
  /** Where the writer was as it opened. */
  readonly spot: Spot;
  /** Which row is chosen, or -1. */
  chosen(): number;
  choose(index: number): void;
  /** What the keys do now. */
  hint(now: readonly Hint[]): void;
  /** Says it in the foot, again though it says the same. With nothing, the keys are there. */
  say(text: string): void;
  /** Reads it out once the typing stops, so each letter is not read over by a number. */
  readLater(text: () => string): void;
  readNow(text: string): void;
  keepHeld(): void;
  /** Closes it, and puts the writer back. */
  close(): void;
  /** Puts the writer back once more, after it has closed. */
  back(): void;
}

interface Open extends Pick<Frame, 'box' | 'close'> { look: Look; inner(): Inner | null; key(e: KeyboardEvent): void; edit(e: InputEvent): void; typed(): void; taken(): void; pressed(e: MouseEvent): void }
let open: Open | null = null;
export const openNow = (): Pick<Open, 'key' | 'inner'> | null => open;

function drawFrame({ id, box: whole, name, key, list: role }: Look) {
  const box = make('div', 'modal-backdrop palette-over', '', { id: whole });
  const dialog = make('div', 'palette', '', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': `${id}-name` });
  const top = make('div', 'palette-top');
  const leave = make('button', 'm-cancel btn-quiet', t('Close'), { type: 'button' });
  top.append(make('label', '', name, { id: `${id}-name`, for: `${id}-field` }), ...(key ? [make('kbd', '', withKeys(key, MAC))] : []), leave);
  const field = make('input', 'palette-field', '', {
    id: `${id}-field`, type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': `${id}-list`, 'aria-autocomplete': 'list', 'aria-haspopup': role,
    'aria-describedby': `${id}-why`, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  const list = make('div', 'palette-list', '', { id: `${id}-list`, role, 'aria-labelledby': `${id}-name` });
  const foot = make('div', 'palette-foot');
  const reason = make('p', 'palette-why', '', { id: `${id}-why`, role: 'status' });
  const hints = make('p', 'palette-hints', '', { 'aria-hidden': 'true' });
  const count = make('p', 'palette-count', '', { role: 'status' });
  foot.append(reason, hints);
  dialog.append(top, field, list, foot, count);
  box.append(dialog);
  return { box, leave, field, list, reason, hints, count };
}

/** Puts a dialog up, and the keyboard in it. */
export function openOver(look: Look, make_: (frame: Frame) => Part) {
  let here = hereNow();
  const { spot } = here;
  const { box, leave, field, list, reason, hints, count } = drawFrame(look);
  let chosen = -1;
  let saying: ReturnType<typeof setTimeout> | undefined;

  function choose(index: number) {
    list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    chosen = part.size() ? index : -1;
    const el = document.getElementById(`${look.id}-row-${chosen}`);
    el?.setAttribute('aria-selected', 'true');
    // the first row brings the name of its group into sight too
    if (chosen === 0) list.scrollTop = 0;
    else el?.scrollIntoView({ block: 'nearest' });
    if (el) field.setAttribute('aria-activedescendant', el.id);
    else field.removeAttribute('aria-activedescendant');
    reason.textContent = part.why?.(chosen) ?? '';
  }
  function hint(now: readonly Hint[]) {
    hints.replaceChildren(...now.flatMap(([pressed, does]) => {
      const one = make('span', '');
      one.append(make('kbd', '', pressed), ` ${does}`);
      return [one, ' '];
    }));
  }
  function say(text: string) {
    reason.textContent = '';
    if (text) requestAnimationFrame(() => { reason.textContent = text; });
  }
  function readLater(text: () => string) {
    clearTimeout(saying);
    saying = setTimeout(() => { count.textContent = text(); }, SAY_AFTER);
  }
  const readNow = (text: string) => { clearTimeout(saying); count.textContent = text; };

  function goAway() {
    clearTimeout(saying);
    dialogs.disconnect();
    part.gone?.();
    open = null;
    keepHeld();
    untellPage();
    box.remove();
  }
  function close() {
    goAway();
    here.back();
  }

  /** A dialog has come up. The writer is put back under it, for it to hand the keyboard back to, and it has the keys. */
  function giveWay(to: Element) {
    const at = focused();
    if (to.matches('dialog:modal')) {
      // nothing under one of the browser's can have the focus, and it hands that back to the field, which has gone
      goAway();
      to.addEventListener('close', () => { if (focused() === document.body) here.back(); }, { once: true });
    } else close();
    // the letters on their way to the field say nothing of who the Enter after them is for
    hush(['Enter', ' '], true);
    if (at instanceof HTMLElement && to.contains(at)) at.focus({ preventScroll: true });
    else to.querySelector<HTMLElement>(FIRST_STOP)?.focus({ preventScroll: true });
  }
  const dialogs = new MutationObserver(() => {
    const to = open && asked(box);
    if (to) giveWay(to);
    else if (box.hidden) close(); // as a phone's Back closes any dialog (pocket-bridge.js)
  });

  const stops = () => part.stops?.() ?? [field];
  /** Something under the dialog took the focus, as what is drawn again does for what had it. It is where the writer goes back to, and the dialog goes on. */
  function taken() {
    if (box.contains(focused()) || asked(box)) return; // a dialog is given way to, and at once
    here = hereNow();
    tellPage(here.spot.element);
    stops()[0]!.focus({ preventScroll: true });
  }

  const edit = (e: InputEvent) => { if (typeIn(field, e)) part.typed(); };

  const page = () => Math.max(1, Math.floor(list.clientHeight / (list.querySelector<HTMLElement>('.palette-row')?.offsetHeight ?? 44)) - 1);
  const MOVES: Record<string, (size: number) => number> = {
    ArrowDown: (size) => (chosen + 1) % size, ArrowUp: (size) => (chosen + size - 1) % size,
    Home: () => 0, End: (size) => size - 1,
    PageDown: (size) => Math.min(size - 1, chosen + page()), PageUp: () => Math.max(0, chosen - page()),
  };
  /** The next of the dialog's controls, or the one before. */
  function tab({ shiftKey }: KeyboardEvent) {
    const all = stops().concat(leave.offsetParent ? leave : []);
    const at = all.indexOf(focused() as HTMLElement);
    all[(at + (shiftKey ? all.length - 1 : 1)) % all.length]!.focus();
  }
  const ACTS: Record<string, (e: KeyboardEvent) => void> = { Tab: tab, Escape: close, Enter: (e) => { if (!e.repeat) part.enter(e); } };

  function key(e: KeyboardEvent) {
    if (isButtons(e)) { hush(['Enter', e.key]); return; }
    const inner = part.inner?.();
    if (inner && !isTab(e)) {
      if (e.key === 'Enter') hush(['Enter']);
      inner.key(e);
      return;
    }
    const to = plain(e) ? MOVES[e.key] : undefined;
    const size = part.size();
    if (to && size) { field.focus(); choose(to(size)); }
    ACTS[e.key]?.(e);
    if (e.key in ACTS || to || isMenus(e)) e.preventDefault();
  }

  /** A press on it is as one on another window: the page hears of none, or a link half typed under it would be left. The field keeps the keyboard. */
  function pressed(e: MouseEvent) {
    e.stopImmediatePropagation();
    if (e.target !== field) e.preventDefault();
    if (e.target === box && e.detail < 2) close(); // the panel may have shrunk from under the first click of two
    else if (e.target === field && part.inner?.()) part.leaveInner?.();
  }

  const part = make_({ box, field, list, spot, chosen: () => chosen, choose, hint, say, readLater, readNow, keepHeld, close, back: () => { here.back(); } });
  leave.addEventListener('click', close);
  document.body.append(box);
  try {
    tellPage(spot.element);
    field.focus();
    part.typed();
  } catch (err) {
    close(); // with no keys of its own yet, it would stay
    throw err;
  }
  dialogs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class', 'style', 'open'] });
  open = { look, box, close, key, inner: () => part.inner?.() ?? null, edit, typed: part.typed, taken, pressed };
}

// ---- the keys -------------------------------------------------------------------------------
/** How soon after a dialog closed a key is still the one that closed it, pressed twice, or was meant for it. */
const QUICK = 300;
/** The keys that do nothing until then, whatever is held with them. Any other key pressed ends it, for the writer has gone on, but where `whatever` is said. */
let quiet: { until: number; keys: readonly string[]; whatever: boolean } = { until: 0, keys: [], whatever: false };
export const hush = (keys: readonly string[], whatever = false) => { quiet = { until: performance.now() + QUICK, keys, whatever }; };
function isQuiet(e: KeyboardEvent): boolean {
  if (e.timeStamp >= quiet.until) return false;
  if (quiet.keys.includes(e.key)) return true;
  if (!quiet.whatever) quiet.until = 0;
  return false;
}
/** The keys that are down, and those of them that were as a dialog closed. A key the code presses is neither. */
const down = new Set<string>();
export const held = new Set<string>();
export const codeOf = (e: KeyboardEvent) => e.code || e.key;
const keepHeld = () => { for (const code of down) held.add(code); };
export const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };

/** Whether a key goes no further: it was down as a dialog closed, or is pressed too soon after. */
export function isLeftOver(e: KeyboardEvent): boolean {
  if (!e.isTrusted || /^(?:Shift|Control|Alt|Meta|AltGraph|CapsLock)$/.test(e.key)) return false;
  const code = codeOf(e);
  if (!e.repeat) held.delete(code);
  down.add(code);
  if (!e.repeat && isQuiet(e)) held.add(code);
  return held.has(code);
}

export const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
/** The dialog that waits for an answer, if one does. */
export const asked = (but: Element | null = null) => [...document.querySelectorAll('.modal-backdrop, [aria-modal="true"], dialog:modal')].find((el) => !but?.contains(el) && el.checkVisibility());
/** What NEO gives the keyboard to in a dialog (app/startup.js, dialogify). */
const FIRST_STOP = 'input:not([type=hidden]), select, textarea, .m-ok, button, [tabindex="0"]';

/** The menus at the caret go, as for a press elsewhere. */
export function closeMenus() {
  app.popMenu?.close?.();
  document.querySelector('.spell-menu')?.remove();
}

/** A dialog that a key brings up, and sends away. */
export interface Opener { id: string; words(): string; show(): void }
/** Brings a dialog up in place of any other of ours, or sends it away where it is up. */
export function ask({ id, words, show }: Opener) {
  const was = open?.look.id;
  open?.close();
  if (was === id) return;
  closeMenus();
  if (asked()) return;
  try {
    show();
  } catch (err) {
    failed('opening it', words(), err, id);
  }
}

window.addEventListener('keyup', (e) => {
  open?.inner()?.held(e);
  down.delete(codeOf(e));
  if (held.delete(codeOf(e))) stop(e);
}, true);
// let go in another window, a key is not heard of here
window.addEventListener('blur', (e) => {
  if (e.target !== window) return;
  down.clear();
  open?.inner()?.held(e);
});

// ---- the focus ------------------------------------------------------------------------------
for (const name of ['focus', 'blur', 'focusin', 'focusout']) {
  window.addEventListener(name, (e) => {
    if (!(e.target instanceof Element)) return;
    // a dialog's own is no news to the page, as it opens and closes too
    if (e.target.closest('.palette-over')) e.stopImmediatePropagation();
    // once whoever took it is done, for an editor goes on to put its caret in place
    else if (open && name === 'focusin') queueMicrotask(() => open?.taken());
  }, true);
}

// ---- the second click of a double click -----------------------------------------------------
/** The last press on a dialog. */
let press: { x: number; y: number; at: number } | null = null;
const DOUBLE = 500;
const NEAR = 8;
for (const name of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick']) {
  window.addEventListener(name, (event) => {
    const e = event as MouseEvent;
    // a click made by a key, or by the code, has no place
    if (!e.isTrusted || (e.type === 'click' && !e.detail)) return;
    if (open) {
      press = open.box.contains(e.target as Node) ? { x: e.clientX, y: e.clientY, at: e.timeStamp } : null;
      // NEO takes the keyboard off a button once the mouse is let go (app/startup.js), and the button it finds is under the dialog
      if (press && name === 'mouseup') e.stopImmediatePropagation();
      if (press && name === 'mousedown') open.pressed(e);
    } else if (press && Math.abs(e.clientX - press.x) <= NEAR && Math.abs(e.clientY - press.y) <= NEAR && (e.detail > 1 || e.timeStamp - press.at < DOUBLE)) stop(e);
  }, true);
}

// what is typed in a dialog is nobody else's: to the book, any letter typed ends its redo
for (const name of ['keyup', 'keypress', 'beforeinput', 'input', 'cut', 'copy', 'paste', 'selectionchange']) {
  window.addEventListener(name, (e) => {
    if (!open || (name !== 'selectionchange' && !(e.target instanceof Node && open.box.contains(e.target)))) return;
    e.stopImmediatePropagation();
    if (name === 'beforeinput') open.edit(e as InputEvent);
    if (name === 'input') open.typed();
  }, true);
}
