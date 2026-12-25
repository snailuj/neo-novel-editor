// Another program holds a page open while the laptop has changed it, deleted it or renamed it,
// and the server's sync cycles meet that. In half the cases the program writes a new text in the
// page before it lets go. Meanwhile a client saves another page again and again. Then:
//   - within 30 s of the page being let go the state is `ok`;
//   - a page the laptop deleted or renamed does not come back, unless the program wrote in it;
//   - every word the laptop, the program and the client wrote is on the remote;
//   - no save to the other page is refused; how long the slowest waited is printed.
// node held.ts <checkout>            on Windows, with a real hold by PowerShell
// node held.ts <checkout> --imitate  on Linux as root: the page is made immutable instead
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { filesAt, grep, hold, NEW, opens, run, sleep, WINDOWS, World, wrongAfterOk, type Share } from './common.ts';

if (!WINDOWS && !process.argv.includes('--imitate')) {
  console.log(JSON.stringify({ check: 'held', platform: process.platform, skipped: 'only Windows refuses a file another program has open' }));
  process.exit(0);
}

const PAGE = 'wiki/open.html', RENAMED = 'wiki/renamed.html', OTHER = 'wiki/typed.html', BESIDE = 'wiki/beside.html';
const LINES = Array.from({ length: 12 }, (_, i) => `<p>line ${i}</p>`);
const text = (i: number, line: string) => LINES.map((l, k) => (k === i ? `<p>${line}</p>` : l)).join('\n');
const OLD = LINES.join('\n'), LAPTOP = text(2, 'written on the laptop'), PROGRAM = text(9, 'written by the program');
const OK_WITHIN_MS = 30_000;

type Change = 'changed' | 'deleted' | 'renamed';
interface Case { change: Change; share: Share; ms: number; writes: boolean }

const results: Record<string, unknown>[] = [];
const failures: string[] = [];
process.on('unhandledRejection', (err) => { failures.push(`unhandled: ${String(err)}`); });

/** The laptop changes the page as the case says, changes a page beside it, and pushes. */
function onTheLaptop(w: World, change: Change): void {
  const { other } = w.hoard;
  const at = (p: string) => path.join(other, 'library', ...p.split('/'));
  run(other, 'pull', '-q', 'origin', 'main');
  if (change === 'changed') writeFileSync(at(PAGE), LAPTOP); else rmSync(at(PAGE));
  if (change === 'renamed') writeFileSync(at(RENAMED), OLD);
  writeFileSync(at(BESIDE), 'made on the laptop');
  run(other, 'add', '-A');
  run(other, 'commit', '-qm', 'the laptop');
  run(other, 'push', '-q', 'origin', 'main');
}

interface Saves { saved: number; slowestMs: number; refused: string[]; last: string; stop(): Promise<void> }

/** Saves the other page every quarter of a second until it is stopped. */
function typing(w: World): Saves {
  const [client] = w.clients;
  let going = true, version: string | null = null;
  const saves: Saves = { saved: 0, slowestMs: 0, refused: [], last: '', async stop() { going = false; await done; } };
  const done = (async () => {
    for (let n = 1; going; n += 1) {
      const start = performance.now();
      const words = `typed ${n} by the client`;
      const r = await client!.api.put(OTHER, words, version ? { 'If-Match': version } : NEW);
      saves.slowestMs = Math.max(saves.slowestMs, Math.round(performance.now() - start));
      if (r.status === 200) { version = r.json.version; saves.saved += 1; saves.last = words; } else saves.refused.push(`${r.status} ${r.json?.code} ${w.errors.at(-1)?.split('\n')[0] ?? ''}`);
      await sleep(250);
    }
  })();
  return saves;
}

/** Runs cycles until one that began after the page was let go ends `ok`, or the time is up. */
async function cycles(w: World, released: Promise<number>): Promise<{ states: string[]; slowestCycleMs: number; okAfterMs: number | null }> {
  let letGo = 0;
  const waits = released.then(() => { letGo = performance.now(); });
  const states: string[] = [];
  let slowestCycleMs = 0;
  for (;;) {
    const began = performance.now();
    const s = await w.library.sync.runOnce();
    slowestCycleMs = Math.max(slowestCycleMs, Math.round(performance.now() - began));
    const said = `${letGo && began > letGo ? 'after' : 'held'}: ${s.state}${s.state === 'ok' ? '' : ` ${s.message.replace(/[0-9a-f]{40}/g, '<commit>').slice(0, 240)}`}`;
    if (said !== states.at(-1)) states.push(said);
    if (letGo && began > letGo && s.state === 'ok') return { states, slowestCycleMs, okAfterMs: Math.round(performance.now() - letGo) };
    if (letGo && performance.now() - letGo > OK_WITHIN_MS) { await waits; return { states, slowestCycleMs, okAfterMs: null }; }
    await sleep(500);
  }
}

