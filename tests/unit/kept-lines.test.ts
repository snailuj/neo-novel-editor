// Rule: every line the writer left standing in one of NEO's own pages is in the page's file or is
// offered beside it, two alike as two, until the writer closes that. Held over random runs on the
// real pane (pane-edit.ts, note-edit.ts, pane-marks.ts) with a made-up file and a drawn page.
import { beforeEach } from 'node:test';
import { afterEach, expect, it, mock } from './note-editor/kit.ts';
import type { Mark } from '../../src/generated/hoard-marks-v1.js';
import { startPaneMarks } from '../../src/hoard/marks/pane-marks.ts';
import { unsentReplies, unsentWords } from '../../src/hoard/marks/unsent.ts';

const RUNS = Number(process.env['KEPT_RUNS'] ?? 80);
const SEED = Number(process.env['KEPT_SEED'] ?? 20261226);
const STEPS = 25;
const OTHER = 'wiki/Other.html';
const START = '<p data-block="b1">The harbour.</p><p data-block="b2">* * *</p><p data-block="b3">Night falls.</p>';
// few, so that lines often read alike
const LINES = ['* * *', 'The harbour.', 'Rope.', 'Nobody comes.'];

/** How a save goes: made or not; and NEO hears at once, or late, before the page is left, or is told that it failed. At a quit it never hears late. */
const DISK = ['made', 'made', 'made', 'fails', 'fails though made', 'fails late', 'made, heard late', 'refused'] as const;
type Disk = typeof DISK[number];

const globals = globalThis as unknown as Record<string, unknown>;
globals['CSS'] = { highlights: new Map(), escape: String };
globals['Highlight'] = class {};
Element.prototype.scrollIntoView = () => {};

const texts = (html: string) => [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('p')].map((p) => p.textContent);
const countOf = (all: readonly string[], text: string) => all.filter((one) => one === text).length;
const turns = async () => { for (let i = 0; i < 4; i++) await new Promise((resolve) => { setImmediate(resolve); }); };

/** NEO's window on a library of two pages, which can be closed and opened again. */
class Neo {
  id = 'wiki/Vell.html';
  files = new Map([[this.id, START], [OTHER, '<p>Other.</p>']]);
  disk: Disk = 'made';
  draws = 0;
  body!: HTMLDivElement;
  open!: (id: string) => Promise<void>;
  rename!: (to: string) => Promise<void>;
  // each line as it was last known to be in the file, and those a save may have taken otherwise since
  private known = new Map<Element, string>();
  private otherwise = new Set<Element>();
  // the line last typed in, and what it was before
  last: { line: HTMLElement; was: string } | null = null;
  // the words that the last save NEO was told of had
  confirmed: string[] = [];
  private late: (() => void)[] = [];
  private closed: (() => void)[] = [];

  get file() { return texts(this.files.get(this.id)!); }
  get lines() { return [...this.body.children] as HTMLElement[]; }
  get offered(): string[] {
    const box = document.querySelector<HTMLElement>('.hoard-note-beside')!;
    return box.hidden ? [] : box.querySelector('.hoard-note-beside-words')!.textContent.split('\n');
  }

  private save({ page, before, after }: { page: string; before: string; after: string }) {
    if (this.files.get(page) !== before) return { ok: false, reason: 'stale' };
    if (this.disk === 'refused') return { ok: false, reason: 'held' };
    if (/made/.test(this.disk)) this.files.set(page, after);
    const answer = () => {
      if (this.disk.startsWith('fails')) throw new Error('the disk could not be reached');
      this.isIn();
      return { ok: true };
    };
    const { disk } = this;
    if (!disk.endsWith('late')) return answer();
    return new Promise((resolve, reject) => {
      this.late.push(() => {
        this.disk = disk;
        try { resolve(answer()); } catch (err) { reject(err); }
      });
    });
  }

  /** The lines that stand are known to be in the file, as far as it has them. */
  private isIn() {
    for (const line of this.lines.filter((p) => this.file.includes(p.textContent))) {
      if (this.known.get(line) !== line.textContent) this.confirmed.push(line.textContent);
      this.known.set(line, line.textContent);
      this.otherwise.delete(line);
    }
  }

  /** What the writer left standing that is not known to be in the file. */
  get typed() { return this.lines.filter((p) => this.known.get(p) !== p.textContent || this.otherwise.has(p)).map((p) => p.textContent); }
  /** Before a step that may save. */
  mayBeSent() { for (const line of this.lines) if (this.known.get(line) !== line.textContent) this.otherwise.add(line); }

  /** What waits for the answers that are late, done as each comes. */
  async past(work: Promise<void>) {
    const done = work.then(() => true);
    do for (const answer of this.late.splice(0)) answer();
    while (!await Promise.race([done, turns()]));
    await turns();
  }

