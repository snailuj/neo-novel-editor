// `librarian tasks sweep`: the bare #todo tags the writer dropped in notes and books, made
// into tasks under New, and each tag given a card that takes it out. The tasks are written
// first, the cards after them, so a run cut short is finished by the next one.
import { existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { type Loaded, command, ready, save, taskDeps, today } from './cli-tasks.ts';
import { within } from './cli-props.ts';
import type { Command, Context } from './command.ts';
import { isHtmlNote } from './html-note.ts';
import { getLogger } from './log.ts';
import { chapterAnchor, typedCards } from './sweep/card.ts';
import { marksFile, readMarks, withCards } from './sweep/chapter-marks.ts';
import { type Cut, type Group, found } from './sweep/find.ts';
import { type Add, type Ledger, OWED, type Plan, keyOf, planOf } from './sweep/plan.ts';
import { type Source, slugOf, sourcesOf } from './sweep/sources.ts';
import { insertItem, newItemLine, rewrite } from './tasks/edit.ts';
import { Refusal, sectionNamed } from './tasks/ops.ts';
import { walk as items } from './tasks/parse.ts';
import { entriesOf } from './tasks/query.ts';
import { type Draft, assignIds, bareTail, newId, rejoinTails, usedIds } from './tasks/tidy.ts';
import { inVault, readExact, walk } from './vault-fs.ts';

const log = getLogger('librarian.sweep');
const NOTES = ['tasks', 'done'] as const;

// ---- reading one file -----------------------------------------------------------------------

/** One file with tags in it: what to add for it, and how its cards are written. */
interface Swept {
  rel: string;
  from: string;
  plan: Plan;
  /** Writes the cards of the plan; false when they are left for another run. */
  card(context: Context): boolean;
}

const readIn = (root: string, rel: string): string => {
  inVault(root, rel);
  return readExact(path.join(root, rel));
};

/** The name a file's tasks are from: a note's own, or its book's title. */
function fromOf(root: string, { rel, book }: Source): string {
  if (book === undefined) return slugOf(path.posix.basename(rel).replace(/\.[^.]+$/, ''));
  try {
    const { title } = JSON.parse(readIn(root, `${book}/book.json`)) as { title?: unknown };
    if (typeof title === 'string' && title.trim()) return slugOf(title);
  } catch (err) {
    log.warning(`${book}/book.json does not read, so the folder names its tasks: ${(err as Error).message}`);
  }
  return slugOf(path.posix.basename(book).replace(/^book-/, ''));
}

/** How one file takes cards: why a tag of it cannot have one, and the writing of those that can. */
interface Cards {
  refuse(cut: Cut): string | null;
  write(context: Context, cuts: readonly Cut[]): boolean;
}

const noCards = (why: string): Cards => ({ refuse: () => why, write: () => true });
const CUTS = 'a card there would cut formatting or a link';

function noteCards(rel: string, html: string, groups: readonly Group[], date: string): Cards {
  const { refused } = typedCards(html, groups.flatMap((g) => g.tags), date);
  return {
    refuse: (cut) => (refused.includes(cut) ? CUTS : null),
    write: (context, cuts) => {
      // the writer's words since it was read are never written over
      if (readIn(context.root, rel) !== html) {
        log.warning(`${rel} changed while it was swept, so it gets its card next time`);
        return false;
      }
      taskDeps().write(context.root, rel, typedCards(html, cuts, date).html);
      return true;
    },
  };
}

function chapterCards(context: Context, { book, chapter }: Source, html: string): Cards {
  const file = marksFile(context.root, book!, chapter!);
  try {
    readMarks(context.root, file);
  } catch (err) {
    log.warning(`${file} does not read, so its chapter gets no card: ${(err as Error).message}`);
    return noCards('its comments file does not read');
  }
  return {
    refuse: (cut) => (chapterAnchor(html, cut) ? null : CUTS),
    write: (ctx, cuts) => {
      const anchors = cuts.map((cut) => chapterAnchor(html, cut)!);
      const text = withCards(readMarks(ctx.root, file), anchors, taskDeps().now().toISOString());
      if (text !== null) taskDeps().write(ctx.root, file, text);
      return true;
    },
  };
}

function cardsFor(context: Context, source: Source, html: string, groups: readonly Group[], date: string): Cards {
  if (source.chapter !== undefined) return chapterCards(context, source, html);
  if (source.book !== undefined) return noCards('a book\'s own notes take no cards');
  return isHtmlNote(html) ? noteCards(source.rel, html, groups, date) : noCards('not a web page');
}

/** A Markdown note's lines as the sweep reads them: a list item as one, code as code. */
function asHtml(text: string): string {
  const shown = text.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const escaped = shown.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const code = escaped.replace(/^(```|~~~)[\s\S]*?(?:^\1|(?![\s\S]))/gm, '<pre></pre>').replace(/`([^`\n]*)`/g, '<code>$1</code>');
  return code.split('\n').map((line) => `<p>${line.replace(/^\s*(?:#{1,6}|>|[-*+](?:\s+\[[ xX]\])?|\d+[.)])\s+/, '')}</p>`).join('\n');
}

/** The tags of a file, those of a Markdown note's ticked tasks left out. */
function groupsOf(rel: string, text: string): Group[] {
  const { groups, bare } = found(rel.endsWith('.md') ? asHtml(text.replace(/^\s*[-*+]\s+\[[xX]\].*$/gm, '')) : text);
  if (bare) log.debug(`${rel}: ${bare} tag(s) with no words and no list, left`);
  return groups;
}

function sweepFile(context: Context, source: Source, ledger: Ledger, date: string): Swept {
  const html = readIn(context.root, source.rel);
  const groups = groupsOf(source.rel, html);
  const cards = source.rel.endsWith('.md') ? noCards('not a web page') : cardsFor(context, source, html, groups, date);
  const from = fromOf(context.root, source);
  const plan = planOf(groups, from, ledger, cards.refuse);
  return { rel: source.rel, from, plan, card: (ctx) => !plan.cards.length || cards.write(ctx, plan.cards) };
}

// ---- all the files --------------------------------------------------------------------------

/** The files asked for: all of them, or those at and under `--only`. */
function wanted(context: Context, { rel }: Loaded): Source[] {
  const { root, layout, args } = context;
  const notes = new Set<string>(Object.values(rel));
  const all = sourcesOf(walk(root), layout).filter((s) => !notes.has(s.rel));
  const given = args.values.get('--only');
  if (given === undefined) return all;
  const only = within(root, given);
  if (only === null || !existsSync(path.join(root, only))) throw new Refusal(`${given} is no file or folder in the library.`);
  const folder = statSync(path.join(root, only)).isDirectory();
  return all.filter((s) => (folder ? s.rel.startsWith(`${only}/`) : s.rel === only));
}

/** The tasks there are, by what each is from and says. */
function ledgerOf(draft: Draft): Ledger {
  const ledger: Ledger = new Map();
  for (const { item } of NOTES.flatMap((note) => entriesOf(draft.doc(note), note))) {
    const from = item.tail?.from;
    if (!from) continue;
    const key = keyOf(from, item.words);
    ledger.set(key, [...(ledger.get(key) ?? []), !item.tail!.other.includes(OWED)]);
  }
  return ledger;
}

/** Each file swept, and how many could not be. */
function sweepAll(context: Context, loaded: Loaded, date: string): { swept: Swept[]; unread: number } {
  const start = performance.now();
  const ledger = ledgerOf(loaded.draft);
  const swept: Swept[] = [];
  let unread = 0;
  for (const source of wanted(context, loaded)) {
    try {
      swept.push(sweepFile(context, source, ledger, date));
    } catch (err) {
      // one file never stops the rest
      unread++;
      log.warning(`${source.rel} is not swept: ${(err as Error).message}`);
    }
  }
  // not at info: a run with nothing new says nothing
  log.debug(`swept ${swept.length} file(s), ${unread} not read, in ${Math.round(performance.now() - start)}ms`);
  return { swept, unread };
}

// ---- the tasks ------------------------------------------------------------------------------

/** One task added, as it is told. */
interface Made { id: string | null; words: string; note: string; from: string; parent: string | null; tagLeft: string | null; depth: number }

/** The lines of a task and all under it, and what to tell of each. */
function linesOf(add: Add, file: Swept, date: string, id: (words: string) => string | null, made: Made[], parent: string | null = null, depth = 0): string[] {
  const own = id(add.words);
  made.push({ id: own, words: add.words, note: file.rel, from: file.from, parent, tagLeft: add.why, depth });
  const tail = { ...bareTail(own ?? '-----'), from: file.from, dates: { added: date }, other: add.owed ? [OWED] : [] };
  const line = newItemLine(add.words, tail);
  if (!add.subs.length) return [line];
  const under = add.subs.flatMap((sub) => linesOf(sub, file, date, id, made, own, depth + 1));
  return [line.slice(0, -'</li>'.length), '<ul>', ...under, '</ul></li>'];
}

/** Puts the new tasks under New, in the order the files gave them; returns what to tell. */
function addTasks(draft: Draft, swept: readonly Swept[], date: string, id: (words: string, from: string) => string | null): Made[] {
  const made: Made[] = [];
  const lines = swept.flatMap((file) => file.plan.adds.flatMap((add) => linesOf(add, file, date, (words) => id(words, file.from), made)));
  if (lines.length) draft.put('tasks', insertItem(draft.notes.tasks, sectionNamed(draft, 'tasks', 'New'), lines.join('\n')));
  return made;
}

/** Whether a task of one of those files still says its card is owed. */
const owes = (draft: Draft, froms: ReadonlySet<string>) => NOTES.map((note) => {
  const marked = [...items(draft.doc(note).items)].map(([item]) => item)
    .filter((item) => item.task && !item.unclear && !!item.tail?.other.includes(OWED) && froms.has(item.tail.from ?? ''));
  return [note, marked] as const;
});

/** Takes the mark off every task whose card is written. */
function settle(draft: Draft, froms: ReadonlySet<string>): void {
  for (const [note, marked] of owes(draft, froms)) {
    const changes = marked.map((item) => [item, { tail: { ...item.tail!, other: item.tail!.other.filter((p) => p !== OWED) } }] as const);
    draft.put(note, rewrite(draft.notes[note], changes));
  }
}

// ---- the command ----------------------------------------------------------------------------

interface Told { made: Made[]; unread: number; given: number }

function tell({ args, print }: Context, { made, unread, given }: Told): void {
  if (args.flags.has('--json')) {
    const added = made.map(({ depth: _depth, ...task }) => task);
    print(JSON.stringify({ ok: true, added, unread, idsGiven: given }));
    return;
  }
  for (const { depth, id, words, note, tagLeft } of made) {
    print(`${'  '.repeat(depth)}${id ?? '-----'} ${words} [${note}${tagLeft ? `; tag left: ${tagLeft}` : ''}]`);
  }
  if (given) print(`Gave ${given} ${given === 1 ? 'task' : 'tasks'} an ID.`);
}

/** Writes the tasks, tells of them, writes the cards, then takes the marks off. */
function carryOut(context: Context, loaded: Loaded, swept: readonly Swept[], unread: number, date: string): void {
  const { draft } = loaded;
  const adding = swept.some((file) => file.plan.adds.length);
  const given = adding ? assignIds(draft) : 0;
  const used = usedIds(draft);
  const seed = taskDeps().now().toISOString();
  const made = addTasks(draft, swept, date, (words, from) => newId(`${words}\0${from}\0${seed}`, used));
  const tasksWritten = draft.writes.length;
  save(context, loaded, draft.writes);
  tell(context, { made, unread, given });
  const left = new Set(swept.filter((file) => !file.card(context)).map((file) => file.from));
  settle(draft, new Set(swept.map((file) => file.from).filter((from) => !left.has(from))));
  save(context, loaded, draft.writes.slice(tasksWritten));
}

function sweepTasks(context: Context): number {
  const loaded = ready(context);
  const { draft } = loaded;
  rejoinTails(draft);
  const date = today(context);
  const { swept, unread } = sweepAll(context, loaded, date);
  const froms = new Set(swept.map((file) => file.from));
  const work = swept.some((file) => file.plan.adds.length || file.plan.cards.length) || owes(draft, froms).some(([, marked]) => marked.length);
  if (context.args.flags.has('--dry-run')) tell(context, { made: addTasks(draft, swept, date, () => null), unread, given: 0 });
  else if (work) carryOut(context, loaded, swept, unread, date);
  else if (context.args.flags.has('--json')) tell(context, { made: [], unread, given: 0 });
  return 0;
}

export const sweepCommands: Record<string, Command> = {
  'tasks sweep': command({ values: ['--only'], flags: ['--dry-run'] }, sweepTasks),
};
