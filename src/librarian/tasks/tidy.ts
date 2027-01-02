// What is put right before any command acts on the two task notes: a move cut short is
// finished, a tail the editor split off goes back to its words, and a task with no ID of its
// own gets one. The ID comes from the task's words, so that a command which only reads shows
// the one the next write will give.
import { createHash } from 'node:crypto';
import { joinTail, removeItem, rewrite } from './edit.ts';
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
const DIGIT = /\d/;

/**
 * An ID no task holds yet, which the same seed gives again; it is added to `used`. It holds
 * a digit, which tells it from a word a person wrote as code.
 */
export function newId(seed: string, used: Set<string>): string {
  for (let n = 0; ; n++) {
    const id = (createHash('sha256').update(`${n}\0${seed}`).digest().readUInt32BE(0) % SPACE).toString(36).padStart(5, '0');
    if (used.has(id) || !DIGIT.test(id)) continue;
    used.add(id);
    return id;
  }
}

export const bareTail = (id: string): Tail => ({ id, roles: [], tags: [], dates: {}, from: null, other: [] });

const NOTES = ['tasks', 'done'] as const;

const itemsOf = (draft: Draft, note: Which): Item[] => [...walk(draft.doc(note).items)].map(([item]) => item);

export const usedIds = (draft: Draft): Set<string> =>
  new Set(NOTES.flatMap((note) => itemsOf(draft, note).flatMap((i) => (i.tail ? [i.tail.id] : []))));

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
  const tasks = [...walk(draft.doc('tasks').items)].filter(([item]) => item.task);
  const here = new Map(tasks.map(([item, above]) => [item.tail?.id, [item, above] as const]));
  for (const [inDone, above] of walk(draft.doc('done').items)) {
    const twin = inDone.tail && here.get(inDone.tail.id);
    // only a task moves: two notes alike under their tasks are nobody's copies
    if (!twin || !inDone.task || twin[0].unclear || inDone.unclear) continue;
    // a line under a retired task is part of that task, whatever is copied from it
    if (above.some((a) => a.tail?.dates.retired)) continue;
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

// ---- a tail split off -----------------------------------------------------------------------

/** Whether the second item is the tail Enter split off the first: a box and a tail with no words, behind words with no tail. */
const splitOff = (words: Item, empty: Item): boolean =>
  words.task && !words.tail && !words.unclear && !words.lists.length
  && !!empty.box && !empty.ticked && !empty.words && !!empty.tail && !empty.unclear;

/** The items of each list of a note, list by list. */
function listsOf(draft: Draft, note: Which): Item[][] {
  const doc = draft.doc(note);
  const under = itemsOf(draft, note).flatMap((item) => item.lists);
  return [...doc.sections.flatMap((s) => s.lists), ...under].map((list) => list.items);
}

function rejoinOne(draft: Draft, note: Which): boolean {
  for (const items of listsOf(draft, note)) {
    const i = items.findIndex((item, at) => at > 0 && splitOff(items[at - 1]!, item));
    if (i === -1) continue;
    draft.put(note, joinTail(draft.notes[note], items[i - 1]!, items[i]!));
    log.info(`${items[i]!.tail!.id}: a tail split from its words is put back behind them`);
    return true;
  }
  return false;
}

export function rejoinTails(draft: Draft): void {
  for (const note of NOTES) while (rejoinOne(draft, note));
}

// ---- IDs ------------------------------------------------------------------------------------

const isOpenTask = (item: Item): boolean => !item.ticked && !item.tail?.dates.retired;

/** The tasks whose ID is theirs: of those holding one, a closed task before an open one, else the first. */
function owners(tasks: readonly Item[]): Set<Item> {
  const held = new Map<string, Item>();
  for (const item of tasks.toSorted((a, b) => Number(isOpenTask(a)) - Number(isOpenTask(b)))) {
    if (item.tail && !held.has(item.tail.id)) held.set(item.tail.id, item);
  }
  return new Set(held.values());
}

/** Whether a tail was made as one: a lone word with no digit may be the person's own, as code. */
const madeAsTail = (tail: Tail): boolean => DIGIT.test(tail.id) || tailText(tail) !== tail.id;

/** Gives every task without an ID one, and an open task holding another's ID a new one; returns how many. */
export function assignIds(draft: Draft): number {
  const tasks = NOTES.map((note) => [note, itemsOf(draft, note).filter((i) => i.task)] as const);
  const own = owners(tasks.flatMap(([, items]) => items));
  const used = usedIds(draft);
  const copied = (item: Item): boolean => !!item.tail && isOpenTask(item) && !own.has(item) && madeAsTail(item.tail);
  const needs = (item: Item): boolean => !item.unclear && (!item.tail || copied(item));
  const given = tasks.map(([note, items]) => {
    const changes = items.filter(needs).map((item) => {
      const id = newId(item.words, used);
      return [item, { tail: item.tail ? { ...item.tail, id } : bareTail(id) }] as const;
    });
    return [note, changes] as const;
  });
  for (const [note, changes] of given) draft.put(note, rewrite(draft.notes[note], changes));
  for (const item of tasks.flatMap(([, items]) => items.filter((i) => needs(i) && i.tail))) {
    log.info(`${item.tail!.id} was on two tasks: "${item.words}" gets a new ID`);
  }
  return given.reduce((sum, [, changes]) => sum + changes.length, 0);
}