/** What is wrong with what the remote holds in the end. */
function wrongWords(w: World, { change, writes }: Case, lastTyped: string): string[] {
  const { remote } = w.hoard;
  const files = filesAt(remote, 'main');
  const has = (words: string) => grep(remote, words, 'main', '-l') !== '';
  const wrong: string[] = [];
  const need = [lastTyped, 'made on the laptop', ...(change === 'changed' ? ['written on the laptop'] : []), ...(writes ? ['written by the program'] : [])];
  for (const words of need) if (!has(words)) wrong.push(`"${words}" is lost`);
  if (change !== 'changed' && !writes && files.has(PAGE)) wrong.push(`the page the laptop ${change} is back`);
  if (change === 'renamed' && !files.has(RENAMED)) wrong.push('the renamed page is not there');
  const strange = [...files.keys()].filter((p) => ![PAGE, RENAMED, OTHER, BESIDE, 'wiki/shared.html'].includes(p) && !p.startsWith('Conflicts/'));
  if (strange.length) wrong.push(`files nobody made: ${strange.join(', ')}`);
  if (!writes && [...files.keys()].some((p) => p.startsWith('Conflicts/'))) wrong.push('a copy under Conflicts/ though nothing clashed');
  return wrong;
}

async function check(c: Case): Promise<void> {
  const name = `${c.change} on the laptop, held ${c.ms} ms, share ${c.share}, the program ${c.writes ? 'writes a new text' : 'leaves the page as it was'}`;
  const w = new World();
  await w.open();
  const [client] = w.clients;
  if ((await client!.api.put(PAGE, OLD, NEW)).status !== 200) failures.push(`${name}: the page was not made`);
  if ((await w.library.sync.runOnce()).state !== 'ok') failures.push(`${name}: the first cycle was not ok`);
  onTheLaptop(w, c.change);
  const { released } = await hold(w.at(PAGE), c.share, c.ms, c.writes ? PROGRAM : undefined);
  if (WINDOWS && c.ms > 1000 && (opens(w.at(PAGE), 'r+') || opens(w.at(PAGE), 'r') !== (c.share === 'Read'))) failures.push(`${name}: the hold did not take, so this case shows nothing`);
  const saves = typing(w);
  const ran = await cycles(w, released);
  await saves.stop();
  const last = await w.library.sync.runOnce();
  const wrong = ran.okAfterMs === null ? [`not ok ${OK_WITHIN_MS} ms after the page was let go: ${ran.states.at(-1)}`] : [];
  if (last.state === 'ok') wrong.push(...wrongAfterOk(w.hoard), ...wrongWords(w, c, saves.last));
  if (saves.refused.length) wrong.push(`${saves.refused.length} saves to another page were refused, the first with ${saves.refused[0]}`);
  await w.follow(client!);
  const differs = await w.differs(client!);
  if (differs) wrong.push(`a client differs from the disk: ${differs}`);
  results.push({ name, ...ran, saves: saves.saved, slowestSaveMs: saves.slowestMs, holds: [...filesAt(w.hoard.remote, 'main').keys()], wrong });
  console.log(JSON.stringify(results.at(-1)));
  for (const x of wrong) failures.push(`${name}: ${x}`);
  await w.stop();
  await w.cleanUp();
}

for (const change of ['changed', 'deleted', 'renamed'] as const) {
  for (const share of WINDOWS ? ['Read', 'None'] as const : ['None'] as const) {
    for (const ms of [200, 15_000]) for (const writes of [false, true]) await check({ change, share, ms, writes });
  }
}
for (const f of failures) console.error(f);
const slowest = (key: string) => Math.max(...results.map((r) => Number(r[key])));
console.log(JSON.stringify({
  check: 'held', platform: process.platform, node: process.version, hold: WINDOWS ? 'real' : 'imitated', cases: results.length,
  slowestSaveMs: slowest('slowestSaveMs'), slowestCycleMs: slowest('slowestCycleMs'), slowestOkAfterMs: slowest('okAfterMs'), failures,
}));
process.exit(failures.length ? 1 : 0);
