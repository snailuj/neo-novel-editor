// The writer's own keys: which there are, what a key press asks for, and which can't be had. Pure.
// They are kept as { id of a command: an accelerator, or null for no key }, and go between
// machines: what this one can't use, or doesn't know, is passed over here and left as it is there.
import { t } from '../hoard/say.ts';
import { chordOf, NAMED, withKeys, type Command, type Place } from './commands.ts';

export type OwnKeys = Readonly<Record<string, unknown>>;
/** A command with the key it has now. `first` is the one NEO gives it; `own` when the writer had a say. */
export interface Keyed extends Command { first: string | null; own: boolean }
/** Where a key is pressed: in the book's own text, in a note, or anywhere else. */
export type Here = 'words' | 'note' | 'elsewhere';
type Press = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'getModifierState'>;

/** A key with nothing held. */
export const plain = (e: Omit<Press, 'getModifierState'>) => !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;

const MODIFIER = /^(?:Shift|Control|Alt|Meta|AltGraph|CapsLock|NumLock|ScrollLock|Fn|FnLock|Hyper|Super)$/;
/** What stands at a place on a US keyboard, for a press with Shift, which types something else. */
const PLACES: Record<string, string> = {
  Minus: 'Minus', Equal: 'Plus', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: '\'', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Backquote: '`',
};
const byEvent = new Map(Object.entries(NAMED).map(([name, [event]]) => [event, name]));

/** Signs that name their key wherever a keyboard has them, as NEO's page reads them. */
const SIGNS: Record<string, string> = { '=': 'Plus', '?': '/', _: 'Minus', ...Object.fromEntries([...',./;\'[]\\`'].map((sign) => [sign, sign])) };
/** ß has no capital of one letter. */
const capital = (letter: string) => (letter.toUpperCase().length === 1 ? letter.toUpperCase() : letter);

/** The key itself, without what is held with it. */
function nameOf({ key, code, shiftKey }: Press): string | null {
  if (/^[a-z\d]$/i.test(key)) return key.toUpperCase();
  const known = byEvent.get(key) ?? (key === '_' && !shiftKey ? undefined : SIGNS[key]);
  if (known || /^F\d+$/.test(key)) return known ?? key;
  // a key that types no letter of ours, by its place: Ctrl+И is where B is
  const place = /^(?:Key|Digit)(.)$/.exec(code)?.[1] ?? ((shiftKey && !/^\p{L}$/u.test(key)) || key === 'Dead' ? PLACES[code] : undefined);
  return place ?? (key.length === 1 ? capital(key) : null);
}

/** The accelerators a press goes by: its letter's, to write down, and where the page reads the key by its place, that. None for a modifier alone, or for what AltGr types. */
export function pressed(e: Press, mac: boolean): string[] {
  const name = MODIFIER.test(e.key) || e.getModifierState('AltGraph') ? null : nameOf(e);
  if (!name) return [];
  const cmd = mac ? e.metaKey : e.ctrlKey;
  const other = mac ? e.ctrlKey && 'Ctrl' : e.metaKey && 'Cmd';
  const as = (key: string) => [other === 'Cmd' && other, cmd && 'CmdOrCtrl', other === 'Ctrl' && other, e.altKey && 'Alt', e.shiftKey && 'Shift', key].filter(Boolean).join('+');
  // the page reads the spelling key by its place (app/typing-rules.js), and a script and a note each digit
  const also = e.code === 'Semicolon' ? ';' : /^Digit(.)$/.exec(e.code)?.[1] ?? name;
  return also === name ? [as(name)] : [as(name), as(also)];
}

/** One spelling for each key. The page takes these three with Shift or without. */
function spelt(accelerator: string, mac: boolean): string {
  const { cmd, ctrl, alt, shift, key } = chordOf(accelerator, mac);
  const name = key === 'Minus' ? '-' : key.length === 1 ? capital(key) : key;
  const either = (cmd || ctrl) && !alt && /^(?:Plus|\/|;)$/.test(name);
  return [cmd && 'Cmd', ctrl && 'Ctrl', alt && 'Alt', shift && !either && 'Shift', name].filter(Boolean).join('+');
}
export const same = (a: string, b: string, mac: boolean) => spelt(a, mac) === spelt(b, mac);
/** Whether a key types, or does on some keyboard: Option does on a Mac. */
const types = (key: string, mac: boolean) => !/^(?:Shift\+)?F\d+$/.test(key) && !(mac ? /Cmd|Ctrl/ : /Cmd|Ctrl|Alt/).test(key);

