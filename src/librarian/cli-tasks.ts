// `librarian tasks ...`: the task backlog and the tasks done with, two web-page notes of the
// library. The commands read both, put right what a hand left, and write each change so that
// a run cut short never loses a task. Output is one task a line, short, and `--json` for a
// program. The work itself is in tasks/, over text.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { type Args, type Command, type Context, type Spec, UsageError } from './command.ts';
import { isHtmlNote } from './html-note.ts';
import { within } from './cli-props.ts';
import { getLogger } from './log.ts';
import { OWED } from './sweep/plan.ts';
import { TASK_NOTES } from './tasks/notes.ts';
import { Refusal, type Result, type Settings, add, done, file, retire, returnStrays, sectionNamed, set, undo } from './tasks/ops.ts';
import { type Tail, tailText } from './tasks/parse.ts';
import { type Filter, type Row, type Which, entriesOf, isOpen, outline, readDate, select, todayIn } from './tasks/query.ts';
import { Draft, type Notes, type Write, assignIds, finishMoves, rejoinTails } from './tasks/tidy.ts';
import { ChangedMeanwhile, TRIES, VaultBusy, holdingVault, readHeld, writeAtomic } from './vault-fs.ts';

const log = getLogger('librarian.tasks');

interface Deps {
  now(): Date;
  write(root: string, rel: string, text: string): void;
  /** How long a command waits for another that holds the library, in ms. */
  wait: number;
}

let deps: Deps = { now: () => new Date(), write: writeAtomic, wait: 60_000 };

/** Swaps the clock, the writer or the wait, for a test; returns what was there. */
export function setTaskDeps(next: Partial<Deps>): Deps {
  const before = deps;
  deps = { ...before, ...next };
  return before;
}

/** The clock and the writer as they are now, for a command that changes tasks from a file of its own. */
export const taskDeps = (): Deps => deps;

const DEFAULTS: Record<Which, [option: string, rel: string]> = {
  tasks: ['--tasks', TASK_NOTES.tasks],
  done: ['--tasks-done', TASK_NOTES.done],
};

// ---- the two notes on disk ------------------------------------------------------------------

/** One note's path in the library and its text; a Refusal where it cannot be read as a note. */
function load(root: string, given: string): [rel: string, text: string] {
  const rel = within(root, given);
  if (rel === null) throw new Refusal(`${given} is no file in the library.`);
  if (!existsSync(path.join(root, rel))) throw new Refusal(`${rel} is missing.`);
  let text: string;
  try {
    text = readHeld(root, rel)!;
  } catch (err) {
    throw new Refusal(`${rel} cannot be read: ${(err as Error).message}`);
  }
  if (!isHtmlNote(text)) throw new Refusal(`${rel} is no web page.`);
  return [rel, text];
}

export interface Loaded { draft: Draft; rel: Record<Which, string> }

/** The two notes a command works on, as paths in the library; null for one that is outside it. */
export const notePaths = ({ args, root }: Context): (string | null)[] =>
  Object.values(DEFAULTS).map(([option, rel]) => within(root, args.values.get(option) ?? rel));

function open({ args, root, scheme }: Context): Loaded {
  const one = (which: Which) => load(root, args.values.get(DEFAULTS[which][0]) ?? DEFAULTS[which][1]);
  const [tasks, done] = [one('tasks'), one('done')];
  if (tasks[0] === done[0]) throw new Refusal(`${tasks[0]} cannot be both notes.`);
  const notes: Notes = { tasks: tasks[1], done: done[1] };
  return { draft: new Draft(notes, scheme.oldTaskIds), rel: { tasks: tasks[0], done: done[0] } };
}

export function save({ root }: Context, { rel }: Loaded, writes: readonly Write[]): void {
  for (const { note, text } of writes) deps.write(root, rel[note], text);
}

function noteUnread({ draft, rel }: Loaded): void {
  for (const which of Object.keys(rel) as Which[]) {
    const { unread } = draft.doc(which);
    if (unread) log.warning(`${rel[which]}: ${unread} line(s) under its headings not understood, and left alone`);
  }
}

