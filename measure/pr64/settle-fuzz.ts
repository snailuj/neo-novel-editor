// Random histories of a server and a laptop that both edit, make, move and delete the same few
// pages, and of the cycles that settle their clashes. After each cycle that ended `ok`:
//   - every word either side wrote and did not remove is on the remote, or still on the laptop;
//   - a file one side alone changed is as that side has it; in a clash the server's words stay in
//     the page, a .json is whole as the server has it, and the laptop's whole version is a file
//     of its own under Conflicts/;
//   - no file holds conflict markers, git status is clean, the remote holds what the server holds,
//     and a client that follows /v1/changes holds what the disk holds;
//   - a second cycle changes nothing.
// A cycle that ended `conflict` must have pushed nothing and left the library as it was. In every
// second history git turns line ends into CRLF on disk, as Git for Windows does when installed.
// node settle-fuzz.ts <checkout> [first seed = 0] [last seed, not run = 40] [stop after minutes = 60]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { filesAt, grep, inUse, random, run, sleep, versionOf, World, wrongAfterOk } from './common.ts';

const number = (i: number, otherwise: number) => (process.argv[i] === undefined ? otherwise : Number(process.argv[i]));
const [FROM, TO, MINUTES] = [number(3, 0), number(4, 40), number(5, 60)];
const LONG = 'A very long title that goes on about the tides and the harbour and the old lamp on the hill that nobody lit again';
const PAGES = ['wiki/tides.html', 'wiki/two words.html', `wiki/${LONG}.html`, 'wiki/\u6e2f caf\u00e9.html', 'old/a.html', 'old/b.html', 'book-1/book.json', 'marks.json'];
const FRESH = ['wiki/new page.html', 'fresh/x.html', 'made/deep/er/z.html', 'fresh/more.json'];

const count: Record<string, number> = { cycles: 0, merges: 0, clashes: 0, copies: 0, conflicts: 0, refusedAsInUse: 0 };
const failures: Record<string, { times: number; example: string }> = {};
class Broken extends Error {}

const wordsIn = (text: string): string[] => text.match(/\bw\d+z\b/g) ?? [];

/** The files of one side, as its editor reaches them. */
interface Side {
  name: string;
  files(): string[];
  read(p: string): string;
  write(p: string, text: string): Promise<void>;
  remove(p: string): Promise<void>;
  move(from: string, to: string): Promise<void>;
}

class History {
  w = new World();
  trace: string[] = [];
  /** Words a person took out, so they may be missing. */
  removed = new Set<string>();
  made = new Set<string>();
  n = 0;
  R: () => number;
  server: Side;
  laptop: Side;

  constructor(seed: number) {
    this.R = random(seed);
    if (seed % 2) for (const clone of [this.w.hoard.repo, this.w.hoard.other]) run(clone, 'config', 'core.autocrlf', 'true');
    this.server = this.serverSide();
    this.laptop = this.laptopSide();
  }

  pick<T>(from: T[]): T { return from[Math.floor(this.R() * from.length)]!; }
  say(line: string): void { this.trace.push(line); }
  broken(rule: string, detail = ''): never { this.say(`BROKEN: ${rule}. ${detail}`); throw new Broken(rule); }

  word(): string { const w = `w${this.n += 1}z`; this.made.add(w); return w; }
  line(): string { return `<p>${this.word()}</p>`; }
  text(p: string): string {
    if (p.endsWith('.json')) return `${JSON.stringify(Object.fromEntries(['a', 'b', 'c'].map((k) => [k, this.word()])), null, 2)}\n`;
    return `${Array.from({ length: 8 }, () => this.line()).join('\n')}\n`;
  }

