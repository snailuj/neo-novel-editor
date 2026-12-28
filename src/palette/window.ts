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
// How it stands over the page, and goes away again, is over.ts.
import { t } from '../hoard/say.ts';
import { choosing, type Choosing } from './choose.ts';
import { lately, listed, withKeys, type Command, type Row } from './commands.ts';
import { GO_KEY, goTo, takeNotes, type Notes, type Went } from './go-to.ts';
import { answer, fixed, plain, pressed as namesOf, same, type Keyed } from './keys.ts';
import { make } from './make.ts';
import { addSource, anyOwn, commandsAt, inShortcuts, keyOf, onKeys, setKeys, tellKeys } from './own-keys.ts';
import { placeOf, spotNow } from './here.ts';
import { ask, asked, closeMenus, codeOf, composing, failed, held, hush, isLeftOver, openNow, openOver, stop, toast, type Frame, type Hint, type Opener } from './over.ts';
import { recorder, type Recorder, type Told } from './recorder.ts';
import { MAC, placeWords, type Source } from './sources.ts';

const LATELY = 'neo.palette.lately';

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

const tell = ({ words }: Command, what: string) => { toast(`${words}: ${what}`); };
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

function drawRow({ command, ranges }: Row<Keyed>, index: number): HTMLElement {
  const el = make('div', 'palette-row', '', { id: `palette-row-${index}`, 'data-id': command.id, role: 'row', 'aria-selected': 'false' });
  const words = make('span', 'palette-words', '', { role: 'gridcell', ...(command.blocked && { 'aria-disabled': 'true' }) });
  let at = 0;
  for (const [from, to] of ranges) {
    words.append(command.words.slice(at, from), make('b', '', command.words.slice(from, to)));
    at = to;
  }
  words.append(command.words.slice(at));
  el.append(words);
  const where = placeWords(command);
  if (where) el.append(' ', make('span', 'palette-place', where, { role: 'gridcell' }));
  el.append(' ', drawKey(command));
  return el;
}

const GROUPS = { lately: () => t('Used lately'), all: () => t('All commands'), found: () => '' };

const LIST: () => Hint[] = () => [['↑ ↓', t('Move')], ['Enter', t('Run')], [withKeys('CmdOrCtrl+Enter', MAC), t('Set its key')], ['Esc', t('Close')]];