// ---- the values given -----------------------------------------------------------------------

export function today({ args }: Context): string {
  const zone = args.values.get('--zone') ?? 'Pacific/Auckland';
  try {
    return todayIn(zone, deps.now());
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
    throw new UsageError(`--zone: no such time zone: '${zone}'`);
  }
}

function dateValue(context: Context, name: string): string | undefined {
  const given = context.args.values.get(name);
  if (given === undefined) return undefined;
  const date = readDate(given, today(context));
  if (date === null) throw new UsageError(`${name}: not a date: '${given}' (YYYY-MM-DD, today or yesterday)`);
  return date;
}

function shaped(name: string, value: string, shape: RegExp, want = 'one plain word'): string {
  if (!shape.test(value)) throw new UsageError(`${name}: '${value}' is not ${want}`);
  return value;
}

// a role and a from: are held to what the vault's commit gate reads in a tail
const ROLE = /^[A-Za-z][\p{L}\p{N}_-]*$/u;
const FROM = /^[a-z0-9-]+$/;
const SLUG = /^[\p{L}\p{N}_./-]+$/u;

const rolesOf = (args: Args): string[] => (args.repeated.get('--role') ?? []).map((r) => shaped('--role', r, ROLE, 'one word that starts with a letter'));
const tagsOf = (args: Args): string[] => (args.repeated.get('--tag') ?? []).map((t) => `#${shaped('--tag', t.replace(/^#/, ''), SLUG)}`);

function countValue({ args }: Context, name: string): number | undefined {
  const given = args.values.get(name);
  if (given === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(given)) throw new UsageError(`${name}: not a count: '${given}'`);
  return Number(given);
}

// ---- output ---------------------------------------------------------------------------------

const asJson = ({ print }: Context, value: object): void => print(JSON.stringify(value));

function report(context: Context, results: readonly Result[], given: number, line: (r: Result) => string, extra: object = {}): void {
  if (context.args.flags.has('--json')) return asJson(context, { ok: true, ...extra, results, idsGiven: given });
  results.map(line).forEach(context.print);
  if (given) context.print(`Gave ${given} ${given === 1 ? 'task' : 'tasks'} an ID.`);
}

const said = (r: Result): string => `${r.id} ${r.what}: ${r.words}`;

function refuse(context: Context, err: Refusal): number {
  if (context.args.flags.has('--json')) asJson(context, { ok: false, error: err.message, matches: err.matches });
  else {
    context.print(err.message);
    for (const m of err.matches) context.print(`${m.id} ${m.words}`);
  }
  return 1;
}

// ---- running one ----------------------------------------------------------------------------

/** Reads the two notes and finishes any move a run before this one was cut short in. */
export function ready(context: Context): Loaded {
  const loaded = open(context);
  noteUnread(loaded);
  finishMoves(loaded.draft);
  return loaded;
}

/** Runs a command that changes tasks: IDs first, then its own work, and nothing of either if it refuses. */
function changing(context: Context, work: (draft: Draft) => (given: number) => void): number {
  const loaded = ready(context);
  const { draft } = loaded;
  const finishing = draft.writes.length;
  rejoinTails(draft);
  const given = assignIds(draft);
  // a task left open in the done note goes back as a move is finished: also by a command that refuses
  const owed = returnStrays(draft) ? draft.writes.length : finishing;
  let tell: (given: number) => void;
  try {
    tell = work(draft);
  } catch (err) {
    if (err instanceof Refusal) save(context, loaded, draft.writes.slice(0, owed));
    throw err;
  }
  save(context, loaded, draft.writes);
  tell(given);
  return 0;
}

