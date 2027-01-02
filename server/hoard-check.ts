// Hoard's own commit check, asked before each librarian commit. It knows which lines of a page
// are the author's and refuses a librarian commit that changes one, or that breaks another of
// hoard's rules. It reads the index it is given against HEAD and answers with a line per finding.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Log } from './log.ts';

export interface Uv { command: string; args?: string[] }

const PROJECT = '_meta/infra/tools';
const CLI = `${PROJECT}/librarian/cli.py`;

/** How to run a tool of hoard's from the clone's top, changing no file the clone tracks. */
export function hoardTool(uv: Uv, state: string, args: readonly string[]): { args: string[]; env: Record<string, string> } {
  return {
    // --frozen: uv must never rewrite the tracked uv.lock in the clone.
    args: [...(uv.args ?? []), 'run', '--frozen', '--project', PROJECT, 'python', CLI, ...args],
    env: { UV_PROJECT_ENVIRONMENT: path.join(state, 'hoard-venv'), PYTHONDONTWRITEBYTECODE: '1' },
  };
}

/** The commit about to be made: its message, and the environment (identity, index) it is made in. */
export interface Asked { message: string; env: Record<string, string> }

export interface HoardCheck {
  /** Each finding, none when the commit may be made. Rejects when the check could not judge it. */
  (asked: Asked): Promise<string[]>;
}

export interface HoardCheckOptions {
  /** The clone's top. */
  top: string;
  state: string;
  uv: Uv;
  log: Log;
  /** How long one check may take; the library's writes wait on it. Default a minute. */
  timeoutMs?: number;
}

const OUTPUT_LIMIT = 256 * 1024;

export interface OpenHoardCheck {
  check: HoardCheck;
  /** Runs the tool once without a commit, so the first real check does not wait on uv's set-up, and a broken one is logged at the start. */
  warm(): Promise<void>;
  /** Stops a run that is still going. */
  close(): void;
}

export function openHoardCheck({ top, state, uv, log, timeoutMs = 60_000 }: HoardCheckOptions): OpenHoardCheck {
  const running = new Set<ChildProcess>();

  function run(args: readonly string[], env: Record<string, string>, limitMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const tool = hoardTool(uv, state, args);
    return new Promise((resolve, reject) => {
      const child = spawn(uv.command, tool.args, { cwd: top, shell: false, windowsHide: true, env: { ...process.env, ...tool.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      running.add(child);
      const out = ['', ''];
      // Settled here and not by the streams' end: python can outlive the uv that ran it, holding them open.
      const settle = (done: () => void) => {
        clearTimeout(timer);
        running.delete(child);
        done();
        child.stdout.destroy();
        child.stderr.destroy();
      };
      const timer = setTimeout(() => {
        settle(() => reject(new Error(`it did not answer within ${limitMs} ms`)));
        child.kill('SIGKILL');
      }, limitMs);
      for (const [i, stream] of [child.stdout, child.stderr].entries()) {
        stream.setEncoding('utf8');
        stream.on('data', (chunk: string) => { if (out[i]!.length < OUTPUT_LIMIT) out[i] += chunk; });
      }
      child.on('error', (err) => settle(() => reject(err)));
      child.on('close', (code) => settle(() => resolve({ code, stdout: out[0]!, stderr: out[1]! })));
    });
  }

  let warming: Promise<void> = Promise.resolve();
  return {
    async check({ message, env }) {
      if (!existsSync(path.join(top, ...CLI.split('/')))) return [];
      await warming; // uv lets one run at a time set its environment up, and that is not the check's own time
      const start = performance.now();
      const dir = await mkdtemp(path.join(tmpdir(), 'neo-check-'));
      try {
        const file = path.join(dir, 'message');
        await writeFile(file, message);
        const { code, stdout, stderr } = await run(['guard-commit', '--vault', top, '--message-file', file], env, timeoutMs);
        const findings = stdout.split(/\r?\n/).filter((line) => line.trim());
        log('info', 'hoard.check', { code, findings: findings.length, ms: Math.round(performance.now() - start) });
        // Python ends with 1 for an error of its own too, and then prints no finding.
        if (code === 0) return [];
        if (code === 1 && findings.length) return findings;
        // its own words can name any file of the clone, and this reaches a device
        log('error', 'hoard.check.ended', { code, stdout, stderr });
        throw new Error(`it ended with ${code === null ? 'a signal' : `code ${code}`}, and the server's log has its words`);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    warm: () => (warming = (async () => {
      if (!existsSync(path.join(top, ...CLI.split('/')))) {
        log('info', 'hoard.check.off: the clone holds none of hoard\'s tools, so librarian commits are not checked by them', { top });
        return;
      }
      const start = performance.now();
      try {
        const { code, stderr } = await run(['guard-commit', '--help'], {}, 2 * 60_000);
        if (code !== 0) throw new Error(`it ended with code ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
        log('info', 'hoard.check.ready', { ms: Math.round(performance.now() - start) });
      } catch (err) {
        log('error', 'hoard.check.failed: hoard\'s commit check does not run, so every librarian edit will be refused until it does', { message: String(err) });
      }
    })()),
    close() { for (const child of running) child.kill('SIGKILL'); },
  };
}