  async start() {
    document.body.replaceChildren();
    const listen = window.addEventListener.bind(window);
    window.addEventListener = ((...args: Parameters<typeof listen>) => {
      listen(...args);
      this.closed.push(() => { window.removeEventListener(...args); });
    }) as typeof window.addEventListener;
    const root = document.body.appendChild(document.createElement('div'));
    const body = this.body = root.appendChild(document.createElement('div'));
    const leaving: (() => Promise<void>)[] = [];
    const shown: ((page: unknown) => void)[] = [];
    const renamed: ((from: string, to: string) => void)[] = [];
    let current = '';
    const show = async (id: string) => {
      for (const fn of leaving) await fn();
      const html = this.files.get(id)!;
      current = id;
      this.draws++;
      body.replaceChildren(...[...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('p')].map((p) => document.importNode(p, true)));
      this.known = new Map(this.lines.map((line) => [line, line.textContent]));
      this.otherwise.clear();
      for (const fn of shown) fn({ id, title: id, html });
    };
    const answers: Record<string, (payload: never) => unknown> = {
      'pages.edit': (change) => this.save(change),
      'pages.read': ({ id }: { id: string }) => ({ html: this.files.get(id) }),
      'pages.list': () => [],
      'marks.list': () => [],
      'review.owners': () => ({ librarian: [] }),
    };
    const place = { page: root, list: root, side: root, shows: () => true };
    startPaneMarks({
      invoke: async (channel: string, payload: never) => answers[channel]!(payload),
      on: () => {},
      book: () => null,
    } as unknown as Parameters<typeof startPaneMarks>[0], {
      place, seen: () => true, parts: { fields: () => [], holds: () => false, inList: () => false, keyboard: () => null }, listStatus: document.createElement('p'), root, body,
      shown: () => null, open: show, reload: () => show(current), took: () => {},
      onShown: (fn: never) => { shown.push(fn); }, beforeLeave: (fn: never) => { leaving.push(fn); }, onRenamed: (fn: never) => { renamed.push(fn); }, library: () => [], head: () => {}, held: async () => {}, noteView: () => {},
    } as unknown as Parameters<typeof startPaneMarks>[1], { vault: 'v', pages: () => ({ get: () => undefined }) });
    window.addEventListener = listen;
    this.open = show;
    this.rename = async (to) => {
      for (const fn of leaving) await fn();
      this.files.set(to, this.files.get(this.id)!);
      this.files.delete(this.id);
      for (const fn of renamed) fn(this.id, to);
      this.id = to;
      await show(to);
    };
    await turns();
  }

  /** The window gone, with what it was doing answered or not, and another on the same page. */
  async again() {
    window.dispatchEvent(new Event('beforeunload'));
    await turns();
    for (const close of this.closed.splice(0)) close();
    this.late = [];
    await this.start();
    await this.open(this.id);
    await turns();
  }

  /** A line made to read `text`. */
  write(line: HTMLElement, text: string) {
    this.last = { line, was: line.textContent };
    line.textContent = text;
    this.type();
  }

  type() {
    this.body.dispatchEvent(new InputEvent('input', { inputType: 'insertText', bubbles: true }));
  }
}

type Pick = <T>(list: readonly T[]) => T;
const paragraph = (text: string) => Object.assign(document.createElement('p'), { textContent: text });
const STEP: Record<string, (neo: Neo, pick: Pick) => void | Promise<void>> = {
  'more in a line': (neo, pick) => {
    const line = pick(neo.lines);
    neo.write(line, line.textContent + pick([' Late.', ' Alone.']));
  },
  'a line typed over': (neo, pick) => { neo.write(pick(neo.lines), pick(LINES)); },
  'taken out again': (neo) => { if (neo.last && neo.lines.includes(neo.last.line)) neo.write(neo.last.line, neo.last.was); },
  Enter: (neo, pick) => {
    const line = paragraph(pick(LINES));
    pick(neo.lines).after(line);
    neo.type();
  },
  'an offered line typed again': (neo, pick) => {
    if (!neo.offered.length) return;
    pick(neo.lines).after(paragraph(pick(neo.offered)));
    neo.type();
  },
  'a line moved': (neo, pick) => {
    const from = pick(neo.lines);
    const line = paragraph(from.textContent);
    pick(neo.lines).before(line);
    if (neo.lines.length > 2) from.remove();
    neo.type();
  },
  'a line gone': (neo, pick) => {
    if (neo.lines.length < 3) return;
    pick(neo.lines).remove();
    neo.type();
  },
  'the offer closed': () => {
    const box = document.querySelector<HTMLElement>('.hoard-note-beside')!;
    if (box.hidden) return;
    for (const name of ['Remove these words', 'Remove them for good']) [...box.querySelectorAll('button')].find((b) => b.textContent === name)!.click();
  },
  'a pause': async () => { mock.timers.tick(800); await turns(); },
  'another page and back': async (neo) => {
    await neo.past(neo.open(OTHER));
    await neo.past(neo.open(neo.id));
  },
  'a quit': (neo) => neo.again(),
  'a new name': (neo) => neo.past(neo.rename(`wiki/Vale ${neo.draws}.html`)),
};
const ELSEWHERE = (neo: Neo, pick: Pick) => {
  neo.files.set(neo.id, neo.files.get(neo.id)!.replace(pick(['Night falls.', 'Rope.', 'The harbour.']), 'Theirs.'));
};

