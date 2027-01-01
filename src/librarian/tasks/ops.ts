// What each task command does to the two notes: the checks first, then the writes, in the
// order that never loses a task. Text in, writes out; nothing here touches a file.
import { insertItem, newItemLine } from './edit.ts';
import type { Section } from './parse.ts';
import { entriesOf, foldWords, isOpen } from './query.ts';
import { type Draft, bareTail, newId, usedIds } from './tidy.ts';

/** What a command did, or found, about one task. */
export interface Result { id: string; what: string; words: string }

/** A command that changes nothing, and why; `matches` are the tasks it could have meant. */
export class Refusal extends Error {
  override name = 'Refusal';
  readonly matches: Result[];

  constructor(message: string, matches: Result[] = []) {
    super(message);
    this.matches = matches;
  }
}

/** The section of a note under the heading of that name, whatever its place. */
export function sectionNamed(draft: Draft, note: 'tasks' | 'done', heading: string): Section {
  const { sections } = draft.doc(note);
  const found = sections.find((s) => foldWords(s.heading) === foldWords(heading));
  if (found) return closedSection(found);
  const names = sections.map((s) => s.heading).join(', ') || 'none';
  throw new Refusal(`There is no heading "${heading}". The headings are: ${names}.`);
}

function closedSection(section: Section): Section {
  if (section.lists.every((list) => list.closed)) return section;
  throw new Refusal(`A list under "${section.heading}" has no end tag, so nothing is written there.`);
}

export interface Added {
  words: string;
  roles: string[];
  tags: string[];
  added: string;
  from: string | null;
  planned?: string;
  due?: string;
  /** Goes into the new ID, so that adding the same words again later does not give the same one. */
  seed: string;
}

export function add(draft: Draft, { words, roles, tags, added, from, planned, due, seed }: Added): Result {
  const open = entriesOf(draft.doc('tasks'), 'tasks').find((e) => isOpen(e) && foldWords(e.item.words) === foldWords(words));
  if (open) return { id: open.item.tail?.id ?? '', what: 'already open', words: open.item.words };
  const section = sectionNamed(draft, 'tasks', 'New');
  const id = newId(`${words}\0${seed}`, usedIds(draft));
  const dates = { added, ...(planned && { planned }), ...(due && { due }) };
  const line = newItemLine(words, { ...bareTail(id), roles, tags, from, dates });
  draft.put('tasks', insertItem(draft.notes.tasks, section, line));
  return { id, what: 'added', words };
}
