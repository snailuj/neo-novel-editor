// A stand-in for `uv`, run as `node fake-uv.mjs ...` so it behaves the same on Windows and Linux.
// The test steers it through a control folder named by FAKE_UV_DIR (set on the test process,
// which the server passes down): `control.json` holds { exit, stdoutBytes, hangVersion, ignoreTerm, grandchildMs }, and a `hold` file makes
// a run wait until a `release` file appears.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempDir } from './history/git-support.ts';

interface Cleanup { after(fn: () => void): void }

const SCRIPT = `
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const args = process.argv.slice(2);
const dir = process.env.FAKE_UV_DIR;
const control = existsSync(path.join(dir, 'control.json')) ? JSON.parse(readFileSync(path.join(dir, 'control.json'), 'utf8')) : {};
if (args[0] === '--version') {
  if (control.hangVersion) setInterval(() => {}, 1000);
  else { console.log('uv 0.0.0-fake'); process.exit(0); }
} else {
if (args.includes('guard-commit')) {
  // Hoard's commit check: what it was asked, and the tree the index it was given would commit.
  const nth = existsSync(path.join(dir, 'checks.jsonl')) ? readFileSync(path.join(dir, 'checks.jsonl'), 'utf8').split('\\n').length : 1;
  const git = (...a) => execFileSync('git', a, { cwd: args[args.indexOf('--vault') + 1], encoding: 'utf8' }).trim();
  appendFileSync(path.join(dir, 'checks.jsonl'), JSON.stringify({
    tree: git('write-tree'), author: process.env.GIT_AUTHOR_EMAIL, message: readFileSync(args[args.indexOf('--message-file') + 1], 'utf8'),
    ...(control.watch ? { seen: readFileSync(control.watch, 'utf8') } : {}),
  }) + '\\n');
  if (control.append && nth === (control.append.at ?? 1)) appendFileSync(control.append.file, control.append.text);
  const passes = nth < (control.from ?? 1) || nth > (control.until ?? Infinity);
  if (passes) process.exit(0);
  for (const line of control.findings ?? []) console.log(line);
  if (control.hangCheck) { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); }
  else process.exit(control.exit ?? 0);
}
if (control.ignoreTerm) process.on('SIGTERM', () => {});
if (control.grandchildMs) {
  // Outlives this process while holding its stdout, as a python child of a real uv would.
  spawn(process.execPath, ['-e', 'setTimeout(() => {}, ' + control.grandchildMs + ')'], { cwd: tmpdir(), stdio: ['ignore', 'inherit', 'inherit'] }).unref();
}
process.stdout.write(JSON.stringify({
  argv: args, cwd: realpathSync(process.cwd()),
  env: { UV_PROJECT_ENVIRONMENT: process.env.UV_PROJECT_ENVIRONMENT, PYTHONDONTWRITEBYTECODE: process.env.PYTHONDONTWRITEBYTECODE },
}) + '\\n');
for (const line of control.findings ?? []) console.log(line);
if (control.stdoutBytes) process.stdout.write('x'.repeat(control.stdoutBytes));
process.stderr.write('fake stderr\\n');
process.exitCode = control.exit ?? 0;
if (existsSync(path.join(dir, 'hold'))) {
  appendFileSync(path.join(dir, 'held'), 'x');
  const timer = setInterval(() => { if (existsSync(path.join(dir, 'release'))) clearInterval(timer); }, 20);
}
}
`;

export interface FakeUv {
  uv: { command: string; args: string[] };
  /** Of the checks, counted from 1 since the start: those before `from` and after `until` pass, and `append` is written during the one at `at` (the first). `watch` names a file each check records as `seen`. */
  /** Next runs exit with `code`; `stdoutBytes` adds that many bytes of filler to stdout. */
  steer(control: { findings?: string[]; from?: number; until?: number; watch?: string; append?: { file: string; text: string; at?: number }; hangCheck?: boolean; exit?: number; stdoutBytes?: number; hangVersion?: boolean; ignoreTerm?: boolean; grandchildMs?: number }): void;
  /** Each run of hoard's commit check so far: the tree it was shown, as whom, and the message. */
  checks(): { tree: string; author: string; message: string; seen?: string }[];
  /** Runs started after this wait until `release()`. */
  hold(): void;
  release(): void;
  /** Resolves once `n` runs are waiting on the hold, so a test never races the fake's start-up. */
  waitHeld(n: number): Promise<void>;
  /** Runs started after this do not wait; runs already waiting still need `release()`. */
  unhold(): void;
  /** Writes the script, for a fake made with `installed: false`. */
  install(): void;
}

/** `installed: false` leaves the script unwritten, so `uv` is missing until `install()`. */
export function fakeUv(t: Cleanup, { installed = true } = {}): FakeUv {
  const dir = tempDir(t, 'neo-fake-uv-');
  const script = path.join(dir, 'fake-uv.mjs');
  const control = path.join(dir, 'control');
  mkdirSync(control);
  const install = () => writeFileSync(script, SCRIPT);
  if (installed) install();
  const saved = process.env.FAKE_UV_DIR;
  process.env.FAKE_UV_DIR = control;
  t.after(() => { if (saved === undefined) delete process.env.FAKE_UV_DIR; else process.env.FAKE_UV_DIR = saved; });
  return {
    uv: { command: process.execPath, args: [script] },
    steer: (c) => writeFileSync(path.join(control, 'control.json'), JSON.stringify(c)),
    checks: () => { const file = path.join(control, 'checks.jsonl'); return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []; },
    hold: () => writeFileSync(path.join(control, 'hold'), ''),
    waitHeld: async (n) => {
      for (let i = 0; i < 500; i++) {
        if (existsSync(path.join(control, 'held')) && readFileSync(path.join(control, 'held'), 'utf8').length >= n) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`fewer than ${n} runs reached the hold`);
    },
    unhold: () => rmSync(path.join(control, 'hold'), { force: true }),
    release: () => writeFileSync(path.join(control, 'release'), ''),
    install,
  };
}