type Chance = { next: () => number; pick: Pick };
function chance(seed: number): Chance {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, pick: (list) => list[Math.floor(next() * list.length)]! };
}

/** What stood on the page and beside it. */
const seenIn = (neo: Neo) => ({ draws: neo.draws, standing: neo.lines.map((p) => p.textContent), typed: neo.typed, offered: neo.offered });
type Seen = ReturnType<typeof seenIn>;

/** How many of `line` are to be on offer after a step, from what was there before it. */
function wanted(neo: Neo, before: Seen, line: string): number {
  // the lines have gone only once the page is drawn anew
  const drawn = neo.draws > before.draws;
  const [offered, typed, standing] = [before.offered, drawn ? before.typed : [], drawn ? before.standing : []].map((all) => countOf(all, line)) as [number, number, number];
  const there = countOf(neo.file, line);
  // one offered, then typed again and known to be saved, is the same one
  return neo.confirmed.includes(line) ? offered - there : Math.min(offered + typed, offered + standing - there);
}

const reached = (neo: Neo, before: Seen): Record<string, boolean> => ({
  offered: neo.offered.length > 0,
  'two alike offered': new Set(neo.offered).size < neo.offered.length,
  'let go': before.offered.length > neo.offered.length,
});

/**
 * One run. After each step that drew the page anew, each line that the writer had typed in and left
 * standing, and each that was offered, is in the file or on offer. Gives what the run went through.
 */
async function run(seed: number, { disk = DISK as readonly Disk[], elsewhere = true } = {}) {
  const { next, pick } = chance(seed);
  localStorage.clear();
  const neo = new Neo();
  await neo.start();
  await neo.past(neo.open(neo.id));
  const [seen, told] = [new Set<string>(), [] as string[]];
  for (let n = 0; n <= STEPS; n++) {
    neo.disk = pick(disk);
    if (elsewhere && next() < 0.05) ELSEWHERE(neo, pick);
    const name = n === STEPS ? 'a quit' : pick(Object.keys(STEP));
    const before = seenIn(neo);
    if (!/^(?:more|a line|an offered|the offer|taken|Enter)/.test(name)) neo.mayBeSent();
    neo.confirmed = [];
    await STEP[name]!(neo, pick);
    told.push(`${name} (${neo.disk}): page ${JSON.stringify(neo.lines.map((p) => p.textContent))}, file ${JSON.stringify(neo.file)}, offered ${JSON.stringify(neo.offered)}`);
    seen.add(name).add(neo.disk);
    for (const [what, is] of Object.entries(reached(neo, before))) if (is) seen.add(what);
    // nothing is that neither stood there nor was
    for (const line of neo.offered) expect([...before.offered, ...before.standing]).toContain(line);
    if (name === 'the offer closed') {
      expect(neo.offered).toEqual([]);
      continue;
    }
    for (const line of new Set([...before.offered, ...before.typed].filter((text) => text.trim()))) {
      expect(countOf(neo.offered, line), `seed ${seed}, “${line}”\n${told.join('\n')}`).toBeGreaterThanOrEqual(wanted(neo, before, line));
    }
  }
  return seen;
}

beforeEach(() => {
  mock.timers.enable({ apis: ['setTimeout'] });
  // each save that fails is told of there
  mock.method(console, 'warn', () => {});
});
afterEach(() => { mock.timers.reset(); mock.restoreAll(); });

it('every line the writer left standing is in the file or on offer', async () => {
  const seen = new Set<string>();
  for (let i = 0; i < RUNS; i++) for (const what of await run(SEED + i)) seen.add(what);
  expect([...Object.keys(STEP), ...DISK, 'offered', 'two alike offered', 'let go'].filter((what) => !seen.has(what))).toEqual([]);
});

