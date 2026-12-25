// Random histories: two clients, a person at the server's own disk, git by hand, a second clone,
// sync cycles and restarts. After each step:
//   - no client write replaced, moved or deleted a text that client had not named;
//   - a read's version is the id of its bytes, and they are the bytes on the disk;
//   - after a cycle or a restart, a client that follows /v1/changes holds what the disk holds.
// node fuzz.ts <checkout> [first seed = 0] [last seed, not run = 50] [steps = 25] [stop after minutes = 60]
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { inUse, sleep, versionOf, World, type Client } from './common.ts';

const number = (i: number, otherwise: number) => (process.argv[i] === undefined ? otherwise : Number(process.argv[i]));
const [FROM, TO, STEPS, MINUTES] = [number(3, 0), number(4, 50), number(5, 25), number(6, 60)];
const NAMES = ['wiki/shared.html', 'wiki/a.html', 'wiki/b.html', 'wiki/sub/c.html', 'book-1/d.html', 'e.html', 'wiki/two words.html'];
const COMMON_TEXTS = ['shared v1', 'x', 'y'];

const steps: Record<string, number> = {};
/** What was refused because a file was in use. None of it is a fault of the server's. */
const refused: Record<string, number> = {};
const failures: Record<string, { times: number; example: string }> = {};
const count = (into: Record<string, number>, key: string) => { into[key] = (into[key] ?? 0) + 1; };

/** Ends a history: a rule is broken. */
class Broken extends Error {}
/** Ends a history early with nothing wrong. */
class Over extends Error {}