const openPalette = () => { openOver({ id: 'palette', box: 'command-palette', name: t('Run a command'), key: 'CmdOrCtrl+P', list: 'grid' }, commandList); };
function commandList({ box, field, list, spot, chosen, choose, hint, say, readLater, readNow, keepHeld, close }: Frame) {
  let commands = commandsAt(spot);
  let rows: Row<Keyed>[] = [];
  let recording: Recorder | null = null;
  let told: Told | null = null;

  const rowOf = (id: string) => list.querySelector<HTMLElement>(`.palette-row[data-id="${CSS.escape(id)}"]`);

  function draw() {
    const groups = listed(commands, field.value, readLately());
    rows = groups.flatMap((group) => group.rows);
    list.replaceChildren(...groups.map((group) => {
      const name = GROUPS[group.name]();
      const el = make('div', 'palette-group', '', { role: 'rowgroup', 'aria-label': name || t('All commands') });
      if (name) el.append(make('div', 'palette-head', name, { 'aria-hidden': 'true' }));
      el.append(...group.rows.map((row) => drawRow(row, rows.indexOf(row))));
      return el;
    }));
    if (!rows.length) list.append(make('p', 'palette-none', t('No command has those letters. Try fewer.')));
    hint(LIST());
    if (told) tellIn(rowOf(told.id));
    choose(0);
    readLater(() => (rows.length ? t('{n} commands', { n: rows.length }) : list.textContent));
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
    say('');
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
    if (said) readNow(said);
    keepHeld();
  }

  function run(row: Row | undefined) {
    if (!row) return;
    const { command } = row;
    if (command.blocked) { say(command.blocked); return; }
    keepLately(command.id);
    close();
    hush(['Enter']);
    carryOut(command);
  }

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
  onKeys(() => { if (!recording) back(rows[chosen()]?.command.id); });
  return {
    typed: draw,
    size: () => rows.length,
    why: (index: number) => rows[index]?.command.blocked ?? '',
    enter(e: KeyboardEvent) {
      if (plain(e)) run(rows[chosen()]);
      else if ((MAC ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey) {
        record(rows[chosen()]?.command);
        if (recording) hush(['Enter'], { as: e }); // or a second quick one is the key that is set
      }
    },
    stops: () => (recording ? [recording.input, ...recording.el.querySelectorAll('button')] : [field, ...list.querySelectorAll<HTMLElement>('[aria-selected="true"] button')]),
    inner: () => recording,
    leaveInner: () => { back(recording!.id); },
    gone: () => { onKeys(() => {}); },
  };
}

// ---- the keys -------------------------------------------------------------------------------
const isPaletteKey = (e: KeyboardEvent) => (MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey
  && (e.key.toLowerCase() === 'p' || (e.code === 'KeyP' && !/^[a-z]$/i.test(e.key)));
const palette: Opener = { id: 'palette', words: () => t('Run a command'), show: openPalette };

/** "Go to a note or book" is a command, so its key is the writer's to change. */
const GO = 'key/go-to';
const switcher = goTo(() => goKey());
addSource(() => [{ id: GO, words: switcher.words(), key: GO_KEY, place: '', blocked: null, run: () => { ask(switcher); } }], {});
const goKey = () => (anyOwn() ? commandsAt(spotNow()).find(({ id }) => id === GO)!.key : GO_KEY);
const isKey = (e: KeyboardEvent, key: string | null) => !!key && !isTyping(e) && namesOf(e, MAC).some((name) => same(name, key, MAC));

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

/** Brings one of the two up, or sends it away. The browser hears nothing of its key: it would print, or open a file. */
function press(e: KeyboardEvent, which: Opener) {
  stop(e);
  if (!e.repeat) ask(which);
}
function keyOver(e: KeyboardEvent, open: NonNullable<ReturnType<typeof openNow>>) {
  if (!open.inner() && isKey(e, goKey())) { press(e, switcher); return; }
  e.stopImmediatePropagation();
  open.key(e);
}
window.addEventListener('keydown', (e) => {
  if (isLeftOver(e)) { stop(e); return; }
  const open = openNow();
  if (composing(e)) {
    if (open) e.stopImmediatePropagation();
    else if (isKey(e, GO_KEY)) e.preventDefault();
    return;
  }
  if (isPaletteKey(e) && !open?.inner()) press(e, palette);
  else if (open) keyOver(e, open);
  // the writer may have given its key to another command, or it another key: those are answered first
  else if (!ownKey(e) && isKey(e, GO_KEY)) press(e, switcher);
}, true);

/** For a plugin: more commands, asked for each time the palette opens, and the keys of those it declares in its plugin.json. */
export interface NeoPalette {
  add(source: Source, keysById?: Record<string, string>): void;
  /** NEO's page has read the library anew (app/shelf.js, app/saving.js). */
  readKeys(): void;
  /** What the shortcuts window shows (app/menu.js), with the writer's keys in it. */
  inShortcuts: typeof inShortcuts;
  /** The notes, for "Go to a note or book", handed in by the hoard once it has them. */
  notes(from: Notes): Went;
  /** Brings "Go to a note or book" up, for a button. */
  goTo(): void;
  /** Brings up a list to pick from, for a command of the hoard's. */
  choose(from: Choosing): void;
  /** For words that name a command's key. */
  keyOf: typeof keyOf;
}
declare global {
  interface Window { NeoPalette?: NeoPalette }
}
const api: NeoPalette = { add: (source, keysById = {}) => { addSource(source, keysById); }, readKeys: tellKeys, inShortcuts, keyOf, notes: takeNotes, goTo: () => { ask(switcher); }, choose: (from) => { ask(choosing(from)); } };
window.NeoPalette = Object.freeze(api);