// The words of a save that was made though NEO was told that it was not, then taken out: rare in the runs above.
for (const [how, more] of Object.entries({ 'and nothing else typed': '', 'and another line typed in': ' Late.' })) {
  it(`a line taken back to what it was is offered where the file has it otherwise, ${how}`, async () => {
    localStorage.clear();
    const neo = new Neo();
    await neo.start();
    await neo.past(neo.open(neo.id));
    neo.disk = 'fails though made';
    neo.write(neo.lines[0]!, 'The harbour. She waits.');
    mock.timers.tick(800);
    await turns();
    neo.disk = 'made';
    neo.write(neo.lines[0]!, 'The harbour.');
    if (more) neo.write(neo.lines[2]!, `Night falls.${more}`);
    mock.timers.tick(800);
    await turns();
    await neo.past(neo.open(OTHER));
    await neo.past(neo.open(neo.id));
    expect(neo.file).toEqual(['The harbour. She waits.', '* * *', `Night falls.${more}`]);
    expect(neo.offered).toEqual(['The harbour.']);
  });
}

it('nothing is offered where every save is made and nobody else writes', async () => {
  for (let i = 0; i < 40; i++) expect([...await run(SEED + i, { disk: ['made'], elsewhere: false })]).not.toContain('offered');
});

// Rule: a box is without its words after a restart only where that very text is among the page's marks as
// the writer's, once for each time it was written.
const about = { page: 'wiki/Vell.html', kind: 'comment', anchor: { exact: 'harbour' }, quote: 'On “harbour”' } as unknown as { page: string; kind: 'comment'; anchor: Mark['anchor']; quote: string };
const BOXES = {
  'a comment': () => {
    const box = document.createElement('textarea');
    const words = unsentWords('v', [box], () => about);
    const waiting = words.pickUp(about.page);
    // the page's anchor is the one read back
    if (waiting) about.anchor = waiting.anchor as Mark['anchor'];
    const mark = (body: string, id: string) => ({ id, kind: 'comment', anchor: about.anchor, created: { who: 'author' }, thread: [{ id, who: 'author', body }] }) as unknown as Mark;
    return {
      get: () => box.value,
      put: (text: string) => { box.value = text; box.dispatchEvent(new Event('input')); },
      send: (marks: string[]) => { const typed = words.keep(); words.sending(about.page, { kind: 'comment', body: typed[0]!.trim() }, typed, marks.map((body, i) => mark(body, String(i)))); return typed[0]!; },
      made: (typed: string) => { if (words.sent(about.page, about.anchor, [typed])) box.value = ''; },
      failed: () => { words.unsent(about.page); },
      found: (marks: string[]) => { if (words.found(about.page, marks.map((body, i) => mark(body, String(i))))) box.value = ''; },
    };
  },
  'an answer': () => {
    const replies = unsentReplies('v');
    const thread = (marks: string[]) => marks.map((body, i) => ({ id: String(i), who: 'author', body })) as Mark['thread'];
    return {
      get: () => replies.get('m'),
      put: (text: string) => { replies.keep('m', text); },
      send: (marks: string[]) => { replies.sending('m', replies.get('m'), thread(marks)); return replies.get('m'); },
      made: (typed: string) => { replies.sent('m', typed); },
      failed: () => { replies.unsent('m'); },
      found: (marks: string[]) => { replies.found({ id: 'm', thread: thread(marks) } as Mark); },
    };
  },
};
for (const [kind, start] of Object.entries(BOXES)) {
  it(`the words of ${kind} are in its box or among the page's marks after a restart`, () => {
    const seen = new Set<string>();
    for (let n = 0; n < 200; n++) {
      const { pick } = chance(SEED + n);
      localStorage.clear();
      let box = start();
      const marks: string[] = [];
      // how often each text was sent and is known to have arrived
      const heard: string[] = [];
      for (let step = 0; step < 20; step++) {
        const what = pick(['typed', 'typed', 'typed over', 'made', 'failed', 'lost', 'made, not heard']);
        seen.add(what);
        if (what === 'typed') { box.put(box.get() + pick(['Rope.', ' Soon.'])); continue; }
        if (what === 'typed over') { box.put(pick(['Rope.', 'Kelp.'])); continue; }
        if (!box.get().trim()) continue;
        const typed = box.send(marks);
        if (what.startsWith('made')) marks.push(typed.trim());
        if (what === 'made') { box.made(typed); heard.push(typed.trim()); }
        if (what === 'failed') box.failed();
        if (what === 'made' || what === 'failed') continue;
        if (pick([true, false])) box.put(box.get() + pick([' Soon.', ' Late.']));
        const before = box.get();
        box = start();
        box.found(marks);
        expect(before.endsWith(box.get())).toBe(true);
        const gone = before.slice(0, before.length - box.get().length).trim();
        if (!gone) continue;
        seen.add('let go');
        expect(countOf(marks, gone)).toBeGreaterThan(countOf(heard, gone));
        heard.push(gone);
      }
    }
    expect([...seen].sort()).toEqual(['failed', 'let go', 'lost', 'made', 'made, not heard', 'typed', 'typed over']);
  });
}
