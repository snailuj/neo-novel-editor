// What a sync cycle costs in a library of 5,000 files of 10 KB, and what someone saving meanwhile would notice.
// node scan.ts <checkout>
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { git, NEW, sleep, World } from './common.ts';

const FILES = 5000, RUNS = 5, SAVES = 100;
const middle = (all: number[]) => [...all].sort((a, b) => a - b)[all.length >> 1]!;
const summary = (all: number[]) => ({ saves: all.length, medianMs: Math.round(middle(all)), slowestMs: Math.round(Math.max(...all)) });

const w = new World();
for (let i = 0; i < FILES; i += 1) {
  const folder = `wiki/folder ${i % 50}`;
  if (i < 50) mkdirSync(w.at(folder), { recursive: true });
  writeFileSync(w.at(`${folder}/page ${i}.html`), randomBytes(5000).toString('hex'));
}
git(w.hoard.repo, 'add', '-A');
git(w.hoard.repo, 'commit', '-q', '-m', 'pages');
git(w.hoard.repo, 'push', '-q', 'origin', 'main');
const opening = performance.now();
await w.open();
const openMs = Math.round(performance.now() - opening);

const failures: string[] = [];
const cycle = async () => {
  const start = performance.now();
  const s = await w.library.sync.runOnce();
  if (s.state !== 'ok') failures.push(`a cycle ended ${s.state}: ${s.message}`);
  return performance.now() - start;
};
const [client] = w.clients;
let version: string | null = null, n = 0;
const save = async () => {
  const start = performance.now();
  const r = await client!.api.put('wiki/typed.html', `text ${n += 1}`, version ? { 'If-Match': version } : NEW);
  if (r.status === 200) version = r.json.version; else failures.push(`save ${n} was answered ${r.status} ${r.json?.code}: ${w.errors.at(-1)?.split('\n')[0] ?? ''}`);
  return performance.now() - start;
};

await cycle(); // the first one after opening is not a quiet one
w.library.lines.length = 0;
const quiet: number[] = [];
for (let i = 0; i < RUNS; i += 1) quiet.push(await cycle());
const looks = w.library.lines.filter((l: any) => l.msg === 'differing.done').map((l: any) => l.ms);

const alone: number[] = [];
for (let i = 0; i < SAVES; i += 1) alone.push(await save());

let cycling = true;
const during: number[] = [];
const typing = (async () => { while (cycling) { during.push(await save()); await sleep(5); } })();
for (let i = 0; i < RUNS; i += 1) await cycle();
cycling = false;
await typing;

await w.stop();
await w.cleanUp();
console.log(JSON.stringify({
  check: 'scan', platform: process.platform, node: process.version, files: FILES, openMs,
  quietCycleMs: quiet.map(Math.round), medianCycleMs: Math.round(middle(quiet)), lookAtTheDiskMs: looks,
  savesAlone: summary(alone), savesDuringCycles: summary(during), failures,
}));
process.exit(failures.length ? 1 : 0);
