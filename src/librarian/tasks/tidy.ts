// What is put right before any command acts on the two task notes: a task a person typed
// gets an ID. The ID comes from the task's words, so that a command which only reads shows
// the one the next write will give.
import { createHash } from 'node:crypto';
import { removeItem, rewrite } from './edit.ts';
import { type Item, type Tail, parseNote, tailText, walk } from './parse.ts';
import { getLogger } from '../log.ts';
import type { Which } from './query.ts';

const log = getLogger('librarian.tasks');

export type Notes = Record<Which, string>;

export interface Write { note: Which; text: string }

/** The two notes as a command changes them, and the writes that will make them so, in order. */
export class Draft {
  readonly notes: Notes;
  readonly writes: Write[] = [];

  constructor(notes: Notes) {
    this.notes = { ...notes };
  }

  /** Takes a note's new text, as a write of its own. */
  put(note: Which, text: string): void {
    if (text === this.notes[note]) return;
    this.notes[note] = text;
    this.writes.push({ note, text });
  }

  doc(note: Which) {
    return parseNote(this.notes[note]);
  }
}

const SPACE = 36 ** 5;

/** An ID no task holds yet, which the same seed gives again; it is added to `used`. */
export function newId(seed: string, used: Set<string>): string {
  for (let n = 0; ; n++) {
    const id = (createHash('sha256').update(`${n}\0${seed}`).digest().readUInt32BE(0) % SPACE).toString(36).padStart(5, '0');
    if (used.has(id)) continue;
    used.add(id);
    return id;
  }
}

export const bareTail = (id: string): Tail => ({ id, roles: [], tags: [], dates: {}, from: null, other: [] });

const NOTES = ['tasks', 'done'] as const;

const itemsOf = (draft: Draft) => NOTES.map((note) => [note, [...walk(draft.doc(note).items)].map(([item]) => item)] as const);

export const usedIds = (draft: Draft): Set<string> =>
  new Set(itemsOf(draft).flatMap(([, items]) => items.flatMap((i) => (i.tail ? [i.tail.id] : []))));

const untagged = (item: Item): boolean => item.task && !item.unclear && !item.tail;

// ---- a move cut short -----------------------------------------------------------------------

/** An item and all under it as a move carries them: words, ticks and tails, not their lines' bytes. */
const carried = (item: Item, tail: Tail | null = item.tail): string =>
  JSON.stringify([item.words, item.ticked, tail && tailText(tail), item.children.map((child) => carried(child))]);

/**
 * Which of two copies of one task, one in each note, a cut-short move has still to take
 * away, or null for a copy a person made. A move writes the new place first, so: a retiring
 * has put the retired day on the copy in the done note alone; a filing has two ticked
 * copies alike; an undo has opened the task where it stood before it wrote the other copy.
 */
function leftOver(inTasks: Item, inDone: Item): Which | null {
  const tail = inDone.tail!;
  if (tail.dates.retired && !inTasks.tail!.dates.retired) {
    const { retired: _retired, ...dates } = tail.dates;
    return carried(inDone, { ...tail, dates }) === carried(inTasks) ? 'tasks' : null;
  }
  if (tail.dates.retired || carried(inDone) !== carried(inTasks)) return null;
  return inDone.ticked ? 'tasks' : 'done';
}

/** One copy of a task a move left in both notes, taken away; false when there is none. */
function finishOne(draft: Draft): boolean {
  const here = new Map([...walk(draft.doc('tasks').items)].map(([item, above]) => [item.tail?.id, [item, above] as const]));
  for (const [inDone, above] of walk(draft.doc('done').items)) {
    const twin = inDone.tail && here.get(inDone.tail.id);
    if (!twin || twin[0].unclear || inDone.unclear) continue;
    const from = leftOver(twin[0], inDone);
    if (!from) continue;
    const [item, over] = from === 'tasks' ? twin : [inDone, above];
    draft.put(from, removeItem(draft.notes[from], item, over.at(-1)));
    log.warning(`${inDone.tail!.id} was in both notes: finished the move that was cut short`);
    return true;
  }
  return false;
}

export function finishMoves(draft: Draft): void {
  while (finishOne(draft));
}

// ---- IDs ------------------------------------------------------------------------------------

/** Gives every task without an ID one; returns how many. */
export function assignIds(draft: Draft): number {
  const used = usedIds(draft);
  let given = 0;
  for (const [note, items] of itemsOf(draft)) {
    const changes = items.filter(untagged).map((item) => [item, { tail: bareTail(newId(item.words, used)) }] as const);
    given += changes.length;
    draft.put(note, rewrite(draft.notes[note], changes));
  }
  return given;
}
