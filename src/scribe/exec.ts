// Runs one program without a shell, with a time limit and a way to stop it. The child has
// always exited by the time the promise settles.
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { Command } from './config.ts';

/** How much of a failed program's stderr is kept for the log. */
export const TAIL = 500;
/** ffmpeg reports every silence on stderr, so a long recording says a lot. */
const KEPT = 8 * 1024 * 1024;
/** Ctrl+C reaches the child too, which may end before this program hears of it. This is how long a failure waits for that. */
const GRACE = 250;

/** The time a program may spend on so much audio: ten times its length, and never under ten minutes. */
export const timeLimit = (audioMs: number) => Math.max(10 * 60_000, 10 * audioMs);

export interface RunOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  /** Whisper prints the words on stdout, which nothing here has a use for. */
  discardStdout?: boolean;
  /** Written to the program's stdin, which is then closed. */
  input?: string;
  /** The folder it runs in. */
  cwd?: string;
}
export interface Outcome { stdout: string; stderr: string }
export type RunProgram = (command: Command, args: readonly string[], options: RunOptions) => Promise<Outcome>;

/** `missing`: it could not be started. `stopped`: scribe itself is shutting down, which is nobody's fault. */
export type ProgramFault = 'missing' | 'failed' | 'timeout' | 'stopped';

export class ProgramError extends Error {
  readonly fault: ProgramFault;
  readonly program: string;
  readonly code: number | null;
  readonly tail: string;
  /** All it said on stderr, to be searched and never logged. */
  readonly said: string;
  /** What it printed before it failed, to be searched and never logged. */
  readonly stdout: string;
  constructor(fault: ProgramFault, program: string, detail: string, code: number | null = null, tail = '', said = tail, stdout = '') {
    super(`${program} ${detail}${tail ? `: ${tail}` : ''}`);
    this.name = 'ProgramError';
    this.fault = fault;
    this.program = program;
    this.code = code;
    this.tail = tail;
    this.said = said;
    this.stdout = stdout;
  }
}

interface Ending { startError: Error | null; killed: 'timeout' | 'stopped' | null; code: number | null; signal: string | null; stderr: string; stdout?: string }

/** What it said, with only the name of each file it was given: the folders are nobody's business in the log. */
function withoutFolders(text: string, args: readonly string[]): string {
  return args.filter((arg) => path.isAbsolute(arg)).reduce((said, arg) => said.replaceAll(arg, path.basename(arg)), text);
}

function errorFor(name: string, end: Ending): ProgramError | null {
  if (end.startError) return new ProgramError('missing', name, `could not be started (${(end.startError as NodeJS.ErrnoException).code})`);
  if (end.killed === 'stopped') return new ProgramError('stopped', name, 'was stopped');
  if (end.killed === 'timeout') return new ProgramError('timeout', name, 'took longer than its time limit', null, '', '', end.stdout);
  if (end.code === 0) return null;
  return new ProgramError('failed', name, end.signal ? `was ended by ${end.signal}` : `exited with code ${end.code}`, end.code, end.stderr.slice(-TAIL), end.stderr, end.stdout);
}

export const runProgram: RunProgram = (command, args, { timeoutMs, signal, discardStdout, input, cwd }) => new Promise((resolve, reject) => {
  const name = path.basename(command.program);
  if (signal?.aborted) {
    reject(new ProgramError('stopped', name, 'was not started'));
    return;
  }
  let child: ChildProcess;
  try {
    child = spawn(command.program, [...command.lead, ...args], { cwd, stdio: [input === undefined ? 'ignore' : 'pipe', discardStdout ? 'ignore' : 'pipe', 'pipe'], windowsHide: true });
  } catch (e) {
    reject(errorFor(name, { startError: e as Error, killed: null, code: null, signal: null, stderr: '' })!);
    return;
  }
  const said = { stdout: '', stderr: '' };
  for (const stream of ['stdout', 'stderr'] as const) {
    child[stream]?.setEncoding('utf8').on('data', (text: string) => { said[stream] = (said[stream] + text).slice(-KEPT); });
  }
  // a program may end without reading all of its input, and then how it ends says why
  child.stdin?.on('error', (e: NodeJS.ErrnoException) => { said.stderr += `\n[stdin not all read: ${e.code}]`; });
  child.stdin?.end(input);
  let startError: Error | null = null;
  let killed: Ending['killed'] = null;
  const kill = (why: 'timeout' | 'stopped') => {
    killed ??= why;
    child.kill('SIGKILL');
    // a grandchild holding the pipes open would otherwise keep 'close' from coming
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  const timer = setTimeout(() => kill('timeout'), timeoutMs);
  const onStop = () => kill('stopped');
  signal?.addEventListener('abort', onStop, { once: true });
  child.on('error', (e) => { if (child.pid === undefined) startError = e; });
  child.on('close', (code, ended) => {
    clearTimeout(timer);
    const settle = () => {
      signal?.removeEventListener('abort', onStop);
      const error = errorFor(name, { startError, killed, code, signal: ended, stderr: withoutFolders(said.stderr, args), stdout: said.stdout });
      if (error) reject(error);
      else resolve(said);
    };
    if (!signal || signal.aborted || killed || startError || code === 0) {
      settle();
      return;
    }
    // the wait throws when it is cut short, which is what it is there for
    delay(GRACE, undefined, { signal }).then(settle, settle);
  });
});
