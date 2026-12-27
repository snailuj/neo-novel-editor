// The command palette: Ctrl+P (Cmd+P on a Mac) lists every command NEO has, and a few letters and
// Enter run one. It comes up over the shelf, a book, the notes or a field being typed in, and the
// writer is put back exactly there before anything runs.
//
//   the palette is | Ctrl+P    | letters     | up, down  | Enter, a click        | Esc, outside, Close
//   closed         | opens (1) |             |           |                       |
//   open, a row    | closes    | the best is | the next, | closes, puts back,    | closes, puts back
//     that can run |           | chosen      | and round | runs; a failure told  |
//   open, a row    | closes    | the same    | the same  | nothing: the line     | the same
//     that can't   |           |             |           | under the list is why |
//   open, no rows  | closes    | the same    | nothing   | nothing               | the same
//
//   (1) not over a dialog that waits for an answer, where the key does nothing at all: a browser
//       would print. A menu open at the caret closes first.
//
// - Put-Back-Exactly: the focus moves without the app hearing of it, so a name being typed is not
//   taken as finished, a table's cell stays open and no note is saved half way. While the palette is
//   open its keys, its letters and where its caret is are its own.
// - One-Press-One-Thing: a key held down as the palette opens or closes does nothing more until it
//   is let go. Esc held would go on to the shelf, and Enter into the text.
import { t, why } from '../hoard/say.ts';
import { lately, listed, withKeys, type Command, type Row } from './commands.ts';
import { MAC, ownSources, type Source, type Spot } from './sources.ts';

const app = window as unknown as {
  neo?: { logError?(text: string): void };
  popMenu?: { close?: (() => void) | null };
  toast?(text: string, ms: number): void;
};
const LATELY = 'neo.palette.lately';
const SAY_AFTER = 400;
const TELL_FOR = 8000;

const sources: Source[] = [...ownSources];
/** The keys of commands whose own list has none, by id. */
const keys = new Map<string, string>();

// ---- what was used lately, on this computer -----------------------------------------------
function readLately(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(LATELY) ?? '[]');
    return Array.isArray(kept) ? kept.filter((id) => typeof id === 'string') : [];
  } catch (err) {
    console.warn('palette: what was used lately did not read', err);
    return [];
  }
}
function keepLately(id: string) {
  try {
    localStorage.setItem(LATELY, JSON.stringify(lately(readLately(), id)));
  } catch (err) {
    console.warn('palette: what was used lately was not kept', err);
  }
}

// ---- where the writer is, and back there ----------------------------------------------------
let moving = false;
function quietly(move: () => void) {
  moving = true;
  try { move(); } finally { moving = false; }
}
for (const name of ['focus', 'blur', 'focusin', 'focusout']) {
  window.addEventListener(name, (e) => { if (moving && e.target instanceof Node) e.stopImmediatePropagation(); }, true);
}

const isField = (el: Element | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.selectionStart !== null);

function hereNow(): { spot: Spot; back(): void } {
  const element = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const field = isField(element);
  const selection = getSelection()!;
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  return {
    spot: {
      element,
      typing: field ? !element.readOnly && !element.disabled : !!element?.isContentEditable,
      chosen: field ? element.selectionStart !== element.selectionEnd : !selection.isCollapsed,
    },
    back() {
      element?.focus({ preventScroll: true });
      if (field) return; // it keeps its own caret
      if (anchorNode?.isConnected && focusNode?.isConnected) selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
      else selection.removeAllRanges();
    },
  };
}

// ---- the dialog -----------------------------------------------------------------------------
const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = '', attributes: Record<string, string> = {}): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  return el;
};

function placeWords({ place }: Command): string {
  if (place === 'book') return t('In a book');
  if (place === 'books') return t('In Books');
  return place === 'note' ? t('In a note') : '';
}

function drawRow({ command, ranges }: Row, index: number): HTMLElement {
  const el = make('div', 'palette-row', '', { id: `palette-row-${index}`, role: 'option', 'aria-selected': 'false', ...(command.blocked && { 'aria-disabled': 'true' }) });
  const words = make('span', 'palette-words');
  let at = 0;
  for (const [from, to] of ranges) {
    words.append(command.words.slice(at, from), make('b', '', command.words.slice(from, to)));
    at = to;
  }
  words.append(command.words.slice(at));
  el.append(words);
  const where = placeWords(command);
  if (where) el.append(' ', make('span', 'palette-place', where));
  if (command.key) el.append(' ', make('kbd', '', withKeys(command.key, MAC)));
  return el;
}

const GROUPS = { lately: () => t('Used lately'), all: () => t('All commands'), found: () => '' };

