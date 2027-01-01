// What each task command does to the two notes: the checks first, then the writes, in the
// order that never loses a task. Text in, writes out; nothing here touches a file.
import { type Change, insertItem, linesOf, newItemLine, removeItem, rewrite } from './edit.ts';
import type { Item, Section, Tail } from './parse.ts';
import { type Entry, type Which, entriesOf, foldWords, holdsWords, isOpen } from './query.ts';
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
export function sectionNamed(draft: Draft, note: Which, heading: string): Section {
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

// ---- finding the tasks meant ----------------------------------------------------------------

const everyTask = (draft: Draft): Entry[] => [...entriesOf(draft.doc('tasks'), 'tasks'), ...entriesOf(draft.doc('done'), 'done')];

const resultOf = ({ item }: Entry | { item: Item }, what: string): Result => ({ id: item.tail?.id ?? '', what, words: item.words });

/** The task of that ID, an open one before any other. */
function byId(entries: readonly Entry[], id: string): Entry | undefined {
  const held = entries.filter((e) => e.item.tail?.id === id);
  return held.find(isOpen) ?? held[0];
}

/** The task an ID or some words mean: one open task holding all the words, else one that is closed. */
function meant(entries: readonly Entry[], which: string): Entry {
  const named = byId(entries, which);
  if (named) return named;
  const holding = entries.filter((e) => holdsWords(e.item.words, which));
  const open = holding.filter(isOpen);
  if (open.length > 1) {
    throw new Refusal(`"${which}" matches ${open.length} open tasks; nothing changed:`, open.map((e) => resultOf(e, 'open')));
  }
  const found = open[0] ?? holding[0];
  if (found) return found;
  throw new Refusal(`No open task matches "${which}".`);
}

function known(entries: readonly Entry[], id: string): Entry {
  const found = byId(entries, id);
  if (found) return found;
  throw new Refusal(`No task has the ID ${id}.`);
}

/** The entry, once it is sure that its lines can be written. */
function writable(entry: Entry): Entry & { item: Item & { tail: Tail } } {
  const { item } = entry;
  if (!item.unclear && item.tail) return entry as Entry & { item: Item & { tail: Tail } };
  throw new Refusal(`The line of "${item.words}" cannot be read well enough to write to it: put it right by hand.`);
}

const ticked = (item: Item & { tail: Tail }, on: string): [Item, Change] =>
  [item, { ticked: true, tail: { ...item.tail, dates: { ...item.tail.dates, done: on } } }];

// ---- done and undo --------------------------------------------------------------------------

/** The open tasks under a task of the backlog. */
const openUnder = (entries: readonly Entry[], { item, note }: Entry): Entry[] =>
  entries.filter((e) => e.note === note && e.above.some((a) => a.at === item.at) && isOpen(e));

/** What one name of a task ticks, or why nothing may be. */
function toTick(entries: readonly Entry[], which: string, all: boolean): { open: Entry[]; results: Result[] } {
  const entry = meant(entries, which);
  if (entry.item.tail?.dates.retired) {
    const id = entry.item.tail.id;
    throw new Refusal(`${id} is retired; \`tasks undo ${id}\` opens it again.`);
  }
  const under = openUnder(entries, entry);
  const self = isOpen(entry);
  const results = self ? [] : [resultOf(entry, 'already done')];
  if (self && under.length && !all) {
    const subs = under.length === 1 ? 'open sub-task' : 'open sub-tasks';
    throw new Refusal(`${entry.item.tail?.id} has ${under.length} ${subs}; nothing changed. --all ticks them too:`, under.map((e) => resultOf(e, 'open')));
  }
  return { open: [...(self ? [entry] : []), ...(all ? under : [])], results };
}

/**
 * The names `done` was given, as tasks to be found each: a quoted phrase is one, and so is
 * each ID; plain words that are not all IDs make one phrase together.
 */
function phrases(draft: Draft, given: readonly string[]): string[] {
  const ids = usedIds(draft);
  return given.some((g) => /\s/.test(g)) || given.every((g) => ids.has(g)) ? [...given] : [given.join(' ')];
}

export function done(draft: Draft, given: readonly string[], on: string, all: boolean): Result[] {
  const entries = everyTask(draft);
  const asked = phrases(draft, given).map((which) => toTick(entries, which, all));
  const open = new Map(asked.flatMap((a) => a.open).map((e) => [e.item, writable(e)]));
  draft.put('tasks', rewrite(draft.notes.tasks, [...open.values()].map((e) => ticked(e.item, on))));
  const ticks = [...open.values()].map((e) => resultOf(e, 'done'));
  return [...ticks, ...asked.flatMap((a) => a.results)];
}

/** A task's change back to open: unticked, with no day it was done or retired. */
function reopened(item: Item & { tail: Tail }): [Item, Change] {
  const { done: _done, retired: _retired, ...dates } = item.tail.dates;
  return [item, { ticked: false, tail: { ...item.tail, dates } }];
}

/** Moves a task of the done note under New: it is written there first, then taken from where it was. */
function backUnderNew(draft: Draft, id: string): void {
  const section = sectionNamed(draft, 'tasks', 'New');
  const { item, above } = known(entriesOf(draft.doc('done'), 'done'), id);
  draft.put('tasks', insertItem(draft.notes.tasks, section, linesOf(draft.notes.done, item)));
  draft.put('done', removeItem(draft.notes.done, item, above.at(-1)));
}

export function undo(draft: Draft, id: string): Result {
  const entry = known(everyTask(draft), id);
  if (isOpen(entry)) return resultOf(entry, 'already open');
  const { item, note } = writable(entry);
  if (note === 'done') sectionNamed(draft, 'tasks', 'New');
  // opened where it stands, so that a move cut short is not taken for one the other way
  draft.put(note, rewrite(draft.notes[note], [reopened(item)]));
  if (note === 'done') backUnderNew(draft, item.tail.id);
  return resultOf(entry, 'open again');
}
