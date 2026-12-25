// Is a text lost that another program writes in a page while a sync cycle brings the laptop's
// change of the same page? The program has the page open, writes a new text and closes it at a
// moment that moves over the whole cycle from run to run. The laptop and the program change
// different lines. The text must then be in the page or in a file under Conflicts/.
// It runs on a checkout that moves the clone with `git merge --ff-only`, and on an older one that
// runs `git pull --rebase`, and finds out which it is. "Inside" is a write that ended while that
// one git command ran.
// node held-write.ts <checkout> [runs = 40] [--slow ms]
//   --slow  git takes that long over the page just before this one, as over a big file
// On Windows PowerShell holds the page (share Read). Elsewhere a file held open can be replaced,
// so the program opens the page only at the moment it writes.
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { grep, hold, NEW, run, sleep, WINDOWS, World } from './common.ts';

const slowAt = process.argv.indexOf('--slow');
const SLOW_MS = slowAt > 0 ? Number(process.argv[slowAt + 1]) : 0;
const RUNS = Number(process.argv[3]?.startsWith('--') ? 40 : process.argv[3] ?? 40);
const MOVES = existsSync(path.join(process.argv[2]!, 'server', 'recovery.ts')) ? 'merge' : 'pull';
const PAGE = 'wiki/open.html';
/** Git writes the files in the order of their names, so some come before the page and some after. */
const BESIDE = [...Array.from({ length: 200 }, (_, i) => `bulk/page ${i}.html`), 'wiki/a big file.html', ...Array.from({ length: 100 }, (_, i) => `write/page ${i}.html`)];
const OK_WITHIN_MS = 30_000;

/** `text` with one of its lines changed. */
const withLine = (text: string, i: number, words: string) => text.split('\n').map((line, k) => (k === i ? `<p>${words}</p>` : line)).join('\n');
const START = Array.from({ length: 12 }, (_, i) => `<p>line ${i}</p>`).join('\n');

type Fate = 'keptInThePage' | 'keptUnderConflicts' | 'keptElsewhere' | 'inTheHistoryAlone' | 'lost';
interface Step { from: number; to: number }
interface Bench { w: World; steps: Step[] }

async function open(): Promise<Bench> {
  const w = new World();
  const { repo, other } = w.hoard;
  if (SLOW_MS) {
    appendFileSync(path.join(repo, '.git', 'info', 'attributes'), '"library/wiki/a big file.html" filter=slow\n');
    run(repo, 'config', 'filter.slow.smudge', `sleep ${SLOW_MS / 1000}; cat`);
  }
  await w.open();
  const steps: Step[] = [];
  const real = w.library.history.git.run.bind(w.library.history.git);
  w.library.history.git.run = async (cwd: string, args: readonly string[], options: unknown) => {
    if (args[0] !== MOVES) return real(cwd, args, options);
    const step = { from: Date.now(), to: Infinity };
    steps.push(step);
    try { return await real(cwd, args, options); } finally { step.to = Date.now(); }
  };
  const made = await w.clients[0]!.api.put(PAGE, START, NEW);
  const s = await w.library.sync.runOnce();
  if (made.status !== 200 || s.state !== 'ok') throw new Error(`the bench did not start: ${made.status}, ${s.state} ${s.message}`);
  run(other, 'pull', '-q', 'origin', 'main');
  return { w, steps };
}

