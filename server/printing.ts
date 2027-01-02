// PDFs, made with the computer's own browser (print/): `POST /v1/print` answers 202 with a job,
// `GET /v1/print/<id>` how it stands, `GET /v1/print/<id>/<file>` a PDF, and `DELETE /v1/print/<id>`
// stops it or throws away what it made. `GET /v1/print` says which browser would be used.
// One job runs at a time. What it makes is kept in memory for a while and never written down.
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { ApiError } from './errors.ts';
import type { Reply } from './http.ts';
import type { Log } from './log.ts';
import { BrowserEnded, startBrowser } from './print/browser.ts';
import { findBrowser, type FoundBrowser } from './print/find.ts';
import { PageFailed } from './print/page.ts';
import { make, readJob, type Made, type PrintJob } from './print/print.ts';

export interface PrintingOptions {
  state: string; log: Log;
  /** The browser the writer named. */
  setting?: string;
  /** For a test: another way to find the browser, and what goes ahead of its switches. */
  find?: () => Promise<FoundBrowser | null>;
  before?: string[];
  /** How long a job may take, and how long what it made is kept. */
  jobMs?: number; keepMs?: number;
}

export interface Printing {
  handle(method: string, rest: string, json: () => Promise<unknown>): Promise<Reply>;
  close(): Promise<void>;
}

interface Job {
  id: string; kind: PrintJob['kind'];
  state: 'running' | 'done' | 'failed' | 'cancelled';
  error?: { code: string; message: string };
  made?: Made;
  stop: AbortController;
  done: Promise<void>;
}

const NO_BROWSER = 'no Edge or Chrome was found on this computer; install one, or name one with --browser (NEO_SERVER_BROWSER)';
const NO_NAMED = 'the browser named with --browser (NEO_SERVER_BROWSER) is not there';
const methodNotAllowed = () => new ApiError('method_not_allowed', 405, 'method not allowed for this route');

/** Why a job failed, as it is told. What else went wrong is in the log. */
function whyOf(err: unknown, late: AbortSignal): { code: string; message: string } {
  if (late.aborted && err === late.reason) return { code: 'took_too_long', message: 'the browser took too long, and was stopped' };
  if (err instanceof BrowserEnded) return { code: 'browser_ended', message: err.message };
  if (err instanceof PageFailed) return { code: 'layout_failed', message: err.message };
  return { code: 'internal', message: 'internal error' };
}

const told = ({ id, kind, state, error, made }: Job) => ({
  id, kind, state, ...(error ? { error } : {}),
  ...(made ? { ...made.facts, files: Object.entries(made.files).map(([name, { length }]) => ({ name, bytes: length })) } : {}),
});

export async function openPrinting({ state, log, setting, find = () => findBrowser({ setting }), before, jobMs = 10 * 60_000, keepMs = 10 * 60_000 }: PrintingOptions): Promise<Printing> {
  const folder = path.join(state, 'print');
  const sweep = (dir: string) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    .catch((e: unknown) => log('warn', 'print.profile.left: it is removed when the server next starts', { message: String(e) }));
  await sweep(folder); // what a crash left
  let job: Job | null = null;
  let forget: NodeJS.Timeout | undefined;

  /** The work of one job, in a browser of its own, which is gone with its profile at the end. */
  async function work(found: FoundBrowser, asked: PrintJob, signal: AbortSignal): Promise<Made> {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const profile = await mkdtemp(path.join(folder, 'browser-'));
    try {
      signal.throwIfAborted();
      const browser = startBrowser({ path: found.path, before, profile, log });
      const stopped = new Promise<never>((_resolve, reject) => { signal.addEventListener('abort', () => reject(signal.reason), { once: true }); });
      try {
        return await Promise.race([make(browser, asked, log), stopped]);
      } finally {
        await browser.end(signal.aborted);
      }
    } finally {
      await sweep(profile);
    }
  }

  function start(found: FoundBrowser, asked: PrintJob): Job {
    const t0 = performance.now();
    clearTimeout(forget);
    const made: Job = { id: randomUUID(), kind: asked.kind, state: 'running', stop: new AbortController(), done: Promise.resolve() };
    const late = AbortSignal.timeout(jobMs);
    log('info', 'print.start', { id: made.id, kind: made.kind, browser: found.name, chars: asked.html.length });
    made.done = work(found, asked, AbortSignal.any([made.stop.signal, late])).then((result) => {
      made.made = result;
      made.state = 'done';
    }, (err: unknown) => {
      made.state = made.stop.signal.aborted ? 'cancelled' : 'failed';
      if (made.state === 'failed') made.error = whyOf(err, late);
      if (made.error?.code === 'internal') log('error', 'print.failed', { id: made.id, stack: err instanceof Error ? err.stack : String(err) });
    }).then(() => {
      log(made.state === 'failed' ? 'warn' : 'info', 'print.end', { id: made.id, state: made.state, ms: Math.round(performance.now() - t0), ...made.made?.facts, ...made.error });
      forget = setTimeout(() => { if (job === made) job = null; }, keepMs).unref();
    });
    return made;
  }

  async function post(json: () => Promise<unknown>): Promise<Reply> {
    const asked = readJob(await json());
    const found = await find();
    if (!found) throw new ApiError('no_browser', 503, setting ? NO_NAMED : NO_BROWSER);
    // from here to `start` nothing waits, so that two requests never both start
    if (job?.state === 'running') throw new ApiError('busy', 409, 'another PDF is being made');
    job = start(found, asked);
    return { status: 202, json: { job: told(job) } };
  }

  function file(of: Job, name: string): Reply {
    const pdf = of.made && Object.hasOwn(of.made.files, name) ? of.made.files[name] : undefined;
    if (!pdf) throw new ApiError('not_found', 404, 'no such file');
    return { status: 200, bytes: pdf, headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'attachment', 'X-Content-Type-Options': 'nosniff' } };
  }

  async function stop(of: Job): Promise<Reply> {
    of.stop.abort(new Error('stopped'));
    await of.done; // so that the next one can start at once
    if (job === of) job = null;
    return { status: 200, json: told(of) };
  }

  return {
    async handle(method, rest, json) {
      if (rest === '') {
        if (method === 'POST') return post(json);
        if (method !== 'GET') throw methodNotAllowed();
        return { status: 200, json: { browser: (await find())?.name ?? null } };
      }
      const [, id, name] = /^\/([^/]+)(?:\/([^/]+))?$/.exec(rest) ?? [];
      if (method !== 'GET' && (method !== 'DELETE' || name !== undefined)) throw methodNotAllowed();
      if (!job || job.id !== id) throw new ApiError('not_found', 404, 'no such print job');
      if (method === 'DELETE') return stop(job);
      return name === undefined ? { status: 200, json: told(job) } : file(job, name);
    },
    async close() {
      clearTimeout(forget);
      job?.stop.abort(new Error('the server is stopping'));
      await job?.done;
    },
  };
}