  /** A request, sent again for a while where Windows refused the server a file. */
  async answered(what: string, send: () => Promise<{ status: number; json: any }>): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      const { status, json } = await send();
      if (status === 200) return;
      const why = this.w.errors.at(-1) ?? '';
      if (status !== 500 || !inUse(why) || attempt === 10) this.broken(`${what} was answered ${status} ${json?.code}`, why.split('\n')[0]);
      count.refusedAsInUse! += 1;
      await sleep(300);
    }
  }

  serverSide(): Side {
    const api = () => this.w.clients[0]!.api;
    const at = (p: string) => versionOf(readFileSync(this.w.at(p)));
    return {
      name: 'server',
      files: () => this.w.files(),
      read: (p) => readFileSync(this.w.at(p), 'utf8'),
      write: (p, text) => this.answered('a save', () => api().put(p, text, existsSync(this.w.at(p)) ? { 'If-Match': `"${at(p)}"` } : { 'If-None-Match': '*' })),
      remove: (p) => this.answered('a delete', () => api().del(p, at(p))),
      move: (a, b) => this.answered('a move', () => api().move(a, b, at(a))),
    };
  }

  laptopSide(): Side {
    const at = (p: string) => path.join(this.w.hoard.other, 'library', ...p.split('/'));
    const folder = (p: string) => mkdirSync(path.dirname(at(p)), { recursive: true });
    return {
      name: 'laptop',
      files: () => [...filesAt(this.w.hoard.other, 'HEAD').keys()].filter((p) => existsSync(at(p))),
      read: (p) => readFileSync(at(p), 'utf8'),
      write: async (p, text) => { folder(p); writeFileSync(at(p), text); },
      remove: async (p) => rmSync(at(p)),
      move: async (a, b) => { folder(b); renameSync(at(a), at(b)); },
    };
  }

  /** Lines are changed near the top, so two sides often meet. */
  changedLines(text: string): string {
    const lines = text.split('\n');
    const i = Math.floor(this.R() * Math.min(5, lines.length));
    const k = this.R();
    if (k < 0.5) lines[i] = this.line();
    else if (k < 0.85) lines.splice(i, 0, this.line());
    else lines.splice(i, 1);
    return lines.join('\n');
  }

  changedJson(text: string): string {
    const all = JSON.parse(text) as Record<string, string>;
    all[this.pick(['a', 'b', 'c', 'd'])] = this.word();
    return `${JSON.stringify(all, null, 2)}\n`;
  }

  async rewrite(side: Side, p: string): Promise<void> {
    const old = side.read(p);
    const text = p.endsWith('.json') ? this.changedJson(old) : this.changedLines(old);
    const left = new Set(wordsIn(text));
    for (const w of wordsIn(old)) if (!left.has(w)) this.removed.add(w);
    await side.write(p, text);
    this.say(`${side.name} edits ${p}, now ${wordsIn(text).join(' ')}`);
  }

  async edit(side: Side): Promise<void> {
    const files = side.files().filter((p) => !p.startsWith('Conflicts/') && p !== 'wiki/shared.html');
    // Both sides tend to work in the same few pages, or little would clash.
    const busy = files.filter((p) => ['wiki/tides.html', `wiki/${LONG}.html`, 'marks.json'].includes(p));
    const k = this.R();
    const p = busy.length && this.R() < 0.75 ? this.pick(busy) : files.length ? this.pick(files) : undefined;
    if (!p || k > 0.9) {
      const fresh = this.pick(FRESH);
      if (files.includes(fresh)) return;
      await side.write(fresh, this.text(fresh));
      this.say(`${side.name} makes ${fresh}`);
    } else if (k < 0.7) await this.rewrite(side, p);
    else if (k < 0.8) {
      for (const w of wordsIn(side.read(p))) this.removed.add(w);
      await side.remove(p);
      this.say(`${side.name} deletes ${p}`);
    } else await this.rename(side, p, files);
  }

  async rename(side: Side, p: string, files: string[]): Promise<void> {
    const to = `${this.pick(['wiki', 'else'])}/moved by the ${side.name}.html`;
    if (p.endsWith('.json') || files.includes(to)) return;
    await side.move(p, to);
    this.say(`${side.name} moves ${p} to ${to}`);
  }

  wordsAt(repo: string, ref: string): Set<string> { return new Set(wordsIn(grep(repo, 'w[0-9]+z', ref, '-h', '-o'))); }

  commitLaptop(): void {
    const { other } = this.w.hoard;
    run(other, 'add', '-A');
    if (run(other, 'status', '--porcelain').trim()) run(other, 'commit', '-qm', 'from the laptop');
  }

  /** The person at the laptop pulls; in a clash they keep both sides' lines, and the laptop's .json. */
  pull(): void {
    const { other } = this.w.hoard;
    const before = this.wordsAt(other, 'HEAD');
    if (spawnSync('git', ['pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main'], { cwd: other }).status === 0) return;
    for (const p of new Set(run(other, 'diff', '--name-only', '--diff-filter=U', '-z').split('\0').filter(Boolean))) this.resolve(p);
    run(other, 'add', '-A');
    run(other, 'commit', '-q', '--no-edit');
    const after = this.wordsAt(other, 'HEAD');
    for (const w of [...before, ...this.wordsAt(other, 'FETCH_HEAD')]) if (!after.has(w)) this.removed.add(w);
  }

  resolve(p: string): void {
    const { other } = this.w.hoard;
    const file = path.join(other, ...p.split('/'));
    if (!existsSync(file)) return;
    if (!p.endsWith('.json')) {
      writeFileSync(file, readFileSync(file, 'utf8').split('\n').filter((line) => !/^(<{7}|={7}|>{7})/.test(line)).join('\n'));
      return;
    }
    const whole = [2, 3].map((stage) => spawnSync('git', ['show', `:${stage}:${p}`], { cwd: other, encoding: 'utf8' })).find((r) => r.status === 0);
    writeFileSync(file, whole!.stdout);
  }

  async laptopTurn(): Promise<void> {
    if (this.R() < 0.3) this.pull();
    for (let i = 0; i <= this.R() * 3; i += 1) { await this.edit(this.laptop); this.commitLaptop(); }
    this.push();
  }

  push(): void {
    const { other } = this.w.hoard;
    for (let i = 0; i < 2; i += 1) {
      if (spawnSync('git', ['push', '-q', 'origin', 'HEAD:main'], { cwd: other }).status === 0) return;
      this.pull();
    }
    run(other, 'push', '-q', 'origin', 'HEAD:main');
  }

  /** One cycle, tried again where Windows refused git a file. False when it ended in `conflict`. */
  async cycle(): Promise<boolean> {
    const { repo, remote } = this.w.hoard;
    const theirs = run(remote, 'rev-parse', 'main').trim();
    const before = run(repo, 'rev-parse', 'HEAD').trim();
    const lines = this.w.library.lines.length;
    count.cycles! += 1;
    for (let attempt = 1; ; attempt += 1) {
      const s = await this.w.library.sync.runOnce();
      this.say(`cycle: ${s.state} ${s.message}`);
      if (s.state === 'conflict') { this.checkConflict(theirs); return false; }
      if (s.state === 'ok') break;
      if (!inUse(s.message) || attempt === 10) this.broken(`a cycle ended ${s.state}`, s.message);
      count.refusedAsInUse! += 1;
      await sleep(500);
    }
    this.checkMerges(before, this.w.library.lines.slice(lines).filter((l: any) => l.msg === 'sync.clash_settled'));
    await this.checkAll();
    return true;
  }

  checkConflict(theirs: string): void {
    const { repo, remote } = this.w.hoard;
    count.conflicts! += 1;
    if (run(remote, 'rev-parse', 'main').trim() !== theirs) this.broken('a conflict was pushed');
    if (run(repo, 'status', '--porcelain').trim()) this.broken('a conflict left the library changed', run(repo, 'status', '--porcelain'));
  }

  async checkAll(): Promise<void> {
    const { hoard, clients } = this.w;
    const [wrong] = wrongAfterOk(hoard);
    if (wrong) this.broken('the clone is not in order', wrong);
    const there = this.wordsAt(hoard.remote, 'main'), laptop = this.wordsAt(hoard.other, 'HEAD');
    const lost = [...this.made].filter((w) => !there.has(w) && !laptop.has(w) && !this.removed.has(w));
    if (lost.length) this.broken('words are lost', lost.join(' '));
    for (const p of this.w.files().filter((name) => name.endsWith('.json'))) {
      try { JSON.parse(readFileSync(this.w.at(p), 'utf8')); } catch (err) { this.broken('a .json does not parse', `${p}: ${String(err)}`); }
    }
    for (const c of clients) {
      await this.w.follow(c);
      const differs = await this.w.differs(c);
      if (differs) this.broken('a client differs from the disk', differs);
    }
  }

  checkMerges(before: string, settled: any[]): void {
    const { repo } = this.w.hoard;
    for (const commit of run(repo, 'rev-list', '--merges', '--first-parent', `${before}..HEAD`).split('\n').filter(Boolean)) {
      count.merges! += 1;
      const clash = settled.find((l) => l.commit === commit);
      this.checkMerge(commit, clash?.paths ?? [], clash?.copies ?? []);
    }
  }

  checkMerge(commit: string, clashes: string[], copies: string[]): void {
    const { repo } = this.w.hoard;
    const bases = run(repo, 'merge-base', '--all', `${commit}^1`, `${commit}^2`).trim().split('\n');
    const [base, server, laptop, merged] = [bases[0]!, `${commit}^1`, `${commit}^2`, commit].map((ref) => filesAt(repo, ref));
    count.clashes! += clashes.length;
    count.copies! += copies.length;
    const saved = new Set(copies.map((p) => merged!.get(p)));
    for (const p of clashes) this.checkClash(p, server!.get(p), laptop!.get(p), merged!.get(p), saved);
    if (bases.length > 1) return;
    // A page that one side moved takes the other side's words under its new name; the words are counted elsewhere.
    const moved = new Set([server, laptop].flatMap((_, i) => run(repo, 'diff', '-M', '--name-only', '--diff-filter=R', '-z', bases[0]!, `${commit}^${i + 1}`).split('\0')));
    for (const p of new Set([...base!.keys(), ...server!.keys(), ...laptop!.keys()])) {
      if (clashes.includes(p) || moved.has(`library/${p}`)) continue;
      this.checkOneSided(p, base!.get(p), server!.get(p), laptop!.get(p), merged!.get(p));
    }
  }

  checkClash(p: string, server: string | undefined, laptop: string | undefined, merged: string | undefined, saved: Set<string | undefined>): void {
    if (!server || !laptop) {
      if ((server || laptop) && merged !== (server ?? laptop)) this.broken('a page one side deleted is not as the other side left it', p);
      return;
    }
    if (!saved.has(laptop)) this.broken('the laptop\'s whole version is not under Conflicts/', p);
    if (p.endsWith('.json') && merged !== server) this.broken('a clashing .json is not the server\'s', p);
    const read = (id: string) => wordsIn(run(this.w.hoard.repo, 'cat-file', 'blob', id));
    const now = new Set(merged ? read(merged) : []);
    const lost = read(server).filter((w) => !now.has(w));
    // A word of a line the server left alone may have been taken out by the laptop.
    if (lost.some((w) => !this.removed.has(w))) this.broken('the server\'s words are not in the page', `${p}: ${lost.join(' ')}`);
  }

  checkOneSided(p: string, base: string | undefined, server: string | undefined, laptop: string | undefined, merged: string | undefined): void {
    const want = server === base ? laptop : laptop === base || laptop === server ? server : merged;
    if (merged !== want) this.broken('a change made on one side alone is not kept', p);
  }

  async play(): Promise<void> {
    await this.w.open();
    for (const p of PAGES) await this.server.write(p, this.text(p));
    if (!await this.cycle()) this.broken('the first cycle ended in a conflict');
    this.pull();
    for (let round = 0; round < 4; round += 1) {
      for (let i = 0; i <= this.R() * 3; i += 1) await this.edit(this.server);
      await this.laptopTurn();
      if (!await this.cycle()) return; // it waits for a person, who is not here
      const head = run(this.w.hoard.repo, 'rev-parse', 'HEAD');
      await this.w.library.sync.runOnce();
      if (head !== run(this.w.hoard.repo, 'rev-parse', 'HEAD')) this.broken('a second cycle with nothing new made a commit');
    }
    this.pull();
    this.push();
    if (await this.cycle() && run(this.w.hoard.repo, 'rev-parse', 'HEAD^{tree}') !== run(this.w.hoard.other, 'rev-parse', 'HEAD^{tree}')) this.broken('the laptop and the server do not end alike');
  }
}

