// A real server process is killed at a random moment while git writes 1,200 changed files into
// the library, and the server is started again. Even kills take the whole process tree, as a
// power cut does; odd ones take the server alone, so git carries on for a while, as after a crash.
// Then the library must be whole: git status clean, every page as the laptop left it, the page
// both changed holding both changes with the laptop's version under Conflicts/, and state `ok`.
// node kill.ts <checkout> [kills = 30]
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { filesAt, git, inUse, random, run, sleep, WINDOWS, World, wrongAfterOk } from './common.ts';

const FILES = 1200;
const LINES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
const page = (change: Record<string, string> = {}, of = '') => `${LINES.map((l) => `<p>${change[l] ?? l} ${of}</p>`).join('\n')}\n`;
const name = (i: number) => `bulk/folder ${i % 20}/page ${i}.html`;

/** The process that is killed: a server on the clone, which runs one cycle and says when git begins and ends the move. */
async function child(hoard: any): Promise<never> {
  const w = new World(hoard);
  await w.open();
  const real = w.library.history.git.run.bind(w.library.history.git);
  w.library.history.git.run = async (cwd: string, args: readonly string[], options: unknown) => {
    if (args[0] !== 'merge') return real(cwd, args, options);
    process.stdout.write('moving\n');
    try { return await real(cwd, args, options); } finally { process.stdout.write('moved\n'); }
  };
  const s = await w.library.sync.runOnce();
  process.stdout.write(`ended ${s.state} ${s.message}\n`);
  process.exit(0);
}