const LAST_WORD = /\S*\s*$/;
const NEXT_WORD = /^\s*\S*/;
/** What each kind of delete takes from before the caret, and from after it. */
const DELETES: Record<string, (before: string, after: string) => [string, string]> = {
  deleteByCut: () => ['', ''],
  deleteContentBackward: (before) => [Array.from(before).at(-1) ?? '', ''],
  deleteContentForward: (_before, after) => ['', Array.from(after)[0] ?? ''],
  deleteWordBackward: (before) => [LAST_WORD.exec(before)![0], ''],
  deleteWordForward: (_before, after) => ['', NEXT_WORD.exec(after)![0]],
  deleteSoftLineBackward: (before) => [before, ''],
  deleteHardLineBackward: (before) => [before, ''],
};

const plain = (e: KeyboardEvent) => !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
/** A key of the menu's, which would work on what is under the palette: any but those of the field's text, and to close NEO. */
const isMenus = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey && !/^(?:[acvxqw]|Backspace|Delete|Home|End|Arrow.*)$/i.test(e.key);

interface Open { close(): void; key(e: KeyboardEvent): void; edit(e: InputEvent): void; typed(): void; box: HTMLElement }
let open: Open | null = null;

function openPalette(): Open {
  const { spot, back } = hereNow();
  const commands = sources.flatMap((source) => source(spot)).map((command) => ({ ...command, key: command.key ?? keys.get(command.id) ?? null }));
  const box = make('div', 'modal-backdrop', '', { id: 'command-palette' });
  const dialog = make('div', 'palette', '', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'palette-name' });
  const top = make('div', 'palette-top');
  const leave = make('button', 'm-cancel btn-quiet', t('Close'), { type: 'button' });
  top.append(make('label', '', t('Run a command'), { id: 'palette-name', for: 'palette-field' }), make('kbd', '', withKeys('CmdOrCtrl+P', MAC)), leave);
  const field = make('input', 'palette-field', '', {
    id: 'palette-field', type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', 'aria-autocomplete': 'list',
    'aria-describedby': 'palette-why', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  const list = make('div', 'palette-list', '', { id: 'palette-list', role: 'listbox', 'aria-labelledby': 'palette-name' });
  const foot = make('div', 'palette-foot');
  const reason = make('p', 'palette-why', '', { id: 'palette-why', role: 'status' });
  const hints = make('p', 'palette-hints', '', { 'aria-hidden': 'true' });
  for (const [pressed, does] of [['↑ ↓', t('Move')], ['Enter', t('Run')], ['Esc', t('Close')]]) hints.append(make('kbd', '', pressed), ` ${does} `);
  const count = make('p', 'palette-count', '', { role: 'status' });
  foot.append(reason, hints);
  dialog.append(top, field, list, foot, count);
  box.append(dialog);

  let rows: Row[] = [];
  let chosen = -1;
  let saying: ReturnType<typeof setTimeout> | undefined;

  function choose(index: number) {
    list.querySelector('[aria-selected="true"]')?.setAttribute('aria-selected', 'false');
    chosen = rows.length ? index : -1;
    const el = document.getElementById(`palette-row-${chosen}`);
    el?.setAttribute('aria-selected', 'true');
    // the first row brings the name of its group into sight too
    if (chosen === 0) list.scrollTop = 0;
    else el?.scrollIntoView({ block: 'nearest' });
    if (el) field.setAttribute('aria-activedescendant', el.id);
    else field.removeAttribute('aria-activedescendant');
    reason.textContent = rows[chosen]?.command.blocked ?? '';
  }

  function draw() {
    const groups = listed(commands, field.value, readLately());
    rows = groups.flatMap((group) => group.rows);
    list.replaceChildren(...groups.map((group) => {
      const name = GROUPS[group.name]();
      const el = make('div', 'palette-group', '', { role: 'group', 'aria-label': name || t('All commands') });
      if (name) el.append(make('div', 'palette-head', name, { 'aria-hidden': 'true' }));
      el.append(...group.rows.map((row) => drawRow(row, rows.indexOf(row))));
      return el;
    }));
    if (!rows.length) list.append(make('p', 'palette-none', t('No command has those letters. Try fewer.')));
    choose(0);
    // once the typing stops, so each letter is not read over by a number
    clearTimeout(saying);
    saying = setTimeout(() => { count.textContent = rows.length ? t('{n} commands', { n: rows.length }) : list.textContent; }, SAY_AFTER);
  }

  function run(row: Row | undefined) {
    if (!row) return;
    const { command } = row;
    if (command.blocked) {
      // said again, though it says the same
      reason.textContent = '';
      requestAnimationFrame(() => { reason.textContent = command.blocked; });
      return;
    }
    keepLately(command.id);
    close();
    (async () => {
      const said = await command.run();
      if (typeof said === 'string') app.toast?.(`${command.words}: ${said}`, TELL_FOR);
    })().catch((err: unknown) => {
      app.neo?.logError?.(`palette: ${command.id}: ${err instanceof Error ? err.stack : String(err)}`);
      app.toast?.(t('{command} did not work: {why}. Try again.', { command: command.words, why: why(err) }), TELL_FOR);
    });
  }

  function close() {
    clearTimeout(saying);
    open = null;
    quietly(() => { box.remove(); back(); });
  }

  /** Types in the field without the browser: it has one history for the whole page, where a letter typed here would end the redo of the text under the palette. */
  function edit(e: InputEvent) {
    const [from, to] = [field.selectionStart!, field.selectionEnd!];
    const taken = DELETES[e.inputType];
    const typed = e.inputType.startsWith('insert') ? (e.data ?? '').replace(/\s+/g, ' ') : null;
    if (e.isComposing || (typed === null && !taken)) return;
    e.preventDefault();
    const [before, after] = from === to && taken ? taken(field.value.slice(0, from), field.value.slice(to)) : ['', ''];
    field.setRangeText(typed ?? '', from - before.length, to + after.length, 'end');
    draw();
  }

  const page = () => Math.max(1, Math.floor(list.clientHeight / (list.querySelector<HTMLElement>('.palette-row')?.offsetHeight ?? 44)) - 1);
  const MOVES: Record<string, () => number> = {
    ArrowDown: () => (chosen + 1) % rows.length, ArrowUp: () => (chosen + rows.length - 1) % rows.length,
    Home: () => 0, End: () => rows.length - 1,
    PageDown: () => Math.min(rows.length - 1, chosen + page()), PageUp: () => Math.max(0, chosen - page()),
  };
  const ACTS: Record<string, (e: KeyboardEvent) => void> = {
    Tab: (e) => { (e.target === field && leave.offsetParent ? leave : field).focus(); },
    Escape: (e) => { swallow(e); close(); },
    Enter: (e) => { swallow(e); if (!e.repeat && plain(e)) run(rows[chosen]); },
  };

  function key(e: KeyboardEvent) {
    if (e.target === leave && (e.key === 'Enter' || e.key === ' ')) return;
    const to = plain(e) ? MOVES[e.key] : undefined;
    const act = ACTS[e.key];
    if (to && rows.length) choose(to());
    act?.(e);
    if (e.key in ACTS || to || isMenus(e)) e.preventDefault();
  }

  leave.addEventListener('click', close);
  // a press beside the dialog clicks Close (app/core.js), and is no press on what is under it
  box.addEventListener('mousedown', (e) => { if (e.target === box) e.preventDefault(); });
  // the field keeps the keyboard through a press on the list
  list.addEventListener('mousedown', (e) => { e.preventDefault(); });
  list.addEventListener('click', (e) => {
    const el = (e.target as Element).closest('.palette-row');
    if (!el) return;
    choose([...list.querySelectorAll('.palette-row')].indexOf(el));
    run(rows[chosen]);
  });
  quietly(() => { document.body.append(box); field.focus(); });
  draw();
  return { close, key, edit, typed: draw, box };
}

// ---- the keys -------------------------------------------------------------------------------
/** The key that opened or closed the palette, until it is let go. */
let held: string | null = null;
const swallow = (e: KeyboardEvent) => { held = e.code || e.key; };

const isPaletteKey = (e: KeyboardEvent) => (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey
  && (e.key.toLowerCase() === 'p' || (e.code === 'KeyP' && !/^[a-z]$/i.test(e.key)));
const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
/** A dialog waits for an answer. */
const asked = () => [...document.querySelectorAll('.modal-backdrop, [aria-modal="true"]')].some((el) => el.checkVisibility());

function ask(e: KeyboardEvent) {
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.repeat) return;
  if (open) { open.close(); return; }
  app.popMenu?.close?.();
  document.querySelector('.spell-menu')?.remove();
  if (asked()) return;
  open = openPalette();
}

window.addEventListener('keydown', (e) => {
  if (held && e.repeat && held === (e.code || e.key)) {
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  held = null;
  if (composing(e)) { if (open) e.stopImmediatePropagation(); return; }
  if (isPaletteKey(e)) { ask(e); return; }
  if (!open) return;
  e.stopImmediatePropagation();
  open.key(e);
}, true);

// what is typed in the palette is nobody else's: to the book, any letter typed ends its redo
for (const name of ['keyup', 'keypress', 'beforeinput', 'input', 'cut', 'copy', 'paste', 'selectionchange']) {
  window.addEventListener(name, (e) => {
    if (!open || (name !== 'selectionchange' && !(e.target instanceof Node && open.box.contains(e.target)))) return;
    e.stopImmediatePropagation();
    if (name === 'beforeinput') open.edit(e as InputEvent);
    if (name === 'input') open.typed();
  }, true);
}

/** For a plugin: more commands, asked for each time the palette opens, and the keys of those it declares in its plugin.json. */
export interface NeoPalette { add(source: Source, keysById?: Record<string, string>): void }
declare global {
  interface Window { NeoPalette?: NeoPalette }
}
const palette: NeoPalette = {
  add(source, keysById = {}) {
    sources.push(source);
    for (const [id, key] of Object.entries(keysById)) keys.set(id, key);
  },
};
window.NeoPalette = Object.freeze(palette);
