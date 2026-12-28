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
//   a dialog that comes up while it is open closes it, with nothing run, and has the keyboard.
//
// - As-Another-Window: to the page the palette is as another window come in front of NEO's. What had
//   the focus hears it leave, so what was typed there is saved; and it is still the active element,
//   so nothing takes the writer for gone: a table's cell, a card and a name being typed stay open,
//   and no redraw drops them. Each place of NEO's that is typed in has to bear that anyway.
// - Put-Back-Exactly: closed, the focus, the caret and what was chosen are where they were. While the
//   palette is open its keys, its letters and where its caret is are its own.
// - One-Press-One-Thing: a key that was down as the palette closed does nothing more until it is let
//   go. Esc held would go on to the shelf, and Enter into the text. Nor does a second quick Enter, or
//   the second click of a double click. All else is the writer's from the first key on, a space too.
import { t, why } from '../hoard/say.ts';
import { askFor, type Asks, type Chosen, type NoteChoice } from './choose.ts';
import { lately, listed, withKeys, type Command, type Row } from './commands.ts';
import { answer, fixed, plain, pressed as namesOf, type Here as KeyPlace, type Keyed } from './keys.ts';
import { make } from './make.ts';
import { addSource, anyOwn, commandsAt, inShortcuts, keyOf, onKeys, setKeys, tellKeys } from './own-keys.ts';
import { recorder, type Hint, type Recorder, type Told } from './recorder.ts';
import { MAC, placeWords, type Source, type Spot } from './sources.ts';

const app = window as unknown as {
  neo?: { logError?(text: string): void };
  popMenu?: { close?: (() => void) | null };
  NeoSplit?: { contains(node: Node | null): boolean };
  toast?(text: string, ms: number): void;
};
const LATELY = 'neo.palette.lately';
const SAY_AFTER = 400;
const TELL_FOR = 8000;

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
const activeNow = Object.getOwnPropertyDescriptor(Document.prototype, 'activeElement')!.get!;
/** What has the keyboard, whatever the page is told of it. */
const focused = () => activeNow.call(document) as Element | null;

/** While the palette is open, the page is told that the writer is still in `element`. */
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

function placeOf(node: Node | null): KeyPlace {
  const element = node instanceof Element ? node : node?.parentElement ?? null;
  if (element?.closest('#chapters .chapter-body')) return 'words';
  return element?.closest('#notes-page') || app.NeoSplit?.contains(element) ? 'note' : 'elsewhere';
}

