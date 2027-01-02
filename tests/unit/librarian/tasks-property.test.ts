// Rule (format.md, Words-Never-Change): whatever commands run, in any order, cut short or
// not, every line of words in the two notes before is still in one of them after, and a
// task a command did not name reads as it did.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTaskDeps } from '../../../src/librarian/cli-tasks.ts';
import { parseNote, walk } from '../../../src/librarian/tasks/parse.ts';
import { writeAtomic } from '../../../src/librarian/vault-fs.ts';
import { BOX, TICKED, tasksVault } from './tasks-support.ts';

// ---- the rule, from format.md alone: body lines, less list tags, checkbox and tail ----------

const TAIL = /<code>[^<]*\b[a-z0-9]{5}<\/code>(?=(?:\s|<\/[a-z]+>|<br>)*$)/;

function wordLines(...notes: string[]): Map<string, number> {
  const count = new Map<string, number>();
  for (const note of notes) {
    const body = note.slice(note.indexOf('<body>') + 6, note.indexOf('</body>'));
    for (const line of body.split(/\r?\n/)) {
      // an item written as a paragraph reads as its words do without one
      const words = line.replace(/^(<li><p>)(.*?)<\/p>(?=\s*(?:<\/li>|<\/ul>|$))/, '<li>$2').replace(TAIL, '').replace(/<\/?(?:ul|ol|li)\b[^>]*>/g, ' ')
        .replace(/<input\b[^>]*type="checkbox"[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      if (words) count.set(words, (count.get(words) ?? 0) + 1);
    }
  }
  return count;
}

function lost(before: Map<string, number>, after: Map<string, number>): string[] {
  return [...before].filter(([words, n]) => (after.get(words) ?? 0) < n).map(([words]) => words);
}

// ---- made-up notes --------------------------------------------------------------------------

function dice(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  return { int, chance: (p: number) => next() < p, pick: <T>(list: readonly T[]) => list[int(list.length)]! };
}

type Dice = ReturnType<typeof dice>;

const WORDS = ['kite', 'kettle', 'anvil', 'moss', 'ferry', 'plum', 'lantern', 'sieve', 'bramble', 'cocoa',
  '<em>slate</em>', 'salt &amp; lime', '<code>npm ci</code>', '<a href="Tide.html">tides</a>', 'a &lt; b'];
const day = (d: Dice) => `2027-0${1 + d.int(4)}-1${d.int(9)}`;

function tailFor(d: Dice, ids: string[], closed: 'open' | 'done' | 'retired'): string {
  // now and then an ID some other task has, as a copied line would
  const id = ids.length && d.chance(0.05) ? d.pick(ids) : `q${(ids.length + d.int(5) * 1000).toString(36).padStart(4, '0')}`;
  ids.push(id);
  const parts = [d.chance(0.3) && 'family', d.chance(0.2) && '#yard', d.chance(0.6) && `added:${day(d)}`,
    d.chance(0.3) && `planned:${day(d)}`, d.chance(0.3) && `due:${day(d)}`,
    closed === 'done' && d.chance(0.8) && `done:${day(d)}`, closed === 'retired' && `retired:${day(d)}`, id];
  return ` <code>${parts.filter(Boolean).join(' ')}</code>`;
}

function itemLines(d: Dice, ids: string[], closed: 'open' | 'done' | 'retired', depth: number): string[] {
  // now and then a filed task someone has unticked by hand
  const box = (closed === 'done' && d.chance(0.9)) || (closed === 'open' && d.chance(0.25)) ? TICKED : BOX;
  const words = Array.from({ length: 1 + d.int(3) }, () => d.pick(WORDS)).join(' ');
  const tail = d.chance(0.75) ? tailFor(d, ids, closed === 'open' && box === TICKED ? 'done' : closed) : '';
  const own = d.chance(0.1) ? `<p>${box} ${words}${tail}</p>` : `${box} ${words}${tail}`;
  if (depth > 1 || !d.chance(0.25)) return [`<li>${own}</li>`];
  const under = Array.from({ length: 1 + d.int(3) }, () => (d.chance(0.2) ? [`<li>${d.pick(WORDS)} note</li>`] : itemLines(d, ids, 'open', depth + 1)));
  return [`<li>${own}`, '<ul>', ...under.flat(), '</ul></li>'];
}

function section(d: Dice, ids: string[], heading: string, closed: 'open' | 'done' | 'retired'): string[] {
  const items = () => Array.from({ length: d.int(4) }, () => itemLines(d, ids, closed, 0)).flat();
  const split = d.chance(0.15) ? ['</ul>', '<p></p>', '<ul>', ...items()] : [];
  const empty = d.chance(0.15) ? [`<li>${BOX} </li>`] : [];
  return [`<h2>${heading}</h2>`, `<p>What ${heading} is for.</p>`, '<ul>', ...items(), ...empty, ...split, '</ul>', ...(d.chance(0.05) ? ['<p>A stray line.</p>'] : [])];
}

function notes(d: Dice): [string, string] {
  const ids: string[] = [];
  const eol = d.chance(0.25) ? '\r\n' : '\n';
  const page = (lines: string[]) => ['<!doctype html>', '<body>', ...lines, '</body>', ''].join(eol);
  const built = [
    ['New', 'Creating', 'Hands'].flatMap((h) => section(d, ids, h, 'open')),
    [...section(d, ids, 'Done', 'done'), ...section(d, ids, 'Retired', 'retired')],
  ];
  // notes that end in a task's ID, as one that points at a task would, at the head of any list
  for (let n = d.int(5); n > 0 && ids.length; n--) {
    const lines = d.pick(built);
    const lists = lines.flatMap((line, i) => (line === '<ul>' ? [i + 1] : []));
    lines.splice(d.pick(lists), 0, `<li>see <code>${d.pick(ids)}</code></li>`);
  }
  return [page(built[0]!), page(built[1]!)];
}

// ---- what the notes hold, read back ---------------------------------------------------------

interface Held { as: string; under: string[] }

/** Each task by its ID, with every place that holds it. */
function tasksIn(...texts: string[]) {
  const held = new Map<string, Held[]>();
  for (const text of texts) {
    for (const [item] of walk(parseNote(text).items)) {
      if (!item.task || !item.tail) continue;
      // a task that is not ticked has no day it was done, once anything has put it right
      const tail = item.ticked ? item.tail : { ...item.tail, dates: { ...item.tail.dates, done: undefined } };
      const under = [...walk(item.children)].flatMap(([i]) => (i.tail ? [i.tail.id] : []));
      held.set(item.tail.id, [...(held.get(item.tail.id) ?? []), { as: JSON.stringify([item.words, item.ticked, tail]), under }]);
    }
  }
  return held;
}

/** Each note line with where it is: under its parent's words, or under a heading of one note. */
function noteLines(...texts: string[]): string[] {
  return texts.flatMap((text, note) => [...walk(parseNote(text).items)].filter(([item]) => !item.box).map(([item, above]) => {
    const line = text.slice(text.lastIndexOf('\n', item.at) + 1, text.indexOf('\n', item.at)).trim();
    return `${above.at(-1)?.words ?? `${note} ${item.heading}`} | ${line}`;
  }));
}

// ---- random commands ------------------------------------------------------------------------

/** A command, and the IDs of the tasks it may change. */
function command(d: Dice, before: ReturnType<typeof tasksIn>): { argv: string[]; named: string[] } {
  const ids = [...before.keys()];
  const id = () => (ids.length ? d.pick(ids) : 'zz9zz');
  const a = id();
  const under = before.get(a)?.flatMap((h) => h.under) ?? [];
  const closed = [...before].filter(([, held]) => held.some((h) => JSON.parse(h.as)[1])).map(([key]) => key);
  const all: (() => { argv: string[]; named: string[] })[] = [
    () => ({ argv: ['add', d.pick(WORDS.slice(0, 10)), d.pick(WORDS.slice(0, 10))], named: [] }),
    () => ({ argv: ['done', a, ...(d.chance(0.5) ? ['--all'] : [])], named: [a, ...under] }),
    () => ({ argv: ['done', d.pick(WORDS.slice(0, 10))], named: ids }),
    () => ({ argv: ['undo', a], named: [a] }),
    () => {
      const how = d.pick([['--due', '2027-05-01'], ['--due', 'none'], ['--role', 'maker'], ['--heading', 'Hands'], ['--heading', 'New']]);
      return { argv: ['set', a, ...how], named: [a] };
    },
    () => { const b = id(); return { argv: ['retire', a, b], named: [a, b] }; },
    () => ({ argv: ['file'], named: closed }),
    () => ({ argv: ['list', ...d.pick([[], ['--overdue'], ['--oldest', '3']])], named: [] }),
  ];
  return d.pick(all)();
}

type Vault = ReturnType<typeof tasksVault>;

/** Whether the done note holds an open task that the next write moves back. */
const leftOpen = (done: string): boolean => [...walk(parseNote(done).items)]
  .some(([item, above]) => item.task && !item.ticked && ![item, ...above].some((i) => i.tail?.dates.retired));

/** Runs a command, its nth write failing where `failAt` says so. */
function runFailing(v: Vault, argv: string[], failAt: number) {
  let writes = 0;
  setTaskDeps({
    write: (root, rel, text) => {
      if (++writes === failAt) throw new Error('disk full');
      writeAtomic(root, rel, text);
    },
  });
  return v.run(...argv);
}

/** That each task one line held before is still there, and reads the same unless it was named. */
function checkTasks(before: ReturnType<typeof tasksIn>, after: ReturnType<typeof tasksIn>, named: string[], where: string): void {
  for (const [id, held] of before) {
    if (held.length !== 1) continue;
    assert.ok(after.has(id), `${id} is gone\n${where}`);
    if (!named.includes(id)) assert.ok(after.get(id)!.some((h) => h.as === held[0]!.as), `${id} changed\n${where}`);
  }
}

/** One random command and what must hold after it; `reference` are the words that must survive. */
function step(d: Dice, v: Vault, reference: Map<string, number>, label: string) {
  const before = tasksIn(v.tasks(), v.done());
  const notesWere = new Set(noteLines(v.tasks(), v.done()));
  const { argv, named } = command(d, before);
  const failAt = d.chance(0.25) ? 1 + d.int(5) : 0;
  const open = leftOpen(v.done());
  const got = runFailing(v, argv, failAt);
  const where = `${label}: ${argv.join(' ')}\n${got.out}${got.err}\n--- tasks\n${v.tasks()}\n--- done\n${v.done()}`;
  assert.ok(got.code === 0 || got.code === 1 || (got.code === 3 && failAt > 0), where);
  const words = wordLines(v.tasks(), v.done());
  assert.deepEqual(lost(reference, words), [], where);
  checkTasks(before, tasksIn(v.tasks(), v.done()), named, where);
  // a note goes only with the task it hangs under, and no command writes to it
  assert.deepEqual(noteLines(v.tasks(), v.done()).filter((line) => !notesWere.has(line)), [], where);
  const cut = got.code === 3;
  const returned = open && !leftOpen(v.done());
  return { cut, returned, ran: got.code === 0 ? argv[0]! : '', reference: cut ? reference : words };
}

test('no run of commands loses a line of words or changes a task it did not name', (t) => {
  const ran: string[] = [];
  let cut = 0;
  let returned = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const d = dice(seed);
    const [tasks, done] = notes(d);
    const v = tasksVault(t, tasks, done);
    // the notes as they were before the last run of commands that were cut short
    let reference = wordLines(tasks, done);
    for (let i = 0; i < 12; i++) {
      const got = step(d, v, reference, `seed ${seed}, step ${i}`);
      reference = got.reference;
      cut += Number(got.cut);
      returned += Number(got.returned);
      ran.push(got.ran);
    }
  }
  // the runs reached what they are meant to test
  for (const name of ['add', 'done', 'undo', 'set', 'retire', 'file']) {
    const times = ran.filter((r) => r === name).length;
    assert.ok(times > 20, `${name} ran ${times} times`);
  }
  assert.ok(cut > 40, `only ${cut} runs were cut short`);
  assert.ok(returned > 40, `only ${returned} runs moved an open task back`);
});