// ---- the keys that can't be had ----------------------------------------------------------------
const MAC_ITSELF = /^(?:Cmd\+(?:Shift\+)?(?:Tab|`)|Cmd\+(?:Alt\+)?(?:Q|H|M|Space|Escape)|Cmd\+Ctrl\+(?:Q|F|Space)|Ctrl\+Space|Cmd\+Shift\+[3-5]|F11)$/;
const PC_ITSELF = /^(?:Cmd\+.*|Alt\+F4|(?:Ctrl\+)?Alt\+(?:Shift\+)?Tab|Alt\+(?:Space|Escape)|Ctrl\+(?:Shift\+)?Escape|Ctrl\+Alt\+(?:Delete|Backspace|F\d+))$/;
const ABOUT = /^(?:Shift\+)?F6$|^Ctrl\+(?:Shift\+)?Tab$/;
const EDITS = /^(?:Cmd|Ctrl|Alt)\+(?:Shift\+)?(?:Up|Down|Left|Right|Home|End|PageUp|PageDown|Backspace|Delete|Insert)$/;
/** What a key always does in NEO. "Mod" is Cmd on a Mac and Ctrl elsewhere. */
const always = (mac: boolean): Record<string, string> => ({
  'Mod+C': t('Copy'), 'Mod+X': t('Cut'), 'Mod+V': t('Paste'), 'Mod+Z': t('Undo'), 'Mod+Shift+Z': t('Redo'), ...(!mac && { 'Mod+Y': t('Redo'), F11: t('Full Screen') }), 'Mod+A': t('Select All'),
  'Mod+P': t('Run a command'), 'Mod+Enter': t('Send'), F2: t('Rename'), F10: t('Open the menu'), 'Shift+F10': t('Open the menu'),
});

const VIMS = /^Ctrl\+[DU]$/;
/** What NEO does with a key that no command of the list has, in words, or null. The writer can have it for all that. Vim's two count while Vim keys are on. */
function useOf(accelerator: string, mac: boolean, vim: boolean): string | null {
  const keys = withKeys(accelerator, mac);
  const key = spelt(accelerator, mac);
  if (vim && VIMS.test(key)) return t('{keys} moves half a screen with Vim keys on.', { keys });
  const mod = key.replace(mac ? 'Cmd' : 'Ctrl', 'Mod');
  if (/^Mod\+[1-7]$/.test(mod)) return t('{keys} sets what a line of a script is.', { keys });
  return ({
    'Mod+Shift+Enter': t('{keys} is for poetry, once it is turned on in Options.', { keys }), 'Alt+Enter': t('{keys} adds a card in the Outline.', { keys }),
    ...(!mac && { 'Mod+PageDown': t('{keys} goes to the next chapter.', { keys }), 'Mod+PageUp': t('{keys} goes to the previous chapter.', { keys }) }),
  } as Record<string, string>)[mod] ?? null;
}

/** Why a key can never be had: it is the computer's own, or does the same everywhere. */
function reserved(accelerator: string, mac: boolean): string | null {
  const key = spelt(accelerator, mac);
  const keys = withKeys(accelerator, mac);
  if ((mac ? MAC_ITSELF : PC_ITSELF).test(key)) return t('Your computer uses {keys} itself.', { keys });
  const command = always(mac)[key.replace(mac ? 'Cmd' : 'Ctrl', 'Mod')];
  return command ? t('{keys} is {command} everywhere in NEO, so it can’t be changed.', { keys, command }) : null;
}
/** Why a command keeps the key NEO gives it: no other could have it, so without it the key would be lost. Null where it can be changed. */
export const fixed = ({ key }: Pick<Command, 'key'>, mac: boolean): string | null => (key ? reserved(key, mac) : null);

/** Why a key can't be a command's, in words; null when it can. */
export function refusal(accelerator: string, mac: boolean): string | null {
  const key = spelt(accelerator, mac);
  const keys = withKeys(accelerator, mac);
  const reason = reserved(accelerator, mac)
    ?? (ABOUT.test(key) ? t('{keys} moves you about the window, so it can’t be changed.', { keys }) : null)
    ?? (EDITS.test(key) && !useOf(accelerator, mac, false) ? t('{keys} moves the caret or deletes as you type.', { keys }) : null);
  if (reason) return `${reason} ${t('Choose others.')}`;
  return types(key, mac) ? `${t('{keys} is for typing.', { keys })} ${t('Add {one} or {other}.', { one: mac ? '⌘' : 'Ctrl', other: mac ? '⌃' : 'Alt' })}` : null;
}

// ---- which command has which ---------------------------------------------------------------------
/** What the file has for a command: a key it can have here, null for none, and undefined where it says nothing we can use. */
function ownKey(own: OwnKeys, id: string, mac: boolean): string | null | undefined {
  const kept = Object.hasOwn(own, id) ? own[id] : undefined;
  if (kept === null) return null;
  if (typeof kept !== 'string') return undefined;
  const { key } = chordOf(kept, mac);
  // both of a Mac's keys are one key elsewhere, and another's
  const reads = (key.length === 1 || key in NAMED || /^F\d+$/.test(key)) && (mac || !/^CmdOrCtrl\+Ctrl\b/.test(kept));
  return reads && !refusal(kept, mac) ? kept : undefined;
}
/** Every command whose key the writer chose, whether NEO offers it just now or not. */
export const chosen = (own: OwnKeys, mac: boolean): [string, string | null][] => Object.keys(own).flatMap((id) => {
  const key = ownKey(own, id, mac);
  return key === undefined ? [] : [[id, key]];
});

/** Whether a command's keys are listened for there. A note's and a book's never meet, so one key can be both's. */
const covers = (place: Place, here: Here) => (place === 'note' ? here === 'note' : !place.startsWith('book') || here !== 'note');
const meet = (a: Place, b: Place) => (['words', 'note'] as const).some((here) => covers(a, here) && covers(b, here));

/** The commands, each with the key it has now. One that NEO gives and the writer gave to another is the other's. */
export function keyed(commands: readonly Command[], own: OwnKeys, mac: boolean): Keyed[] {
  const all = commands.map((command) => ({ command, key: fixed(command, mac) ? undefined : ownKey(own, command.id, mac) }));
  const given = all.filter(({ key }) => key);
  return all.map(({ command, key }) => {
    const first = command.key;
    const taken = first && given.some((other) => meet(other.command.place, command.place) && same(other.key!, first, mac));
    return { ...command, first, own: key !== undefined, key: key !== undefined ? key : taken ? null : first };
  });
}

/** What a key pressed for a command comes to: `key` is the one to keep, `by` the commands that have it where this one works, `use` what NEO does with it besides. */
export type Wish = { to: 'same' } | { to: 'refused'; keys: string; why: string } | { to: 'free'; key: string } | { to: 'taken'; key: string; by: Keyed[]; use: string | null };
export function wish(e: Press, of: Keyed, all: readonly Keyed[], mac: boolean, vim = false): Wish | null {
  if (e.getModifierState('AltGraph') && !MODIFIER.test(e.key)) {
    const keys = `AltGr+${nameOf(e) ?? e.key}`;
    return { to: 'refused', keys, why: `${t('{keys} is for typing.', { keys })} ${t('Choose others.')}` };
  }
  const names = pressed(e, mac);
  if (!names[0]) return null;
  // the letter is whose it is, or was, before the place is anyone's
  const name = names.find((one) => all.some((c) => meet(c.place, of.place) && [c.key, c.first].some((key) => key && same(key, one, mac)))) ?? names[0];
  const is = (key: string | null) => !!key && same(name, key, mac);
  if (is(of.key)) return { to: 'same' };
  const first = is(of.first) ? of.first : null;
  const why = first ? null : refusal(names[0], mac);
  if (why) return { to: 'refused', keys: withKeys(names[0], mac), why };
  // a command's key does no more than the command, but for Vim's two
  const given = first || all.some((c) => is(c.key) && (c.own || !VIMS.test(spelt(names[0]!, mac))));
  return offer(first ?? names[0], of, all, mac, is, given ? null : names.map((one) => useOf(one, mac, vim)).find(Boolean) ?? null);
}
/** The same for a key that can be had. */
export function offer(key: string, of: Keyed, all: readonly Keyed[], mac: boolean, is = (other: string | null) => !!other && same(other, key, mac), use: string | null = null): Wish {
  const by = all.filter((c) => c.id !== of.id && is(c.key) && meet(c.place, of.place));
  return by.length || use ? { to: 'taken', key, by, use } : { to: 'free', key };
}

/** What a key press asks for: the command the writer gave it to; 'dead', nothing at all, where it was taken away; null where it is NEO's, or typing. By the place of the key only where its letter says nothing. */
export function answer(commands: readonly Keyed[], names: readonly string[], here: Here, mac: boolean): Keyed | 'dead' | null {
  for (const name of names) {
    const says = answerTo(commands, name, here, mac);
    if (says !== undefined) return says;
    // a command's somewhere else, and so not the place's here
    if (commands.some((c) => c.key && same(name, c.key, mac))) return null;
  }
  return null;
}
/** The same for one name of the key; undefined where no command has it here, or had. */
function answerTo(commands: readonly Keyed[], name: string, here: Here, mac: boolean): Keyed | 'dead' | null | undefined {
  const is = (key: string | null) => !!key && same(name, key, mac);
  const has = commands.filter((c) => is(c.key));
  const own = has.filter((c) => c.own);
  const works = own.find((c) => !c.blocked);
  if (works) return works;
  if (has.some((c) => !c.own && covers(c.place, here))) return null;
  if (own[0]) return own.find((c) => covers(c.place, here)) ?? own[0];
  // Shift+Enter, say, is one of NEO's only in the book's text
  const typing = here !== 'words' && types(spelt(name, mac), mac);
  return !typing && commands.some((c) => c.own && is(c.first)) ? 'dead' : undefined;
}