/** The laptop changes its line of the page and every page beside it, and pushes. */
function onTheLaptop({ w }: Bench, n: number): void {
  const { other } = w.hoard;
  const at = (p: string) => path.join(other, 'library', ...p.split('/'));
  run(other, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main');
  writeFileSync(at(PAGE), withLine(readFileSync(at(PAGE), 'utf8'), 2, `laptop ${n}`));
  for (const p of BESIDE) { mkdirSync(path.dirname(at(p)), { recursive: true }); writeFileSync(at(p), `<p>${p} at ${n}</p>\n`.repeat(200)); }
  run(other, 'add', '-A');
  run(other, 'commit', '-qm', `the laptop ${n}`);
  run(other, 'push', '-q', 'origin', 'main');
}

/** The program: resolves once it runs; `released` gives the time at which it had written and closed the page. */
async function program(file: string, ms: number, text: string): Promise<{ released: Promise<number> }> {
  if (WINDOWS) return hold(file, 'Read', ms, text);
  const code = `const fs = require('fs'); console.log('ready'); setTimeout(() => { fs.writeFileSync(process.argv[1], process.argv[2]); console.log('closed ' + Date.now()); }, ${ms});`;
  const child = spawn(process.execPath, ['-e', code, file, text], { stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '';
  const ended = new Promise<number>((resolve, reject) => { child.on('error', reject); child.on('close', () => resolve(Number(/closed (\d+)/.exec(said)?.[1] ?? 0))); });
  await new Promise<void>((resolve) => { child.stdout.on('data', (d) => { said += d; if (said.includes('ready')) resolve(); }); });
  return { released: ended };
}

function fateOf(w: World, words: string): Fate {
  const { repo } = w.hoard;
  if (readFileSync(w.at(PAGE), 'utf8').includes(words)) return 'keptInThePage';
  const found = grep(repo, words, 'HEAD', '-l');
  if (found.includes('library/Conflicts/')) return 'keptUnderConflicts';
  if (found) return 'keptElsewhere';
  return run(repo, 'log', '--all', '--format=%h', `-S${words}`).trim() ? 'inTheHistoryAlone' : 'lost';
}

interface Run { atMs: number; inside: boolean; fate: Fate; states: string[]; inOrder: boolean }

async function once(b: Bench, n: number, ms: number): Promise<Run> {
  const { w, steps } = b;
  onTheLaptop(b, n);
  const words = `program ${n} was here`;
  steps.length = 0;
  let closed = 0;
  const { released } = await program(w.at(PAGE), ms, withLine(readFileSync(w.at(PAGE), 'utf8'), 9, words));
  const start = Date.now();
  const wait = released.then((at) => { closed = at; });
  const states: string[] = [];
  let ok = false;
  // The cycles go on until one that began after the page was closed is `ok`.
  while (!ok && Date.now() - start < ms + OK_WITHIN_MS) {
    const after = closed > 0;
    const s = await w.library.sync.runOnce();
    states.push(s.state === 'ok' ? 'ok' : `${s.state}: ${s.message.replace(/[0-9a-f]{40}/g, '<commit>').slice(0, 160)}`);
    ok = after && s.state === 'ok';
    if (!ok) await sleep(100);
  }
  await wait;
  return { atMs: closed - start, inside: steps.some((step) => step.from <= closed && closed <= step.to), fate: fateOf(w, words), states: [...new Set(states)], inOrder: ok };
}

const failures: string[] = [];
let bench = await open();
let cycleMs = 0;
for (const n of [-2, -1]) {
  onTheLaptop(bench, n);
  const start = Date.now();
  const s = await bench.w.library.sync.runOnce();
  cycleMs = Date.now() - start;
  if (s.state !== 'ok') failures.push(`a cycle that nothing disturbed ended ${s.state}: ${s.message}`);
}
const [quiet] = bench.steps.slice(-1);
const count = (): Record<Fate, number> => ({ keptInThePage: 0, keptUnderConflicts: 0, keptElsewhere: 0, inTheHistoryAlone: 0, lost: 0 });
const [inside, outside] = [count(), count()];
let notInOrder = 0;
for (let n = 0; n < RUNS; n += 1) {
  const r = await once(bench, n, Math.round(((n + 0.5) / RUNS) * cycleMs));
  (r.inside ? inside : outside)[r.fate] += 1;
  console.log(JSON.stringify({ run: n, ...r }));
  if (r.fate === 'lost' || r.fate === 'inTheHistoryAlone') failures.push(`run ${n}: the text written ${r.atMs} ms after the cycle began is ${r.fate === 'lost' ? 'lost' : 'in the history alone'}`);
  if (r.inOrder) continue;
  // Not this check's question, but the next run needs a clone that syncs.
  notInOrder += 1;
  await bench.w.stop(true);
  bench = await open();
}
const total = (c: Record<Fate, number>) => Object.values(c).reduce((a, b) => a + b, 0);
if (total(inside) * 10 < RUNS) failures.push(`only ${total(inside)} of ${RUNS} writes ended inside the git step, so this shows little`);
await bench.w.stop();
await bench.w.cleanUp();
for (const f of failures) console.error(f);
console.log(JSON.stringify({
  check: 'held-write', platform: process.platform, node: process.version, gitStep: MOVES === 'merge' ? 'git merge --ff-only' : 'git pull --rebase', slowMs: SLOW_MS,
  cycleMs, gitStepMs: quiet ? quiet.to - quiet.from : null, runs: RUNS, writesInsideTheGitStep: inside, writesOutsideIt: outside, notOkIn30s: notInOrder, failures,
}));
process.exit(failures.length ? 1 : 0);
