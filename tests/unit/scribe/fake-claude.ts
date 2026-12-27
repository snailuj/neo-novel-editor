// Stands in for the claude command line. Its first argument is a script: what to do on each
// call, the last step repeating. Each call is noted in `<script>.calls`, one JSON line each.
// The lines it prints are those claude 2.1.358 printed against a stand-in for the API.
import { appendFileSync, readFileSync } from 'node:fs';
import { text } from 'node:stream/consumers';

interface Step {
  answer?: string;
  stop?: string;
  /** The kind of error claude names on the message that ends a failed run. */
  error?: string;
  status?: number | null;
  /** What the failed run gives as its result. */
  message?: string;
  retries?: [error: string, status: number | null][];
  /** Ends with this code having printed nothing. */
  silent?: number;
  hang?: boolean;
  stderr?: string;
}

const [script, ...args] = process.argv.slice(2);
const calls = `${script}.calls`;
let before = 0;
try { before = readFileSync(calls, 'utf8').split('\n').filter(Boolean).length; } catch { /* the first call */ }
const stdin = await text(process.stdin);
appendFileSync(calls, `${JSON.stringify({ args, cwd: process.cwd(), stdin, mark: process.env.SCRIBE_TEST_MARK ?? null })}\n`);

const steps = JSON.parse(readFileSync(script, 'utf8')) as Step[];
const step = steps[Math.min(before, steps.length - 1)] ?? {};
const say = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);

if (step.stderr) process.stderr.write(step.stderr);
if (step.silent !== undefined) process.exitCode = step.silent;
else {
  say({ type: 'system', subtype: 'init', cwd: process.cwd(), tools: [] });
  for (const [error, status] of step.retries ?? []) say({ type: 'system', subtype: 'api_retry', error, error_status: status });
  if (step.hang) setInterval(() => {}, 1000);
  else if (step.error) {
    say({ type: 'assistant', error: step.error, message: { model: '<synthetic>', content: [{ type: 'text', text: step.message ?? '' }] } });
    say({ type: 'result', subtype: 'success', is_error: true, api_error_status: step.status ?? null, result: step.message ?? '', stop_reason: step.stop ?? 'stop_sequence' });
    process.exitCode = 1;
  } else {
    say({ type: 'assistant', message: { content: [{ type: 'text', text: step.answer ?? '' }] } });
    say({ type: 'result', subtype: 'success', is_error: false, api_error_status: null, result: step.answer ?? '', stop_reason: step.stop ?? 'end_turn' });
  }
}
