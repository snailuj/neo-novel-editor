// What the command palette lists, and in what order. Pure: window.ts draws it.
import { LEVELS, match, type Fit } from '../hoard/names/match.ts';
import type { NameRow } from '../hoard/names/types.ts';

/** Where a command works: with a book open, on the shelf or in a book, in text, in a note, or anywhere. */
export type Place = 'book' | 'books' | 'text' | 'note' | '';

/** Everything NEO knows of a command. Its id stays the same between versions and languages: a key of the writer's own, and what was used lately, are kept by it. */
export interface Command {
  id: string;
  /** What the writer reads, in NEO's language. */
  words: string;
  /** An accelerator in Electron's words ("CmdOrCtrl+Shift+F"), or null. */
  key: string | null;
  place: Place;
  /** Why it can't run where the writer is, in words; null when it can. */
  blocked: string | null;
  /** It works on the words the caret is in, over a dialog too when they are the dialog's. */
  onWords?: boolean;
  /** Throws, or rejects, when it could not do its work. A string it answers with is told to the writer: that there was nothing to do, say. */
  run(): unknown;
}

export interface Row<C extends Command = Command> { command: C; ranges: [number, number][] }
export interface Group<C extends Command = Command> { name: 'lately' | 'all' | 'found'; rows: Row<C>[] }

const LATELY = 5;

export const lately = (ids: readonly string[], id: string): string[] => [id, ...ids.filter((other) => other !== id)].slice(0, LATELY);

const same = (command: Command) => command.words.toLowerCase();

/** Bold in a book and bold in a note are two commands: only the one that works here is shown. */
function oneOfEach<C extends Command>(commands: readonly C[]): C[] {
  const works = new Set(commands.filter((c) => !c.blocked).map(same));
  return commands.filter((c) => !c.blocked || !works.has(same(c)));
}

// the matcher keeps what it works out for a row by the row itself
const rows = new Map<string, NameRow>();
function rowOf({ id, words }: Command): NameRow {
  const known = rows.get(id);
  if (known?.title === words) return known;
  const row = { id, title: words, folder: '', aliases: [], words: 0, mtime: 0 };
  rows.set(id, row);
  return row;
}

const [, STARTS, WORDS] = LEVELS;
/**
 * The best match first. A name's start and the start of a later word of it are as good as each
 * other for this: those that can run here come before those that can't. Then what was used lately,
 * and then the order the commands were handed over in, which is the menu's.
 */
function byFit(offered: Map<string, Command>, recent: readonly string[]): (a: Fit, b: Fit) => number {
  const order = [...offered.keys()];
  const used = recent.filter((id) => offered.has(id));
  const places = new Map([...used, ...order.filter((id) => !used.includes(id))].map((id, i) => [id, i]));
  const kind = (level: number) => (level === WORDS ? STARTS : level);
  const dead = ({ row }: Fit) => (offered.get(row.id)!.blocked ? 1 : 0);
  return (a, b) => kind(a.level) - kind(b.level) || dead(a) - dead(b) || a.level - b.level || places.get(a.row.id)! - places.get(b.row.id)!;
}

/** The groups to show, none of them empty. */
export function listed<C extends Command>(commands: readonly C[], typed: string, recent: readonly string[]): Group<C>[] {
  const offered = new Map(oneOfEach(commands).map((c) => [c.id, c]));
  const plain = (list: C[]): Row<C>[] => list.map((command) => ({ command, ranges: [] }));
  if (typed.trim()) {
    const found = match([...offered.values()].map(rowOf), typed, { limit: offered.size, compare: byFit(offered, recent) });
    return found.length ? [{ name: 'found', rows: found.map(({ row, ranges }) => ({ command: offered.get(row.id)!, ranges })) }] : [];
  }
  const used = recent.flatMap((id) => offered.get(id) ?? []);
  const all = [...offered.values()].filter((c) => !used.includes(c))
    .sort((a, b) => a.words.localeCompare(b.words, undefined, { sensitivity: 'base' }));
  return ([{ name: 'lately', rows: plain(used) }, { name: 'all', rows: plain(all) }] as Group<C>[]).filter((group) => group.rows.length);
}

// ---- keys -------------------------------------------------------------------------------

interface Chord { cmd: boolean; ctrl: boolean; alt: boolean; shift: boolean; key: string }

/** An accelerator's parts. "CmdOrCtrl-Plus" is parted by a dash. */
export function chordOf(accelerator: string, mac: boolean): Chord {
  const parts = accelerator.split(/[+-](?=.)/);
  const key = parts.pop()!;
  const has = (words: RegExp) => parts.some((part) => words.test(part));
  const either = has(/^(?:CmdOrCtrl|CommandOrControl)$/);
  return { cmd: has(/^(?:Cmd|Command|Meta|Super)$/) || (either && mac), ctrl: has(/^(?:Ctrl|Control)$/) || (either && !mac), alt: has(/^(?:Alt|Option)$/), shift: has(/^Shift$/), key };
}

/** Each named key as a keyboard event has it, on a Mac's keys, and in words. */
export const NAMED: Record<string, [event: string, mac: string, other: string]> = {
  Plus: ['+', '+', '+'], Minus: ['-', '−', '−'], Enter: ['Enter', '↩', 'Enter'],
  Up: ['ArrowUp', '↑', '↑'], Down: ['ArrowDown', '↓', '↓'], Left: ['ArrowLeft', '←', '←'], Right: ['ArrowRight', '→', '→'],
  Space: [' ', 'Space', 'Space'], Tab: ['Tab', '⇥', 'Tab'], Escape: ['Escape', '⎋', 'Esc'], Backspace: ['Backspace', '⌫', 'Backspace'], Delete: ['Delete', '⌦', 'Delete'],
  Home: ['Home', '↖', 'Home'], End: ['End', '↘', 'End'], PageUp: ['PageUp', '⇞', 'Page Up'], PageDown: ['PageDown', '⇟', 'Page Down'], Insert: ['Insert', 'Insert', 'Insert'],
};

/** A key as the platform writes it: ⇧⌘F, or Ctrl+Shift+F. */
export function withKeys(accelerator: string, mac: boolean): string {
  const { cmd, ctrl, alt, shift, key } = chordOf(accelerator, mac);
  const name = NAMED[key]?.[mac ? 1 : 2] ?? key;
  if (mac) return [ctrl && '⌃', alt && '⌥', shift && '⇧', cmd && '⌘', name].filter(Boolean).join('');
  return [cmd && 'Win', ctrl && 'Ctrl', alt && 'Alt', shift && 'Shift', name].filter(Boolean).join('+');
}

/** The key press that asks for a command NEO's page answers itself. */
export function asKeyPress(accelerator: string, mac: boolean) {
  const { cmd, ctrl, alt, shift, key } = chordOf(accelerator, mac);
  return {
    key: NAMED[key]?.[0] ?? (key.length === 1 ? key.toLowerCase() : key), code: /^[A-Z]$/.test(key) ? `Key${key}` : '',
    metaKey: cmd, ctrlKey: ctrl, altKey: alt, shiftKey: shift,
  };
}
