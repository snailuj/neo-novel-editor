// The computer's own Edge or Chrome, started with no window to print one thing, and spoken to over
// a pair of pipes (the DevTools protocol), so no port is opened. It has a profile of its own, which
// keeps it apart from the browser the writer has open, and is ended by the process started here.
import { spawn, type ChildProcess } from 'node:child_process';
import type { Readable, Writable } from 'node:stream';
import type { Log } from '../log.ts';

/** The browser did not start, or ended before its work did. */
export class BrowserEnded extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BrowserEnded';
  }
}

export interface BrowserEvent { method: string; params: Record<string, any>; sessionId?: string }
export interface Browser {
  call(method: string, params?: object, sessionId?: string): Promise<any>;
  onEvent(hear: (event: BrowserEvent) => void): void;
  /** Ends the browser, by force at once or where it does not go by itself, and is done when it is gone. */
  end(now?: boolean): Promise<void>;
}

/**
 * Everything the browser is told. Nothing a request says is among it. No name is looked up and no
 * address is reached; what the page itself may do is page.ts's part. The sandbox is never turned off.
 */
const switches = (profile: string) => [
  '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
  '--host-resolver-rules=MAP * ~NOTFOUND', '--disable-background-networking', '--disable-component-update', '--disable-domain-reliability', '--disable-sync', '--no-pings',
  '--no-first-run', '--no-default-browser-check', '--disable-default-apps', '--disable-extensions', '--disable-breakpad', '--mute-audio',
  // a Mac asks for the keychain's password without these
  '--password-store=basic', '--use-mock-keychain',
  // started by an administrator, Edge and Chrome start themselves again without the rights, and the pipes are lost
  '--do-not-de-elevate',
  'about:blank',
];

/** How long the browser may take to go by itself. */
const GOING_MS = 3_000;

/** Kills the browser and what it started, and nothing else. */
function kill(child: ChildProcess): void {
  // on Windows the browser's other processes go with the first
  if (process.platform === 'win32' || child.pid === undefined) { child.kill('SIGKILL'); return; }
  try {
    process.kill(-child.pid, 'SIGKILL'); // its own process group, as `detached` gave it
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL');
  }
}

/** Messages end with a zero byte. What is no message goes to `bad`. */
function readMessages(from: Readable, take: (message: any) => void, bad: (e: unknown) => void): void {
  const read = (bytes: Buffer) => {
    let message;
    try { message = JSON.parse(bytes.toString('utf8')); } catch (e) { bad(e); return; }
    take(message);
  };
  let parts: Buffer[] = [];
  from.on('data', (chunk: Buffer) => {
    let start = 0;
    for (let at = chunk.indexOf(0); at !== -1; at = chunk.indexOf(0, start)) {
      parts.push(chunk.subarray(start, at));
      read(Buffer.concat(parts));
      parts = [];
      start = at + 1;
    }
    parts.push(chunk.subarray(start));
  });
}

/** `before` comes ahead of the switches: a test starts a stand-in written in JavaScript with it. */
export function startBrowser({ path, before = [], profile, log }: { path: string; before?: string[]; profile: string; log: Log }): Browser {
  const child = spawn(path, [...before, ...switches(profile)], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true, shell: false });
  const [, , complaints, to, from] = child.stdio as [null, null, Readable, Writable, Readable];
  const waiting = new Map<number, { resolve(result: unknown): void; reject(err: Error): void; method: string }>();
  const hearers: ((event: BrowserEvent) => void)[] = [];
  let id = 0;
  let ended: BrowserEnded | null = null;
  let said = '';
  const over = (why: string, cause?: unknown) => {
    if (ended) return;
    ended = new BrowserEnded(why, { cause });
    for (const { reject } of waiting.values()) reject(ended);
    waiting.clear();
  };
  const gone = new Promise<void>((resolve) => {
    child.once('error', (e) => { over('the browser did not start', e); if (child.pid === undefined) resolve(); });
    child.once('exit', (code, signal) => {
      over(`the browser ended (${code ?? signal})`);
      log('info', 'print.browser.ended', { pid: child.pid, code, signal, ...(code ? { said } : {}) });
      resolve();
    });
  });
  // a pipe breaks when the browser goes, and the exit says the rest
  for (const pipe of [to, from, complaints]) pipe.on('error', (e) => log('debug', 'print.browser.pipe', { message: e.message }));
  complaints.on('data', (chunk: Buffer) => { said = (said + chunk.toString('utf8')).slice(-2_000); });
  readMessages(from, (message) => {
    if (message.id === undefined) { for (const hear of hearers) hear(message); return; }
    const call = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) call?.reject(new Error(`${call.method}: ${message.error.message}`));
    else call?.resolve(message.result);
  }, (e) => { over('the browser said what is no message', e); kill(child); });
  log('info', 'print.browser.started', { pid: child.pid, path });

  const call: Browser['call'] = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    if (ended) { reject(ended); return; }
    waiting.set(++id, { resolve, reject, method });
    to.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
  });
  return {
    call,
    onEvent: (hear) => { hearers.push(hear); },
    async end(now = false) {
      if (now) kill(child);
      call('Browser.close').catch(() => {}); // it may be gone already, or past answering
      const timer = setTimeout(() => kill(child), GOING_MS);
      await gone;
      clearTimeout(timer);
    },
  };
}