function spotNow(): Spot {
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
function failed(what: string, command: string, err: unknown) {
  app.neo?.logError?.(`palette: ${what}: ${err instanceof Error ? err.stack : String(err)}`);
  app.toast?.(t('{command} did not work: {why}. Try again.', { command, why: why(err) }), TELL_FOR);
}

const tell = ({ words }: Command, what: string) => { app.toast?.(`${words}: ${what}`, TELL_FOR); };
/** Does what a command does. The writer has to be where it works. */
function carryOut(command: Command) {
  (async () => {
    const said = await command.run();
    if (typeof said === 'string') tell(command, said);
  })().catch((err: unknown) => { failed(command.id, command.words, err); });
}

// ---- the dialog -----------------------------------------------------------------------------
/** Its key, which is also the way to another; plain, where it keeps the one it has. */
function drawKey({ words, key, own, ...command }: Keyed): HTMLElement {
  const cell = make('span', 'palette-key-cell', '', { role: 'gridcell' });
  const keys = key && withKeys(key, MAC);
  if (fixed({ key: command.first }, MAC)) {
    cell.append(make('kbd', '', keys!));
    return cell;
  }
  const button = make('button', 'palette-key', keys ? '' : t('Set key'), { type: 'button', tabindex: '-1' });
  if (keys) button.append(make('kbd', '', keys), own ? ` ${t('(yours)')}` : '');
  button.setAttribute('aria-label', keys ? t('Change the key of {command}, now {keys}', { command: words, keys: button.textContent }) : t('Set key: {command}', { command: words }));
  cell.append(button);
  return cell;
}

function drawRow({ command, ranges }: Row<Keyed>, index: number, asks: Asks | null): HTMLElement {
  const el = make('div', 'palette-row', '', { id: `palette-row-${index}`, 'data-id': command.id, role: 'row', 'aria-selected': 'false' });
  const words = make('span', 'palette-words', '', { role: 'gridcell', ...(command.blocked && { 'aria-disabled': 'true' }) });
  let at = 0;
  for (const [from, to] of ranges) {
    words.append(command.words.slice(at, from), make('b', '', command.words.slice(from, to)));
    at = to;
  }
  words.append(command.words.slice(at));
  el.append(words);
  if (asks) {
    const place = asks.place(command.id);
    if (place) el.append(' ', place);
    return el;
  }
  const where = placeWords(command);
  if (where) el.append(' ', make('span', 'palette-place', where, { role: 'gridcell' }));
  el.append(' ', drawKey(command));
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

const isTab = (e: KeyboardEvent) => e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey;
/** A button with the keyboard has these two to itself. */
const isButtons = (e: KeyboardEvent) => e.target instanceof HTMLButtonElement && plain(e) && (e.key === 'Enter' || e.key === ' ');
/** A key of the menu's, which would work on what is under the palette: any but those of the field's text, and to close NEO. */
const isMenus = (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.altKey && !/^(?:[acvxqw]|Backspace|Delete|Home|End|Arrow.*)$/i.test(e.key);

interface Open { close(): void; key(e: KeyboardEvent): void; recording(): Recorder | null; edit(e: InputEvent): void; typed(): void; taken(): void; pressed(e: MouseEvent): void; box: HTMLElement }
let open: Open | null = null;

/** The window, on the commands, or on something else that is asked (choose.ts). */
function openPalette(asks: Asks | null = null): Open {
  let here = hereNow();
  const { spot } = here;
  let commands = commandsAt(spot);
  const box = make('div', 'modal-backdrop', '', { id: 'command-palette' });
  const dialog = make('div', 'palette', '', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'palette-name' });
  const top = make('div', 'palette-top');
  const leave = make('button', 'm-cancel btn-quiet', t('Close'), { type: 'button' });
  top.append(make('label', '', asks?.name ?? t('Run a command'), { id: 'palette-name', for: 'palette-field' }), ...(asks ? [] : [make('kbd', '', withKeys('CmdOrCtrl+P', MAC))]), leave);
  const field = make('input', 'palette-field', '', {
    id: 'palette-field', type: 'text', role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'palette-list', 'aria-autocomplete': 'list', 'aria-haspopup': 'grid',
    'aria-describedby': 'palette-why', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false',
  });
  const list = make('div', 'palette-list', '', { id: 'palette-list', role: 'grid', 'aria-labelledby': 'palette-name' });
  const foot = make('div', 'palette-foot');
  const reason = make('p', 'palette-why', '', { id: 'palette-why', role: 'status' });
  const hints = make('p', 'palette-hints', '', { 'aria-hidden': 'true' });
  const LIST: Hint[] = [['↑ ↓', t('Move')], ['Enter', asks?.act ?? t('Run')], ...(asks ? [] : [[withKeys('CmdOrCtrl+Enter', MAC), t('Set its key')] satisfies Hint]), ['Esc', t('Close')]];
  const hint = (now: Hint[]) => {
    hints.replaceChildren(...now.flatMap(([pressed, does]) => {
      const one = make('span', '');
      one.append(make('kbd', '', pressed), ` ${does}`);
      return [one, ' '];
    }));
  };
  const count = make('p', 'palette-count', '', { role: 'status' });
  foot.append(reason, hints);
  dialog.append(top, field, list, foot, count);
  box.append(dialog);

  let rows: Row<Keyed>[] = [];
  let chosen = -1;
  let recording: Recorder | null = null;
  let told: Told | null = null;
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
  const rowOf = (id: string) => list.querySelector<HTMLElement>(`.palette-row[data-id="${CSS.escape(id)}"]`);
  /** Says it in the foot, again though it says the same. */
  function say(text: string) {
    reason.textContent = '';
    requestAnimationFrame(() => { reason.textContent = text; });
  }

  function draw() {
    const groups = asks?.listed(field.value) ?? listed(commands, field.value, readLately());
    rows = groups.flatMap((group) => group.rows);
    list.replaceChildren(...groups.map((group) => {
      const name = GROUPS[group.name]();
      const el = make('div', 'palette-group', '', { role: 'rowgroup', 'aria-label': name || (asks?.name ?? t('All commands')) });
      if (name) el.append(make('div', 'palette-head', name, { 'aria-hidden': 'true' }));
      el.append(...group.rows.map((row) => drawRow(row, rows.indexOf(row), asks)));
      return el;
    }));
    const none = asks ? asks.none(field.value) : rows.length ? '' : t('No command has those letters. Try fewer.');
    if (none) list.prepend(make('p', 'palette-none', none));
    hint(LIST);
    if (told) tellIn(rowOf(told.id));
    choose(0);
    // once the typing stops, so each letter is not read over by a number
    clearTimeout(saying);
    saying = setTimeout(() => { count.textContent = none || (asks?.counted(rows.length) ?? t('{n} commands', { n: rows.length })); }, SAY_AFTER);
  }

  /** What was done in a row, and the way back. */
  function tellIn(row: HTMLElement | null) {
    const undo = make('button', '', t('Undo'), { type: 'button', tabindex: '-1' });
    undo.addEventListener('click', (e) => { if (e.detail < 2) putBack(); });
    const cell = make('p', 'palette-told', told!.text, { role: 'gridcell' });
    cell.append(' ', undo);
    row?.append(cell);
  }
  function putBack() {
    const { id, before } = told!;
    setKeys(before).then(() => { back(id, null, t('Undone.')); }, (err: unknown) => { failed('undo of a key', t('Undo'), err); });
  }

  /** The part of a row that gives it a key. A row that keeps the one it has says so. */
  function record(command: Keyed | undefined) {
    if (!command) return;
    const kept = fixed({ key: command.first }, MAC);
    if (kept) { say(kept); return; }
    const row = rowOf(command.id)!;
    const now = recorder(command, commands, {
      cancel: () => { back(command.id); },
      set: (done) => { if (recording === now) back(command.id, done, done.text); },
      state(hints, taken) {
        hint(hints);
        for (const el of list.querySelectorAll('.palette-clash')) el.classList.remove('palette-clash');
        for (const { id } of taken) rowOf(id)?.classList.add('palette-clash');
      },
    });
    recording = now;
    reason.textContent = '';
    row.querySelector('.palette-told')?.remove();
    const button = row.querySelector('.palette-key')!;
    if (!command.key) button.textContent = t('No key yet');
    row.append(now.el);
    now.input.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest' });
    keepHeld();
  }
  /** The list again, on the same row, with the keys as they are now. */
  function back(id: string | undefined, done = told, said = '') {
    if (!box.isConnected) return; // closed before the disk had answered
    const top = list.scrollTop;
    if (recording) field.focus({ preventScroll: true });
    recording = null;
    told = done;
    commands = commandsAt(spot);
    draw();
    list.scrollTop = top;
    choose(Math.max(0, rows.findIndex(({ command }) => command.id === id)));
    if (said) { clearTimeout(saying); count.textContent = said; }
    keepHeld();
  }

  function run(row: Row | undefined) {
    if (!row) return;
    const { command } = row;
    if (command.blocked) { say(command.blocked); return; }
    if (!asks) keepLately(command.id);
    close();
    hush(['Enter']);
    carryOut(command);
  }

  function goAway() {
    clearTimeout(saying);
    dialogs.disconnect();
    onKeys(() => {});
    open = null;
    keepHeld();
    untellPage();
    box.remove();
    asks?.gone();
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
    // the letters on their way to the palette say nothing of who the Enter after them is for
    hush(['Enter', ' '], true);
    if (at instanceof HTMLElement && to.contains(at)) at.focus({ preventScroll: true });
    else to.querySelector<HTMLElement>(FIRST_STOP)?.focus({ preventScroll: true });
  }
  const dialogs = new MutationObserver(() => { const to = open && asked(box); if (to) giveWay(to); });

  /** Something under the palette took the focus, as what is drawn again does for what had it. It is where the writer goes back to, and the palette goes on. */
  function taken() {
    if (box.contains(focused()) || asked(box)) return; // a dialog is given way to, and at once
    here = hereNow();
    tellPage(here.spot.element);
    (recording?.input ?? field).focus({ preventScroll: true });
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
  /** The next of the palette's controls, or the one before. */
  function tab({ shiftKey }: KeyboardEvent) {
    const stops = (recording ? [recording.input, ...recording.el.querySelectorAll('button')] : [field, ...list.querySelectorAll<HTMLElement>('[aria-selected="true"] button')]).concat(leave.offsetParent ? leave : []);
    const at = stops.indexOf(focused() as HTMLElement);
    stops[(at + (shiftKey ? stops.length - 1 : 1)) % stops.length]!.focus();
  }
  const ACTS: Record<string, (e: KeyboardEvent) => void> = {
    Tab: tab,
    Escape: close,
    Enter: (e) => {
      if (e.repeat) return;
      if (plain(e)) run(rows[chosen]);
      else if (!asks && (MAC ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey) record(rows[chosen]?.command);
    },
  };

  function key(e: KeyboardEvent) {
    if (isButtons(e)) { hush(['Enter', e.key]); return; }
    if (recording && !isTab(e)) {
      if (e.key === 'Enter') hush(['Enter']);
      recording.key(e);
      return;
    }
    const to = plain(e) ? MOVES[e.key] : undefined;
    const act = ACTS[e.key];
    if (to && rows.length) { field.focus(); choose(to()); }
    act?.(e);
    if (e.key in ACTS || to || isMenus(e)) e.preventDefault();
  }

  /** A press on it is as one on another window: the page hears of none, or a link half typed under it would be left. The field keeps the keyboard. */
  function pressed(e: MouseEvent) {
    e.stopImmediatePropagation();
    if (e.target !== field) e.preventDefault();
    if (e.target === box && e.detail < 2) close(); // the panel may have shrunk from under the first click of two
    else if (e.target === field && recording) back(recording.id);
  }

  leave.addEventListener('click', close);
  list.addEventListener('click', (e) => {
    const on = e.target as Element;
    const el = on.closest('.palette-row');
    // the second click of a double click is on what the first one brought
    if (!el || e.detail > 1 || on.closest('.palette-record, .palette-told')) return;
    const at = [...list.querySelectorAll('.palette-row')].indexOf(el);
    const forKey = on.closest('.palette-key');
    if (recording) {
      const same = recording.id === rows[at]!.command.id;
      if (!same) back(recording.id);
      if (same || !forKey) return;
    }
    choose(at);
    if (forKey) record(rows[at]!.command);
    else run(rows[at]);
  });
  document.body.append(box);
  try {
    tellPage(spot.element);
    field.focus();
    draw();
  } catch (err) {
    close(); // with no keys of its own yet, it would stay
    throw err;
  }
  onKeys(() => { if (!recording) back(rows[chosen]?.command.id); });
  dialogs.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'class', 'style', 'open'] });
  return { close, key, recording: () => recording, edit, typed: draw, taken, pressed, box };
}

// ---- the keys -------------------------------------------------------------------------------
/** How soon after the palette closed a key is still the one that closed it, pressed twice, or was meant for it. */
const QUICK = 300;
/** The keys that do nothing until then. Any other key pressed ends it, for the writer has gone on, but where `whatever` is said. */
let quiet: { until: number; keys: readonly string[]; whatever: boolean } = { until: 0, keys: [], whatever: false };
const hush = (keys: readonly string[], whatever = false) => { quiet = { until: performance.now() + QUICK, keys, whatever }; };
function isQuiet(e: KeyboardEvent): boolean {
  if (e.timeStamp >= quiet.until) return false;
  if (plain(e) && quiet.keys.includes(e.key)) return true;
  if (!quiet.whatever) quiet.until = 0;
  return false;
}
/** The keys that are down, and those of them that were as the palette closed. A key the code presses is neither. */
const down = new Set<string>();
const held = new Set<string>();
const codeOf = (e: KeyboardEvent) => e.code || e.key;
const keepHeld = () => { for (const code of down) held.add(code); };
const stop = (e: Event) => { e.preventDefault(); e.stopImmediatePropagation(); };

/** Whether a key goes no further: it was down as the palette closed, or is pressed too soon after. */
function isLeftOver(e: KeyboardEvent): boolean {
  if (!e.isTrusted || /^(?:Shift|Control|Alt|Meta|AltGraph|CapsLock)$/.test(e.key)) return false;
  const code = codeOf(e);
  if (!e.repeat) held.delete(code);
  down.add(code);
  if (!e.repeat && isQuiet(e)) held.add(code);
  return held.has(code);
}

const isPaletteKey = (e: KeyboardEvent) => (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey
  && (e.key.toLowerCase() === 'p' || (e.code === 'KeyP' && !/^[a-z]$/i.test(e.key)));
const composing = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;
/** The dialog that waits for an answer, if one does. */
const asked = (but: Element | null = null) => [...document.querySelectorAll('.modal-backdrop, [aria-modal="true"], dialog:modal')].find((el) => !but?.contains(el) && el.checkVisibility());
/** What NEO gives the keyboard to in a dialog (app/startup.js, dialogify). */
const FIRST_STOP = 'input:not([type=hidden]), select, textarea, .m-ok, button, [tabindex="0"]';

/** The menus at the caret go, as for a press elsewhere. */
function closeMenus() {
  app.popMenu?.close?.();
  document.querySelector('.spell-menu')?.remove();
}

function ask(e: KeyboardEvent) {
  stop(e);
  if (e.repeat) return;
  if (open) { open.close(); return; }
  closeMenus();
  if (asked()) return;
  try {
    open = openPalette();
  } catch (err) {
    failed('opening it', t('Run a command'), err);
  }
}

// ---- the writer's own keys ------------------------------------------------------------------
/** A press no command could have: a letter, or a key that moves the caret, with nothing held. */
const isTyping = (e: KeyboardEvent) => !e.ctrlKey && !e.metaKey && !e.altKey && !/^(?:F\d+|Enter)$/.test(e.key);
/** Vim's two for half a screen, while its keys move about (app/vim.js): what they did for a command they never did there. */
const isVims = (e: KeyboardEvent) => e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && /^[du]$/i.test(e.key) && document.body.classList.contains('vim-nav');
/** Why a command can't run just now. Under a dialog nothing can, but on words in the dialog itself. */
function whyNot(command: Command): string | null {
  const inDialog = command.place === 'text' || (command.onWords && !command.blocked);
  return !inDialog && asked() ? t('Close the window that is open first.') : command.blocked;
}

/**
 * Does what a key of the writer's own asks for, as choosing the command in the palette does: where
 * the caret is, and saying why where it can't be done. The key a command had is swallowed, so that
 * neither NEO, the browser nor the menu acts on it. False for any other key, which goes on.
 * While Vim keys move about it is the same, as it is for NEO's own keys with Ctrl: they are a command's.
 */
function ownKey(e: KeyboardEvent): boolean {
  if (!e.isTrusted || isTyping(e) || !anyOwn()) return false; // one the code presses is a command at work
  const spot = spotNow();
  const asks = answer(commandsAt(spot), namesOf(e, MAC), placeOf(spot.element), MAC);
  if (!asks || (asks === 'dead' && isVims(e))) return false;
  stop(e);
  const once = () => { held.add(codeOf(e)); }; // till it is let go
  if (asks === 'dead') { once(); return true; }
  closeMenus();
  // what stood in the way may have been one of them
  const command = commandsAt(spotNow()).find(({ id }) => id === asks.id) ?? asks;
  const why = whyNot(command);
  // held down, a command with a key of NEO's goes on, as it does by that one; no other ever did
  if (why || !command.first) once();
  if (why) tell(command, why);
  else carryOut(command);
  return true;
}

window.addEventListener('keydown', (e) => {
  if (isLeftOver(e)) { stop(e); return; }
  if (composing(e)) { if (open) e.stopImmediatePropagation(); return; }
  if (isPaletteKey(e) && !open?.recording()) { ask(e); return; }
  if (!open) { ownKey(e); return; }
  e.stopImmediatePropagation();
  open.key(e);
}, true);

window.addEventListener('keyup', (e) => {
  open?.recording()?.held(e);
  down.delete(codeOf(e));
  if (held.delete(codeOf(e))) stop(e);
}, true);
// let go in another window, a key is not heard of here
window.addEventListener('blur', (e) => {
  if (e.target !== window) return;
  down.clear();
  open?.recording()?.held(e);
});

// ---- the focus ------------------------------------------------------------------------------
for (const name of ['focus', 'blur', 'focusin', 'focusout']) {
  window.addEventListener(name, (e) => {
    if (!(e.target instanceof Element)) return;
    // the palette's own is no news to the page, as it opens and closes too
    if (e.target.closest('#command-palette')) e.stopImmediatePropagation();
    // once whoever took it is done, for an editor goes on to put its caret in place
    else if (open && name === 'focusin') queueMicrotask(() => open?.taken());
  }, true);
}

// ---- the second click of a double click -----------------------------------------------------
/** The last press on the palette. */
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
      // NEO takes the keyboard off a button once the mouse is let go (app/startup.js), and the button it finds is under the palette
      if (press && name === 'mouseup') e.stopImmediatePropagation();
      if (press && name === 'mousedown') open.pressed(e);
    } else if (press && Math.abs(e.clientX - press.x) <= NEAR && Math.abs(e.clientY - press.y) <= NEAR && (e.detail > 1 || e.timeStamp - press.at < DOUBLE)) stop(e);
  }, true);
}

