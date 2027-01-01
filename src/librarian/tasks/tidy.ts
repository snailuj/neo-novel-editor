// What is put right before any command acts on the two task notes: a task a person typed
// gets an ID. The ID comes from the task's words, so that a command which only reads shows
// the one the next write will give.
import { createHash } from 'node:crypto';
import { rewrite } from './edit.ts';
import { type Item, type Tail, parseNote, walk } from './parse.ts';
import type { Which } from './query.ts';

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
