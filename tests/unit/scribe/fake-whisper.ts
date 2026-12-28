// Stands in for whisper-cli. The "model" it is given is a script: what to do on each call,
// the last step repeating. Each call is noted in `<model>.calls`, one JSON line each.
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

interface Step {
  /** [from, to, text], offsets in ms from the start of the piece. */
  segments?: [unknown, unknown, string][];
  exit?: number;
  stderr?: string;
  stdout?: string;
  noJson?: boolean;
  rawJson?: string;
  hang?: boolean;
}

const args = process.argv.slice(2);
const value = (flag: string) => args[args.indexOf(flag) + 1];
const model = value('-m');
const calls = `${model}.calls`;
let before = 0;
try { before = readFileSync(calls, 'utf8').split('\n').filter(Boolean).length; } catch { /* the first call */ }
const wav = readFileSync(value('-f'));
appendFileSync(calls, `${JSON.stringify({ args, wav: wav.subarray(0, 64).toString('latin1'), bytes: wav.length, pid: process.pid })}\n`);

const steps = JSON.parse(readFileSync(model, 'utf8')) as Step[];
const step = steps[Math.min(before, steps.length - 1)] ?? {};
if (step.stdout) process.stdout.write(step.stdout);
if (step.stderr) process.stderr.write(step.stderr);
if (step.hang) setInterval(() => {}, 1000);
else {
  if (!step.noJson) {
    const segments = step.segments ?? [[0, 1000, ` words of call ${before + 1}`]];
    const json = step.rawJson ?? JSON.stringify({ transcription: segments.map(([from, to, text]) => ({ offsets: { from, to }, text })) });
    writeFileSync(`${value('-of')}.json`, json);
  }
  process.exitCode = step.exit ?? 0;
}