// what is typed in the palette is nobody else's: to the book, any letter typed ends its redo
for (const name of ['keyup', 'keypress', 'beforeinput', 'input', 'cut', 'copy', 'paste', 'selectionchange']) {
  window.addEventListener(name, (e) => {
    if (!open || (name !== 'selectionchange' && !(e.target instanceof Node && open.box.contains(e.target)))) return;
    e.stopImmediatePropagation();
    if (name === 'beforeinput') open.edit(e as InputEvent);
    if (name === 'input') open.typed();
  }, true);
}

/** Asks the writer for one note of a few, or for a new one; null where they leave it, or a dialog has their answer first. */
function chooseNote(choice: NoteChoice): Promise<Chosen | null> {
  const { asks, answer } = askFor(choice);
  open?.close();
  closeMenus();
  if (asked()) asks.gone();
  else open = openPalette(asks);
  return answer;
}

/** For a plugin: more commands, asked for each time the palette opens, and the keys of those it declares in its plugin.json. */
export interface NeoPalette {
  add(source: Source, keysById?: Record<string, string>): void;
  /** NEO's page has read the library anew (app/shelf.js, app/saving.js). */
  readKeys(): void;
  /** What the shortcuts window shows (app/menu.js), with the writer's keys in it. */
  inShortcuts: typeof inShortcuts;
  /** For words that name a command's key. */
  keyOf: typeof keyOf;
  chooseNote: typeof chooseNote;
}
declare global {
  interface Window { NeoPalette?: NeoPalette }
}
const palette: NeoPalette = { add: (source, keysById = {}) => { addSource(source, keysById); }, readKeys: tellKeys, inShortcuts, keyOf, chooseNote };
window.NeoPalette = Object.freeze(palette);