function random(seed: number): () => number {
  let a = Math.imul(seed + 1, 2654435761) >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function history(seed: number): Promise<void> {
  const w = new World();
  const R = random(seed);
  const pick = <T,>(from: T[]): T => from[Math.floor(R() * from.length)]!;
  const trace: string[] = [];
  const say = (line: string) => { trace.push(line); };
  const broken = (rule: string, detail = ''): never => { say(`BROKEN: ${rule}. ${detail}`); throw new Broken(rule); };
  const short = (v: string | null | undefined) => v?.slice(0, 7) ?? 'none';
  let n = 0;
  let lastSave: { c: Client; act: () => Promise<void> } | null = null;

  /** Something a person does to the files; tried for a second while another program holds one. */
  const byHand = async (what: string, act: () => void): Promise<boolean> => {
    for (let attempt = 1; ; attempt += 1) {
      try { act(); say(`by hand: ${what}`); return true; } catch (err) {
        if (!inUse(err)) throw err;
        if (attempt === 10) { count(refused, 'by hand'); say(`by hand, refused as in use: ${what}`); return false; }
        await sleep(100);
      }
    }
  };
  const run = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const git = (...args: string[]) => run(w.hoard.repo, ...args);
  /** git by hand; false when it had nothing to do or was refused. */
  const gitByHand = (what: string, act: () => void): boolean => {
    try { act(); say(`git by hand: ${what}`); return true; } catch (err) {
      if (inUse(err)) { count(refused, 'git by hand'); say(`git by hand, refused as in use: ${what}`); }
      return false;
    }
  };
  /** A 500 is allowed only where Windows refused the server a file. */
  const answered = (status: number) => {
    if (status < 500) return;
    const why = w.errors.at(-1) ?? 'no error was logged';
    if (!inUse(why)) broken(`the server answered ${status}`, why.split('\n')[0]);
    count(refused, `the server, which answered ${status}`);
  };
  const same = (a: Buffer | null, b: Buffer | null) => (a === null || b === null ? a === b : a.equals(b));

  const save = async (c: Client, p: string, text: string, base: string | null | undefined, label: string) => {
    const before = await w.disk(p);
    const r = await c.api.put(p, text, base ? { 'If-Match': `"${base}"` } : { 'If-None-Match': '*' });
    const after = await w.disk(p);
    say(`${c.name} ${label} ${p} "${text}" over ${short(base)}: ${r.status} ${r.json?.code ?? ''}`);
    answered(r.status);
    if (before && !same(before, after) && base !== versionOf(before)) broken('a save replaced a text its client had not read', `${p} held "${before}", now "${after}"`);
    if (r.status === 412 && (r.json.version ?? null) !== (before && versionOf(before))) broken('a 412 names another version than the disk holds');
    if (r.status !== 200) return;
    if (r.json.version !== versionOf(text)) broken('a save was given another version than its text has');
    c.seen.set(p, r.json.version);
  };

  const follows = async (when: string) => {
    for (const c of w.clients) {
      await w.follow(c);
      const wrong = await w.differs(c);
      if (wrong) broken(`a client differs from the disk after ${when}`, `${c.name}: ${wrong}`);
    }
  };
  /** One cycle; one that Windows stopped is tried again, and may not stay stopped. */
  const cycle = async () => {
    for (let attempt = 1; ; attempt += 1) {
      const s = await w.library.sync.runOnce();
      say(`cycle: ${s.state} ${s.state === 'ok' ? '' : s.message.slice(0, 120)}`);
      // Every page is gone and git took the folder with it; no server runs on that.
      if (/ENOENT.*scandir/.test(s.message)) throw new Over();
      if (s.state !== 'error' || !inUse(s.message)) { count(steps, `cycle ended ${s.state}`); return follows('a cycle'); }
      count(refused, 'a cycle');
      if (attempt === 10) broken('the sync stays stopped', s.message);
      await sleep(500);
    }
  };

  const act: Record<string, () => Promise<unknown>> = {
    async read() {
      const c = pick(w.clients), p = pick(NAMES), held = await w.disk(p);
      const r = await c.api.get(p);
      say(`${c.name} reads ${p}: ${r.status} ${r.status === 200 ? `"${r.body}"` : ''}`);
      answered(r.status);
      if (r.status === 404) { if (held) broken('a read missed a file that is on the disk', p); c.seen.set(p, null); }
      if (r.status !== 200) return;
      if (r.headers.etag !== `"${versionOf(r.body)}"`) broken('a read gave bytes under another version');
      if (!held?.equals(r.body)) broken('a read gave other bytes than the disk holds');
      c.seen.set(p, versionOf(r.body));
    },
    async save() {
      const c = pick(w.clients), p = pick(NAMES), text = `t${seed}.${n += 1}`, base = c.seen.get(p);
      lastSave = { c, act: () => save(c, p, text, base, 'sends again') };
      await save(c, p, text, base, 'saves');
    },
    async saveCommonText() { const c = pick(w.clients), p = pick(NAMES); await save(c, p, pick(COMMON_TEXTS), c.seen.get(p), 'saves'); },
    async sendAgain() { await lastSave?.act(); },
    async remove() {
      const c = pick(w.clients), p = pick(NAMES), base = c.seen.get(p), before = await w.disk(p);
      const r = await c.api.del(p, base ?? undefined);
      const after = await w.disk(p);
      say(`${c.name} deletes ${p} at ${short(base)}: ${r.status} ${r.json?.code ?? ''}`);
      answered(r.status);
      if (before && !after && base !== versionOf(before)) broken('a delete took a text its client had not read', `"${before}"`);
      if (r.status !== 200) return;
      if (after) broken('a delete was answered 200 and the file is there');
      c.seen.set(p, null);
    },
    async move() {
      const c = pick(w.clients), a = pick(NAMES), b = pick(NAMES), base = c.seen.get(a);
      if (a === b) return;
      const [from, onto] = [await w.disk(a), await w.disk(b)];
      const r = await c.api.move(a, b, base ?? undefined);
      const [fromNow, ontoNow] = [await w.disk(a), await w.disk(b)];
      say(`${c.name} moves ${a} to ${b} at ${short(base)}: ${r.status} ${r.json?.code ?? ''}`);
      answered(r.status);
      if (onto && !same(onto, ontoNow)) broken('a move replaced a file', `${b} held "${onto}"`);
      if (from && !fromNow && base !== versionOf(from)) broken('a move took a text its client had not read', `"${from}"`);
      if (r.status !== 200) return;
      if (!ontoNow || versionOf(ontoNow) !== r.json.version) broken('a move was given another version than the file has');
      c.seen.set(b, r.json.version); c.seen.set(a, null);
    },
    async handEdit() {
      const all = w.files(); if (!all.length) return;
      const p = pick(all), text = pick([...COMMON_TEXTS, `hand ${n += 1}`]);
      await byHand(`writes "${text}" in ${p}`, () => writeFileSync(w.at(p), text));
    },
    async handCreate() {
      const p = pick(NAMES), text = pick(['x', 'y', `made ${n += 1}`]); if (existsSync(w.at(p))) return;
      await byHand(`makes ${p} with "${text}"`, () => { mkdirSync(path.dirname(w.at(p)), { recursive: true }); writeFileSync(w.at(p), text); });
    },
    async handDelete() { const all = w.files(); if (!all.length) return; const p = pick(all); await byHand(`deletes ${p}`, () => rmSync(w.at(p))); },
    async handRename() {
      const all = w.files(), b = pick(NAMES); if (!all.length || existsSync(w.at(b))) return;
      const a = pick(all);
      await byHand(`renames ${a} to ${b}`, () => { mkdirSync(path.dirname(w.at(b)), { recursive: true }); renameSync(w.at(a), w.at(b)); });
    },
    async gitCommit() { gitByHand('commit of everything', () => { git('add', '-A'); git('commit', '-qm', 'by hand'); }); },
    async gitRestore() { gitByHand('checkout of the library from HEAD', () => git('checkout', '-q', 'HEAD', '--', 'library')); },
    async gitReset() { gitByHand('reset --hard HEAD~1', () => git('reset', '-q', '--hard', 'HEAD~1')); },
    async gitStash() {
      let stashed = false;
      gitByHand('stash', () => { if (/No local/.test(git('stash', '-u'))) throw new Error('nothing to stash'); stashed = true; });
      if (!stashed) return;
      if (R() < 0.7) { await act.read!(); await act.read!(); }
      if (gitByHand('stash pop', () => git('stash', 'pop', '-q'))) return;
      gitByHand('checkout -f, and the stash dropped', () => { git('checkout', '-q', '-f'); git('stash', 'drop'); });
    },
    async otherClone() {
      const other = w.hoard.other, p = pick(NAMES), f = path.join(other, 'library', ...p.split('/')), text = pick(['x', `other ${n += 1}`]), remove = R() < 0.4;
      gitByHand(`a second clone pushes ${p}`, () => {
        run(other, 'pull', '-q', '--rebase', 'origin', 'main');
        if (existsSync(f) && remove) rmSync(f); else { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); }
        run(other, 'add', '-A'); run(other, 'commit', '-qm', 'from the second clone'); run(other, 'push', '-q', 'origin', 'main');
      });
    },
    async pause() { await w.library.time.advance(60_000); await w.library.history.drained(); say('a pause, after which the server commits'); },
    cycle,
    async follow() { await w.follow(pick(w.clients)); },
    async restart() {
      const kill = R() < 0.5;
      await w.stop(kill);
      if (R() < 0.4) await pick([act.handEdit!, act.handDelete!, act.handCreate!])();
      say(`the server starts again after ${kill ? 'a kill' : 'a close'}`);
      await w.open();
      await follows('a restart');
    },
  };
  const weights = Object.entries({
    read: 7, save: 7, saveCommonText: 2, sendAgain: 2, remove: 2, move: 3, handEdit: 5, handCreate: 2, handDelete: 2, handRename: 2,
    gitCommit: 2, gitRestore: 1, gitStash: 1, gitReset: 0.5, otherClone: 2, pause: 2, cycle: 3, follow: 2, restart: 1,
  });
  const total = weights.reduce((sum, [, weight]) => sum + weight, 0);

  try {
    await w.open();
    for (let i = 0; i < STEPS; i += 1) {
      let at = R() * total;
      const [name] = weights.find(([, weight]) => (at -= weight) < 0) ?? weights[0]!;
      await act[name]!();
      count(steps, name);
    }
    await cycle();
  } catch (err) {
    if (err instanceof Over) count(steps, 'ended early: git took the empty library folder away');
    else {
      const rule = err instanceof Broken ? err.message : `threw: ${(err as Error).message.split('\n')[0]!.slice(0, 120)}`;
      failures[rule] ??= { times: 0, example: `seed ${seed}\n  ${trace.join('\n  ')}${err instanceof Broken ? '' : `\n${(err as Error).stack}`}` };
      failures[rule].times += 1;
    }
  }
  await w.stop(true).catch(() => {});
  if (!await w.cleanUp()) count(refused, 'clearing up');
}

const start = performance.now();
let histories = 0;
for (let seed = FROM; seed < TO && performance.now() - start < MINUTES * 60_000; seed += 1) { await history(seed); histories += 1; }
for (const [rule, { example }] of Object.entries(failures)) console.error(`\n${rule}\n${example}`);
console.log(JSON.stringify({
  check: 'fuzz', platform: process.platform, node: process.version, seeds: [FROM, FROM + histories], asked: TO - FROM, seconds: Math.round((performance.now() - start) / 1000),
  steps, refusedAsInUse: refused, failures: Object.fromEntries(Object.entries(failures).map(([rule, { times }]) => [rule, times])),
}));
process.exit(Object.keys(failures).length || histories === 0 ? 1 : 0);