function addTask(context: Context): number {
  const { args } = context;
  const words = args.positional.join(' ').replace(/\s+/g, ' ').trim();
  if (!words) throw new UsageError('no words for the task');
  const task = {
    words, roles: rolesOf(args), tags: tagsOf(args),
    added: dateValue(context, '--on') ?? today(context),
    from: args.values.has('--from') ? shaped('--from', args.values.get('--from')!, FROM, 'a short slug of a-z, 0-9 and -') : null,
    planned: dateValue(context, '--planned'), due: dateValue(context, '--due'),
    seed: deps.now().toISOString(),
  };
  return changing(context, (draft) => {
    const got = add(draft, task);
    return (given) => report(context, [got], given, (r) => (r.what === 'added' ? r.id : `${r.id} ${r.what}, not added`), { id: got.id });
  });
}

/** Runs a change that tells what it did to each task, one line each. */
function telling(context: Context, work: (draft: Draft) => Result[]): number {
  return changing(context, (draft) => {
    const results = work(draft);
    return (given) => report(context, results, given, said);
  });
}

function doneTasks(context: Context): number {
  const on = dateValue(context, '--on') ?? today(context);
  const { positional, flags } = context.args;
  return telling(context, (draft) => done(draft, positional, on, flags.has('--all')));
}

const undoTask = (context: Context): number => telling(context, (draft) => [undo(draft, context.args.positional[0]!)]);

/** A date of `set`: none takes it off. */
const dateSetting = (context: Context, name: string): string | null | undefined =>
  context.args.values.get(name) === 'none' ? null : dateValue(context, name);

function settingsOf(context: Context): Settings {
  const roles = context.args.repeated.get('--role');
  return {
    due: dateSetting(context, '--due'),
    planned: dateSetting(context, '--planned'),
    roles: roles && (roles.join() === 'none' ? [] : rolesOf(context.args)),
    heading: context.args.values.get('--heading'),
  };
}

function setTasks(context: Context): number {
  const settings = settingsOf(context);
  if (Object.values(settings).every((value) => value === undefined)) throw new UsageError('nothing to set: give --due, --planned, --role or --heading');
  return telling(context, (draft) => set(draft, context.args.positional, settings));
}

function retireTasks(context: Context): number {
  const on = dateValue(context, '--on') ?? today(context);
  return telling(context, (draft) => retire(draft, context.args.positional, on));
}

function fileTasks(context: Context): number {
  const on = today(context);
  return telling(context, (draft) => file(draft, on));
}

// ---- listing --------------------------------------------------------------------------------

/** A task in its parts, for a program. */
function jsonRow({ item, note, above, depth, context }: Row) {
  const { roles = [], tags = [], dates = {}, from = null } = item.tail ?? {};
  const { added = null, planned = null, due = null, done = null, retired = null } = dates;
  return {
    id: item.tail?.id ?? null, words: item.words, heading: item.heading, note, ticked: item.ticked, depth, context,
    parent: above.at(-1)?.tail?.id ?? null, roles, tags, added, from, planned, due, done, retired,
  };
}

/** What a task's tail says, its ID left out, and the sweep's own mark with it. */
const shownTail = (tail: Tail): string =>
  tailText({ ...tail, other: tail.other.filter((part) => part !== OWED) }).slice(0, -tail.id.length).trim();

/** A task as one line: ID, words, then the tail in brackets. */
function textRow({ item, depth, context }: Row): string {
  const tail = item.tail;
  const parts = tail ? shownTail(tail) : '';
  return `${'  '.repeat(depth)}${tail?.id ?? '-----'} ${item.words}${parts ? ` [${parts}]` : ''}${context ? ' (parent)' : ''}`;
}

const DATE_FILTERS: [option: string, name: keyof Filter][] = [
  ['--added', 'added'], ['--due-by', 'dueBy'], ['--planned-before', 'plannedBefore'], ['--done-since', 'doneSince'],
];

function filterOf(context: Context): Filter {
  const { args } = context;
  const filter: Filter = {};
  for (const [option, name] of DATE_FILTERS) {
    const date = dateValue(context, option);
    if (date) filter[name] = date;
  }
  if (args.flags.has('--overdue')) filter.overdue = today(context);
  const [heading, role] = [args.values.get('--heading'), args.values.get('--role')];
  if (heading !== undefined) filter.heading = heading;
  if (role !== undefined) filter.role = role;
  return filter;
}

