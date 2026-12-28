import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { ProgramError, runProgram, type ProgramFault } from '../../../src/scribe/exec.ts';

let dir: string;
before(async () => { dir = await mkdtemp(path.join(tmpdir(), 'scribe-exec-')); });
after(() => rm(dir, { recursive: true, force: true }));

const node = { program: process.execPath, lead: ['-e'] };
const long = { timeoutMs: 60_000 };

const fails = async (run: Promise<unknown>, fault: ProgramFault) => {
  let seen: ProgramError | null = null;
  await assert.rejects(run, (e: unknown) => {
    assert.ok(e instanceof ProgramError, `a ProgramError, not ${String(e)}`);
    seen = e;
    return true;
  });
  assert.equal(seen!.fault, fault, seen!.message);
  return seen!;
};

test('a program that exits with 0 gives back what it printed, with its arguments untouched', async () => {
  const odd = ['two words', 'a "quote"', '$HOME', '&', '%PATH%', ''];
  const out = await runProgram(node, ['process.stdout.write(JSON.stringify(process.argv.slice(1))); process.stderr.write("aside")', ...odd], long);
  assert.deepEqual(JSON.parse(out.stdout), odd);
  assert.equal(out.stderr, 'aside');
});

test('stdout can be left unread', async () => {
  const out = await runProgram(node, ['console.log("secret words"); process.stderr.write("aside")'], { ...long, discardStdout: true });
  assert.deepEqual(out, { stdout: '', stderr: 'aside' });
});

test('a failure carries the code and only the last 500 characters of stderr', async () => {
  const script = 'console.log("on stdout"); process.stderr.write("H".repeat(300) + "T".repeat(500)); process.exitCode = 3';
  const e = await fails(runProgram(node, [script], long), 'failed');
  assert.equal(e.code, 3);
  assert.equal(e.tail, 'T'.repeat(500));
  assert.doesNotMatch(e.message, /H|on stdout/);
  assert.match(e.message, /code 3/);
});

test('what a program says about a file it was given is kept without the folders', async () => {
  const file = path.join(dir, 'private', 'original.wav');
  const e = await fails(runProgram(node, ['process.stderr.write("cannot read " + process.argv[1]); process.exitCode = 1', file], long), 'failed');
  assert.equal(e.tail, 'cannot read original.wav');
});

test('a program that is not there is a fault of the setup, not of the run', async () => {
  await fails(runProgram({ program: path.join(dir, 'no-such-program'), lead: [] }, [], long), 'missing');
});

const hang = (pidFile: string) => `require("fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000)`;
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('at the time limit the child is killed and has exited', async () => {
  const pidFile = path.join(dir, 'timeout.pid');
  await fails(runProgram(node, [hang(pidFile)], { timeoutMs: 3000 }), 'timeout');
  assert.equal(alive(Number(await readFile(pidFile, 'utf8'))), false);
});

test('on shutdown the child is killed and has exited', async () => {
  const pidFile = path.join(dir, 'stopped.pid');
  const stop = new AbortController();
  const run = fails(runProgram(node, [hang(pidFile)], { ...long, signal: stop.signal }), 'stopped');
  while (!existsSync(pidFile) || !(await readFile(pidFile, 'utf8'))) await new Promise((resolve) => setTimeout(resolve, 20));
  const pid = Number(await readFile(pidFile, 'utf8'));
  assert.equal(alive(pid), true);
  stop.abort();
  await run;
  assert.equal(alive(pid), false);
});

test('nothing is started once shutdown has begun', async () => {
  const pidFile = path.join(dir, 'never.pid');
  const stop = new AbortController();
  stop.abort();
  await fails(runProgram(node, [hang(pidFile)], { ...long, signal: stop.signal }), 'stopped');
  assert.equal(existsSync(pidFile), false);
});

const endings = process.platform === 'win32'
  ? { 'Ctrl+C': 'process.exit(0xC000013A)', 'an exit code': 'process.exit(255)' }
  : { 'Ctrl+C': 'process.kill(process.pid, "SIGINT"); setInterval(() => {}, 1000)', 'SIGTERM': 'process.kill(process.pid, "SIGTERM"); setInterval(() => {}, 1000)', 'an exit code': 'process.exit(255)' };

test('a child that someone else ended is a failure, however it ended', async () => {
  for (const script of Object.values(endings)) {
    await fails(runProgram(node, [script], long), 'failed');
    await fails(runProgram(node, [script], { ...long, signal: new AbortController().signal }), 'failed');
  }
});

// Ctrl+C reaches every process of the console, so a child can end before this program's own handler has run.
test('a child that ends just before this program is told to stop was stopped with it', async () => {
  for (const [what, script] of Object.entries(endings)) {
    const marker = path.join(dir, `ending ${what}`);
    const stop = new AbortController();
    const run = fails(runProgram(node, [`require("fs").writeFileSync(${JSON.stringify(marker)}, ""); ${script}`], { ...long, signal: stop.signal }), 'stopped');
    while (!existsSync(marker)) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 50));
    stop.abort();
    await run;
  }
});

// Node throws at once, rather than reporting later, for a .cmd file on Windows or a zero byte in an argument.
test('a start that node refuses outright is also a fault of the setup', async () => {
  await fails(runProgram(node, ['0', 'a zero \0 byte'], long), 'missing');
});

test('a program is given its input on stdin and runs in the folder named', async () => {
  const script = 'let got = ""; process.stdin.setEncoding("utf8").on("data", (d) => { got += d; }).on("end", () => process.stdout.write(JSON.stringify([got, process.cwd()])))';
  const input = `${'a line\n'.repeat(200_000)}the end`;
  const out = await runProgram(node, [script], { ...long, input, cwd: dir });
  assert.deepEqual(JSON.parse(out.stdout), [input, await realpath(dir)]);
});

test('a program that ends without reading its input is judged by how it ended', async () => {
  const input = 'x'.repeat(5 * 1024 * 1024);
  await runProgram(node, ['process.exit(0)'], { ...long, input });
  await fails(runProgram(node, ['process.exit(4)'], { ...long, input }), 'failed');
});

test('a failure carries what was printed on stdout, outside the message', async () => {
  const e = await fails(runProgram(node, ['process.stdout.write("private words"); process.exitCode = 1'], long), 'failed');
  assert.equal(e.stdout, 'private words');
  assert.doesNotMatch(e.message, /private/);
  const late = await fails(runProgram(node, ['process.stdout.write("said so far"); setInterval(() => {}, 1000)'], { timeoutMs: 3000 }), 'timeout');
  assert.equal(late.stdout, 'said so far');
});