const put = (repo: string, files: Record<string, string | null>) => {
  for (const [p, text] of Object.entries(files)) {
    const file = path.join(repo, 'library', ...p.split('/'));
    if (text === null) { rmSync(file); continue; }
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
};
const commit = (repo: string, message: string) => { run(repo, 'add', '-A'); run(repo, 'commit', '-qm', message); };

const BOTH = 'wiki/both.html', GONE = 'wiki/gone.html', MADE = 'wiki/made.html';
interface Start { server: string; laptop: string }

/** The laptop has changed every page and pushed; the server has changed one of them. */
function prepare(w: World): Start {
  const { repo, other } = w.hoard;
  const bulk = (change: Record<string, string>) => Object.fromEntries(Array.from({ length: FILES }, (_, i) => [name(i), page(change, String(i)).repeat(4)]));
  put(repo, { ...bulk({}), [BOTH]: page(), [GONE]: page() });
  commit(repo, 'pages');
  run(repo, 'push', '-q', 'origin', 'main');
  run(other, 'pull', '-q', 'origin', 'main');
  put(other, { ...bulk({ five: 'five laptop' }), [BOTH]: page({ two: 'two laptop', eight: 'eight laptop' }), [GONE]: null, [MADE]: 'made on the laptop' });
  commit(other, 'the laptop');
  run(other, 'push', '-q', 'origin', 'main');
  put(repo, { [BOTH]: page({ two: 'two server' }) });
  commit(repo, 'the server');
  return { server: git(repo, 'rev-parse', 'HEAD').trim(), laptop: git(other, 'rev-parse', 'HEAD').trim() };
}

/** Back to where `prepare` left the clones. */
async function rewind(w: World, start: Start): Promise<void> {
  const { repo, remote, state } = w.hoard;
  for (let attempt = 1; ; attempt += 1) {
    try {
      // Left by a start that failed; the kill before it is already reported.
      for (const lock of ['index.lock', 'HEAD.lock', 'refs/heads/main.lock']) rmSync(path.join(repo, '.git', lock), { force: true });
      run(repo, 'reset', '-q', '--hard', start.server);
      run(repo, 'clean', '-fdq');
      run(repo, 'update-ref', 'refs/remotes/origin/main', start.laptop);
      run(remote, 'update-ref', 'refs/heads/main', start.laptop);
      rmSync(state, { recursive: true, force: true });
      return;
    } catch (err) {
      if (!inUse(err) || attempt === 20) throw err;
      await sleep(250);
    }
  }
}

function kill(server: ChildProcess, tree: boolean): void {
  if (!tree) { server.kill('SIGKILL'); return; }
  if (!WINDOWS) { process.kill(-server.pid!, 'SIGKILL'); return; }
  try { execFileSync('taskkill', ['/T', '/F', '/PID', String(server.pid)], { stdio: 'ignore' }); } catch { server.kill('SIGKILL'); }
}

/** Runs the server for one cycle and kills it `after` ms into the move; without `after` it runs to its end. */
async function cycleInChild(w: World, after?: number, tree = true): Promise<{ moveMs: number; said: string }> {
  const { repo, state, library } = w.hoard;
  const server = spawn(process.execPath, ['--no-warnings', fileURLToPath(import.meta.url), process.argv[2]!, 'child', JSON.stringify({ repo, state, library })], { stdio: ['ignore', 'pipe', 'inherit'], detached: !WINDOWS, windowsHide: true });
  let said = '', began = 0, moveMs = 0, timer: NodeJS.Timeout | undefined;
  server.stdout!.on('data', (d) => {
    said += d;
    if (!began && said.includes('moving')) {
      began = performance.now();
      if (after !== undefined) timer = setTimeout(() => kill(server, tree), after);
    }
    if (!moveMs && said.includes('moved')) moveMs = performance.now() - began;
  });
  await new Promise((resolve) => server.on('exit', resolve));
  clearTimeout(timer);
  return { moveMs, said };
}

/** Whether git had written none, some or all of the pages when the server was started again. */
function written(w: World): string {
  const changed = Array.from({ length: FILES }, (_, i) => {
    try { return readFileSync(w.at(name(i)), 'utf8').includes('five laptop'); } catch { return null; }
  });
  const done = changed.filter((x) => x === true).length;
  return done === 0 && !changed.includes(null) ? 'none' : done === FILES ? 'all' : 'some';
}

/** What is wrong with the library after the start and its cycles. */
function wrongPages(w: World, start: Start): string[] {
  const { repo } = w.hoard;
  const [now, laptop] = [filesAt(repo, 'HEAD'), filesAt(repo, start.laptop)];
  const wrong = [...laptop].filter(([p, id]) => p !== BOTH && now.get(p) !== id).map(([p]) => p);
  const problems = wrong.length ? [`${wrong.length} pages are not as the laptop left them: ${wrong.slice(0, 5).join(', ')}`] : [];
  if (now.has(GONE)) problems.push('the page the laptop deleted is back');
  const both = readFileSync(w.at(BOTH), 'utf8');
  if (both !== page({ two: 'two server', eight: 'eight laptop' })) problems.push(`the page both changed holds ${JSON.stringify(both)}`);
  const copies = [...now].filter(([p]) => p.startsWith('Conflicts/'));
  if (copies.length !== 1 || copies[0]![1] !== laptop.get(BOTH)) problems.push(`the laptop's version of it is not saved once: ${copies.map(([p]) => p).join(', ') || 'no copy'}`);
  return problems;
}

async function startAgain(w: World, start: Start): Promise<{ startMs: number; states: string[]; wrong: string[] }> {
  const at = performance.now();
  await w.open();
  const startMs = Math.round(performance.now() - at);
  const states: string[] = [];
  // Windows may refuse git a file for a moment, so a cycle that says so gets another.
  for (let i = 0; i < 5 && states.at(-1) !== 'ok'; i += 1) {
    if (i) await sleep(500);
    const s = await w.library.sync.runOnce();
    states.push(s.state === 'ok' ? 'ok' : `${s.state}: ${s.message.slice(0, 200)}`);
  }
  const wrong = states.at(-1) === 'ok' ? [...wrongAfterOk(w.hoard), ...wrongPages(w, start)] : [`the state is ${states.at(-1)}`];
  const [client] = w.clients;
  await w.follow(client!);
  const differs = await w.differs(client!);
  if (differs) wrong.push(`a client differs from the disk: ${differs.slice(0, 300)}`);
  await w.stop();
  return { startMs, states, wrong };
}

async function main(): Promise<void> {
  const kills = Number(process.argv[3] ?? 30);
  const failures: string[] = [];
  const w = new World();
  const start = prepare(w);
  const whole = await cycleInChild(w);
  if (!whole.said.includes('ended ok')) failures.push(`a cycle nobody killed: ${whole.said.trim()}`);
  const R = random(1);
  const found: Record<string, number> = { none: 0, some: 0, all: 0 };
  const starts: number[] = [];
  for (let i = 0; i < kills && whole.moveMs; i += 1) {
    await rewind(w, start);
    const [after, tree] = [Math.round(R() * whole.moveMs), i % 2 === 0];
    const { said } = await cycleInChild(w, after, tree);
    const state = written(w);
    found[state]! += 1;
    let result;
    try { result = await startAgain(w, start); } catch (err) { result = { startMs: 0, states: [], wrong: [`it did not start: ${(err as Error).message.slice(0, 300)}`] }; }
    starts.push(result.startMs);
    console.log(JSON.stringify({ kill: i, afterMs: after, killed: tree ? 'server and git' : 'server alone', moveSaidWhole: said.includes('moved'), pagesWritten: state, startMs: result.startMs, states: result.states, wrong: result.wrong }));
    for (const x of result.wrong) failures.push(`kill ${i}, ${after} ms in: ${x}`);
  }
  if (kills && !found.some) failures.push('no kill left the library half written, so this shows nothing');
  await w.cleanUp();
  for (const f of failures) console.error(f);
  console.log(JSON.stringify({ check: 'kill', platform: process.platform, node: process.version, files: FILES, moveMs: Math.round(whole.moveMs), kills: starts.length, pagesWrittenAtTheKill: found, slowestStartMs: Math.max(0, ...starts), failures }));
  process.exit(failures.length ? 1 : 0);
}

if (process.argv[3] === 'child') await child(JSON.parse(process.argv[4]!));
else await main();