async function history(seed: number): Promise<void> {
  const h = new History(seed);
  try { await h.play(); } catch (err) {
    const rule = err instanceof Broken ? err.message : `threw: ${(err as Error).message.split('\n')[0]!.slice(0, 160)}`;
    failures[rule] ??= { times: 0, example: `seed ${seed}\n  ${h.trace.join('\n  ')}${err instanceof Broken ? '' : `\n${(err as Error).stack}`}` };
    failures[rule]!.times += 1;
  }
  await h.w.stop().catch((err: unknown) => { failures[`the server did not stop: ${String(err).slice(0, 120)}`] = { times: 1, example: `seed ${seed}` }; });
  await h.w.cleanUp();
}

const start = Date.now();
let seed = FROM;
for (; seed < TO && Date.now() - start < MINUTES * 60_000; seed += 1) await history(seed);
if (seed > FROM && !count.clashes) failures['no history had a clash, so this shows nothing'] = { times: 1, example: '' };
for (const [rule, f] of Object.entries(failures)) console.error(`${rule} (${f.times})\n${f.example}\n`);
console.log(JSON.stringify({
  check: 'settle-fuzz', platform: process.platform, node: process.version, git: run('.', 'version').trim(), seeds: [FROM, seed], asked: TO, minutes: Math.round((Date.now() - start) / 6000) / 10,
  ...count, failures: Object.fromEntries(Object.entries(failures).map(([rule, f]) => [rule, f.times])),
}));
process.exit(Object.keys(failures).length ? 1 : 0);
