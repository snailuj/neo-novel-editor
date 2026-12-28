// "Press the keys you want": the part of a command's row in the palette that gives it a key.
//
//   the row is    | Ctrl+Enter, | a key it can have: | its own | one it can't | Enter        | Backspace    | Esc, Cancel, a
//                 | its button  | free, or another's | key     | have         |              |              | press elsewhere
//   as it was,    | listening   |                    |         |              | runs it      | the field's  | closes the palette;
//     or told (1) |  (2)        |                    |         |              |              |              |  a row runs
//   listening     |             | free: kept, told   | as it   | refused      | refused, as  | no key now,  | as it was
//                 |             | another's: taken   |  was    |              |  all typing  |  told (3)    |
//   refused       |             | the same           | the same| the same     | the same     | the same     | as it was
//   taken         |             | the same           | the same| the same     | replaced,    | refused      | as it was
//                 |             |                    |         |              |  told        |              |
//
//   (1) what was done, with Undo: all as it was before, and no more to tell. It stays till the palette
//       closes or another key is set.
//   (2) but for a command that keeps its key (keys.ts, fixed), whose row says why.
//   (3) refused where it has no key, and "Clear the key" isn't there either.
//
//   A button with the keyboard has its own Enter and Space. "Put back Ctrl+B" is as pressing that key.
//   A key is on its way to the disk for a moment, when no other is taken. Where it could not be kept,
//   every key is as it was, and the row is listening and says so.
import { t, why } from '../hoard/say.ts';
import { withKeys, type Command } from './commands.ts';
import { offer, plain, wish, type Keyed, type Wish } from './keys.ts';
import { make } from './make.ts';
import { setKeys, type Changes } from './own-keys.ts';
import { MAC } from './sources.ts';

/** NEO's own (app/core.js). */
declare let library: { vimKeys?: boolean } | null;
const app = window as unknown as { neo?: { logError?(text: string): void }; toast?(text: string, ms: number): void };

export type Hint = [keys: string, does: string];
/** What was done, and what puts it back. */
export interface Told { id: string; text: string; before: Changes }
export interface Recorder { id: string; el: HTMLElement; input: HTMLInputElement; key(e: KeyboardEvent): void; held(e: Held): void }
/** What is held down as a key goes down or up; nothing, as the window is left. */
type Held = Pick<Event, 'type'> & Partial<Pick<KeyboardEvent, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>>;
interface Heard {
  /** Back to the list, with nothing done. */
  cancel(): void;
  set(told: Told): void;
  /** What the keys do now, and which commands have the one that was pressed. */
  state(hints: Hint[], taken: readonly Keyed[]): void;
}

/** The two keys to hold, as the platform writes them. */
const MODS = MAC ? { one: '⌘', other: '⌃' } : { one: 'Ctrl', other: 'Alt' };
/** Each command by its words, once: Bold in a book and Bold in a note are one to the reader. */
const named = (commands: readonly Command[]) =>
  new Intl.ListFormat(document.documentElement.lang || 'en', { type: 'conjunction' }).format(new Set(commands.map((c) => c.words)));
/** NEO's key is had by saying nothing of it, and so is none where NEO gives none. */
const asKept = (command: Keyed, key: string | null) => (key === command.first ? undefined : key);