function listHeadings(context: Context, draft: Draft): void {
  const doc = draft.doc('tasks');
  const open = entriesOf(doc, 'tasks').filter(isOpen);
  const headings = doc.sections.map(({ heading }) => ({ heading, open: open.filter((e) => e.item.heading === heading).length }));
  if (context.args.flags.has('--json')) asJson(context, { ok: true, headings });
  else for (const h of headings) context.print(`${h.heading} ${h.open}`);
}

/** The heading asked for, which either note may have. */
function checkHeading(draft: Draft, heading: string): void {
  const done = draft.doc('done').sections.some((s) => s.heading.toLowerCase() === heading.toLowerCase());
  if (!done) sectionNamed(draft, 'tasks', heading);
}

function listTasks(context: Context): number {
  const filter = filterOf(context);
  const counts = { oldest: countValue(context, '--oldest'), limit: countValue(context, '--limit') };
  const loaded = ready(context);
  const { draft } = loaded;
  save(context, loaded, draft.writes);
  // in memory only: a listing shows the tasks and IDs as the next write will make them
  rejoinTails(draft);
  assignIds(draft);
  returnStrays(draft);
  if (context.args.flags.has('--headings')) {
    listHeadings(context, draft);
    return 0;
  }
  if (filter.heading !== undefined) checkHeading(draft, filter.heading);
  const all = [...entriesOf(draft.doc('tasks'), 'tasks'), ...entriesOf(draft.doc('done'), 'done')];
  const rows = outline(select(all, filter, counts));
  if (context.args.flags.has('--json')) asJson(context, { ok: true, tasks: rows.map(jsonRow) });
  else rows.map(textRow).forEach(context.print);
  return 0;
}

// ---- the table ------------------------------------------------------------------------------

/** What every task command takes. */
const SHARED = { values: ['--tasks', '--tasks-done', '--zone'], flags: ['--json'] };

/** Why a command stopped with nothing more written, for exit 3. */
function givingUp(context: Context, why: string): number {
  refuse(context, new Refusal(why));
  return 3;
}

export function command(spec: Spec, work: (context: Context) => number): Command {
  return {
    spec: { ...spec, values: [...SHARED.values, ...(spec.values ?? [])], flags: [...SHARED.flags, ...(spec.flags ?? [])] },
    run: (context) => {
      try {
        return holdingVault(context.root, () => work(context), deps.wait);
      } catch (err) {
        if (err instanceof Refusal) return refuse(context, err);
        if (err instanceof VaultBusy) return givingUp(context, `${err.message}.`);
        if (err instanceof ChangedMeanwhile) {
          return givingUp(context, `${err.rel} was saved while this command read it, ${TRIES} times over; nothing more was written. Run it again once it is still.`);
        }
        if (!(err instanceof UsageError)) throw err;
        context.io.stderr(`librarian ${context.args.cmd}: error: ${err.message}\n`);
        return 2;
      }
    },
  };
}

export const taskCommands: Record<string, Command> = {
  'tasks add': command({ positional: ['WORDS...'], values: ['--due', '--planned', '--from', '--on'], repeated: ['--role', '--tag'] }, addTask),
  'tasks done': command({ positional: ['WHICH...'], values: ['--on'], flags: ['--all'] }, doneTasks),
  'tasks undo': command({ positional: ['ID'] }, undoTask),
  'tasks set': command({ positional: ['ID...'], values: ['--due', '--planned', '--heading'], repeated: ['--role'] }, setTasks),
  'tasks retire': command({ positional: ['ID...'], values: ['--on'] }, retireTasks),
  'tasks file': command({}, fileTasks),
  'tasks list': command({
    values: ['--added', '--due-by', '--planned-before', '--done-since', '--heading', '--role', '--oldest', '--limit'],
    flags: ['--overdue', '--headings'],
  }, listTasks),
};
