// What each task command does to the two notes: the checks first, then the writes, in the
// order that never loses a task. Text in, writes out; nothing here touches a file.
import { type Change, insertItem, linesOf, newItemLine, removeItem, rewrite } from './edit.ts';
import { type Item, type Section, type Tail, parseNote, walk } from './parse.ts';
import { type Entry, type Which, entriesOf, foldWords, holdsWords, isDone, isOpen } from './query.ts';
import { type Draft, bareTail, newId, usedIds } from './tidy.ts';
import { getLogger } from '../log.ts';

const log = getLogger('librarian.tasks');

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
  // one with no ID stands on a line that none could be written to, which `writable` says
  if (open) return resultOf(open.item.tail ? open : writable(open), 'already open');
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

/**
 * The task an ID or some words mean: one open task holding all the words, else one that is
 * closed. Words that are the whole of a task's mean that task and none that only holds them.
 */
function meant(entries: readonly Entry[], which: string): Entry {
  const named = byId(entries, which);
  if (named) return named;
  const holding = entries.filter((e) => holdsWords(e.item.words, which));
  const whole = holding.filter((e) => foldWords(e.item.words) === foldWords(which));
  const among = whole.length ? whole : holding;
  const open = among.filter(isOpen);
  if (open.length > 1) {
    throw new Refusal(`"${which}" matches ${open.length} open tasks; nothing changed:`, open.map((e) => resultOf(e, 'open')));
  }
  const found = open[0] ?? among[0];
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
function backUnderNew(draft: Draft, { item, above }: Entry): void {
  const section = sectionNamed(draft, 'tasks', 'New');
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
  if (note === 'done') backUnderNew(draft, known(entriesOf(draft.doc('done'), 'done'), item.tail.id));
  return resultOf(entry, 'open again');
}

// ---- left open in the done note -------------------------------------------------------------

/** The first task of the done note that is open: unticked, with no retired day on it or above it. */
const stray = (draft: Draft): Entry | undefined => entriesOf(draft.doc('done'), 'done')
  .find(({ item, above }) => !item.ticked && !item.unclear && !!item.tail && ![item, ...above].some((i) => i.tail?.dates.retired));

function takesNew(draft: Draft): boolean {
  try {
    sectionNamed(draft, 'tasks', 'New');
    return true;
  } catch (err) {
    if (!(err instanceof Refusal)) throw err;
    log.warning(`${stray(draft)!.item.tail!.id} is open in the done note and stays there: ${err.message}`);
    return false;
  }
}

/**
 * Puts each open task of the done note back under New, opened where it stands first, as an
 * undo does; says whether there was one.
 */
export function returnStrays(draft: Draft): boolean {
  if (!stray(draft) || !takesNew(draft)) return false;
  for (let found = stray(draft); found; found = stray(draft)) {
    const { item } = writable(found);
    draft.put('done', rewrite(draft.notes.done, [reopened(item)]));
    backUnderNew(draft, stray(draft)!);
    log.warning(`${item.tail.id} was open in the done note: it goes back under New`);
  }
  return true;
}

// ---- set and retire -------------------------------------------------------------------------

/** The task of that ID in a note's text, with the items it hangs under; a note that ends in the ID is not it. */
function itemIn(text: string, id: string, older: ReadonlySet<string>): [item: Item, above: readonly Item[]] {
  for (const found of walk(parseNote(text, older).items)) if (found[0].task && found[0].tail?.id === id) return found;
  throw new Error(`the task ${id} is no longer where it was`);
}

/** The text without the items of those IDs, and the lines each one had, once changed. */
function takeOut(
  text: string, ids: readonly string[], older: ReadonlySet<string>, change?: (item: Item & { tail: Tail }) => [Item, Change],
): { rest: string; blocks: string[] } {
  const blocks: string[] = [];
  let rest = text;
  for (const id of ids) {
    if (change) rest = rewrite(rest, [change(itemIn(rest, id, older)[0] as Item & { tail: Tail })]);
    const [item, above] = itemIn(rest, id, older);
    blocks.push(linesOf(rest, item));
    rest = removeItem(rest, item, above.at(-1));
  }
  return { rest, blocks };
}

/** The entries that hang under no other of them. */
const outermost = (entries: readonly Entry[]): Entry[] =>
  entries.filter((e) => !e.above.some((a) => entries.some((other) => other.note === e.note && other.item.at === a.at)));

const idsOf = (entries: readonly Entry[]): string[] => entries.map((e) => e.item.tail!.id);

/** One entry for each task the IDs name. */
const named = (entries: readonly Entry[], ids: readonly string[]): Entry[] => [...new Set(ids.map((id) => known(entries, id)))];

export interface Settings {
  /** A date, null to take it off, or nothing to leave it. */
  due?: string | null;
  planned?: string | null;
  roles?: string[];
  heading?: string;
}

function settled(item: Item & { tail: Tail }, { due, planned, roles }: Settings): [Item, Change] {
  const dates = { ...item.tail.dates };
  for (const [key, value] of [['due', due], ['planned', planned]] as const) {
    if (value === null) delete dates[key];
    else if (value !== undefined) dates[key] = value;
  }
  return [item, { tail: { ...item.tail, dates, ...(roles && { roles }) } }];
}

/** A backlog's text with the task of that ID, and all under it, at the end of a heading. */
function moved(text: string, id: string, heading: string, older: ReadonlySet<string>): string {
  const [item, above] = itemIn(text, id, older);
  if (!above.length && foldWords(item.heading) === foldWords(heading)) return text;
  const { rest, blocks } = takeOut(text, [id], older);
  const section = parseNote(rest).sections.find((s) => foldWords(s.heading) === foldWords(heading))!;
  return insertItem(rest, section, blocks[0]!);
}

export function set(draft: Draft, ids: readonly string[], settings: Settings): Result[] {
  const { heading } = settings;
  if (heading !== undefined) sectionNamed(draft, 'tasks', heading);
  const targets = named(everyTask(draft), ids).map(writable);
  const filed = targets.find((e) => e.note === 'done');
  if (filed) {
    const id = filed.item.tail.id;
    throw new Refusal(`${id} is filed; \`tasks undo ${id}\` brings it back first.`);
  }
  let text = rewrite(draft.notes.tasks, targets.map((e) => settled(e.item, settings)));
  if (heading !== undefined) text = idsOf(outermost(targets)).reduce((out, id) => moved(out, id, heading, draft.older), text);
  draft.put('tasks', text);
  return targets.map((e) => resultOf(e, 'set'));
}

interface Filed { block: string; date: string }

/** The done note's text with lines put under a heading by their date, newest first, those of one date in their order. */
function byDate(draft: Draft, heading: string, key: 'done' | 'retired', filed: readonly Filed[]): string {
  let text = draft.notes.done;
  for (const { block, date } of filed.toReversed().toSorted((a, b) => a.date.localeCompare(b.date))) {
    const section = parseNote(text).sections.find((s) => foldWords(s.heading) === foldWords(heading))!;
    const next = section.lists.flatMap((l) => l.items).find((i) => (i.tail?.dates[key] ?? '') <= date);
    text = insertItem(text, section, block, next);
  }
  return text;
}

/** Why a task is not one to retire, or null. */
const closedFor = ({ item, note }: Entry): string | null => {
  if (item.tail?.dates.retired) return 'already retired';
  return note === 'done' ? 'already done' : null;
};

export function retire(draft: Draft, ids: readonly string[], on: string): Result[] {
  const targets = named(everyTask(draft), ids);
  const moving = outermost(targets.filter((e) => !closedFor(e))).map(writable);
  const results = targets.map((e) => resultOf(e, closedFor(e) ?? 'retired'));
  if (!moving.length) return results;
  sectionNamed(draft, 'done', 'Retired');
  const { rest, blocks } = takeOut(draft.notes.tasks, idsOf(moving), draft.older,
    (item) => [item, { tail: { ...item.tail, dates: { ...item.tail.dates, retired: on } } }]);
  draft.put('done', byDate(draft, 'Retired', 'retired', blocks.map((block) => ({ block, date: on }))));
  draft.put('tasks', rest);
  return results;
}

// ---- file -----------------------------------------------------------------------------------

/** Gives every ticked task of the backlog that has no day it was done the day given. */
function stampDone(draft: Draft, today: string): void {
  const ticks = entriesOf(draft.doc('tasks'), 'tasks').map((e) => e.item)
    .filter((i): i is Item & { tail: Tail } => i.ticked && !i.unclear && !!i.tail && !i.tail.dates.done);
  draft.put('tasks', rewrite(draft.notes.tasks, ticks.map((item) => ticked(item, today))));
}

/** The ticked tasks that hang under no other task and have none open under them. */
function finished(draft: Draft): Entry[] {
  const all = entriesOf(draft.doc('tasks'), 'tasks');
  return all.filter((e) => !e.above.some((a) => a.task) && isDone(e) && !openUnder(all, e).length);
}

export function file(draft: Draft, today: string): Result[] {
  stampDone(draft, today);
  const filed = finished(draft).map(writable);
  if (!filed.length) return [];
  sectionNamed(draft, 'done', 'Done');
  const { rest, blocks } = takeOut(draft.notes.tasks, idsOf(filed), draft.older);
  draft.put('done', byDate(draft, 'Done', 'done', blocks.map((block, i) => ({ block, date: filed[i]!.item.tail!.dates.done! }))));
  draft.put('tasks', rest);
  return filed.map((e) => resultOf(e, 'filed'));
}