export function recorder(command: Keyed, all: readonly Keyed[], heard: Heard): Recorder {
  const el = make('div', 'palette-record', '', { role: 'gridcell' });
  const line = make('div', 'palette-record-line');
  const input = make('input', '', '', { id: 'palette-record', type: 'text', readonly: '', autocomplete: 'off', 'aria-describedby': 'palette-warns palette-says' });
  line.append(make('label', '', t('Press the keys you want'), { for: 'palette-record' }), input);
  const warns = make('p', 'palette-warns', '', { id: 'palette-warns', role: 'alert' });
  const says = make('p', 'palette-says', '', { id: 'palette-says', role: 'status' });
  const acts = make('div', 'palette-acts');
  el.append(line, warns, says, acts);

  let taken: Extract<Wish, { to: 'taken' }> | null = null;
  let saving = false;
  let shown = '';
  const ESC: Hint = ['Esc', t('Cancel')];

  function show(keys: string, warning: string, text: string, buttons: [string, () => void][], hints: Hint[]) {
    input.value = shown = keys;
    input.ariaInvalid = String(!!keys && !taken);
    warns.textContent = warning;
    says.textContent = text;
    acts.replaceChildren(...buttons.map(([name, act], i) => {
      const button = make('button', taken && !i ? 'first' : '', name, { type: 'button', tabindex: '-1' });
      button.addEventListener('click', (e) => { if (e.detail < 2) act(); });
      return button;
    }));
    input.focus({ preventScroll: true }); // the button that had it may be gone
    heard.state(hints, taken?.by ?? []);
  }

  function listen(keys = '', warning = '') {
    taken = null;
    const now = command.key && withKeys(command.key, MAC);
    const { first } = command;
    show(keys, warning, warning ? '' : now ? t('It has {keys} now. The new keys take its place.', { keys: now }) : t('Hold {one} or {other}, and press another key.', MODS), [
      [t('Cancel'), heard.cancel],
      ...(now ? [[t('Clear the key'), clear] satisfies [string, () => void]] : []),
      ...(first && first !== command.key ? [[t('Put back {keys}', { keys: withKeys(first, MAC) }), () => { take(offer(first, command, all, MAC)); }] satisfies [string, () => void]] : []),
    ], [[t('{one} or {other}, and a key', MODS), keys ? t('Try again') : t('Set it')], ...(now && !keys ? [['Backspace', t('Clear the key')] satisfies Hint] : []), ESC]);
  }

  function set(key: string | null, from: readonly Keyed[]) {
    if (saving) return;
    saving = true;
    const now = key ? t('It runs with {keys} now.', { keys: withKeys(key, MAC) }) : t('It has no key now.');
    const text = from.length ? `${now} ${t('{command} has no key.', { command: named(from) })}` : now;
    setKeys(Object.fromEntries([[command.id, asKept(command, key)], ...from.map((c) => [c.id, asKept(c, null)])]))
      .then((before) => { heard.set({ id: command.id, text, before }); })
      .catch((err: unknown) => {
        saving = false;
        app.neo?.logError?.(`palette: a key was not kept: ${err instanceof Error ? err.stack : String(err)}`);
        const said = t('The key was not kept: {why}. Try again.', { why: why(err) });
        if (el.isConnected) listen('', said);
        else app.toast?.(said, 8000);
      });
  }
  const clear = () => { set(null, []); };
  const replace = () => { if (taken) set(taken.key, taken.by); };

  function take(to: Wish) {
    if (to.to === 'same') heard.cancel();
    else if (to.to === 'refused') listen(to.keys, to.why);
    else if (to.to === 'free') set(to.key, []);
    else {
      taken = to;
      const keys = withKeys(to.key, MAC);
      const others = { command: named(to.by) };
      const runs = to.by.length ? t('{keys} already runs {command}.', { keys, ...others }) : '';
      const loses = to.by.length ? t('If you replace it, {command} will have no key. You can undo this.', others) : t('If you replace it, it no longer does that. You can undo this.');
      show(keys, [runs, to.use].filter(Boolean).join(' '), loses,
        [[t('Replace'), replace], [t('Cancel'), heard.cancel]], [['Enter', t('Replace')], ESC, [t('Other keys'), t('Try again')]]);
    }
  }

  /** Shows what is held while a key is waited for: "Ctrl+Alt+…". */
  function held(e: Held) {
    if (e.type === 'keyup' && !input.value.endsWith('…')) return;
    const mods = [e.metaKey && 'Cmd', e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
    input.value = mods.length ? withKeys([...mods, '…'].join('+'), MAC) : shown;
  }

  /** What these do with nothing held, where they do anything. */
  const ALONE: Record<string, () => (() => void) | null> = {
    Escape: () => heard.cancel, Enter: () => (taken ? replace : null), Backspace: () => (taken || !command.key ? null : clear),
  };
  function key(e: KeyboardEvent) {
    e.preventDefault();
    if (e.repeat || saving) return;
    const act = plain(e) ? ALONE[e.key]?.() : null;
    if (act) { act(); return; }
    const to = wish(e, command, all, MAC, typeof library !== 'undefined' && !!library?.vimKeys);
    if (to) take(to);
    else held(e);
  }
  listen();
  return { id: command.id, el, input, key, held };
}
