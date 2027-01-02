// Shared by the server's tests: a started server and a tiny HTTP client.
import { spawn } from 'node:child_process';
import { request as httpRequest, type Server } from 'node:http';
import type { Folders } from '../../../server/folders.ts';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import type { GuardOptions } from '../../../server/guard.ts';
import { openHoardTools, type HoardTools, type HoardToolsOptions } from '../../../server/hoard.ts';
import { createServer } from '../../../server/http.ts';
import { openSignIn, type SignInOptions } from '../../../server/sign-in.ts';
import { openWeb } from '../../../server/web.ts';
import type { Tree } from '../../../server/tree.ts';
import { appDevice } from '../../support/sign-in.ts';
import { LIBRARIAN } from './history-support.ts';
import { openTestTree, type Hoard, type LogLine } from './hoard.ts';

export { captureLog, openTestTree, tempHoard, type Hoard, type LogLine } from './hoard.ts';

interface Cleanup { after(fn: () => void): void }

export interface Reply { status: number; headers: Record<string, string | string[] | undefined>; body: Buffer; json: any }

export interface Client {
  url: string;
  call(method: string, rawPath: string, options?: { body?: Buffer | string; chunks?: string[]; headers?: Record<string, string> }): Promise<Reply>;
  get(p: string): Promise<Reply>;
  put(p: string, body: Buffer | string, headers?: Record<string, string>): Promise<Reply>;
  del(p: string, ifMatch?: string): Promise<Reply>;
  move(from: string, to: string, ifMatch?: string): Promise<Reply>;
  changes(since: number, limit?: number): Promise<Reply>;
}

/** What a request carries to a started server, by its port: sign-in is on there, and the test is an app added to it. */
const added = new Map<number, Record<string, string>>();

export const signInAt = (port: number): Record<string, string> => added.get(port) ?? {};

/** Adds an app device in the state folder that `args` give main.ts; `listening` then says which port it is for. */
export async function addedTo(args: readonly string[]): Promise<(port: number) => number> {
  const { headers } = await appDevice(args[args.indexOf('--state') + 1]!);
  return (port) => { added.set(port, headers); return port; };
}

/** Raw node:http, so a `..` segment reaches the server as written instead of being resolved by fetch. */
export function clientAt(port: number, device = 'test-device'): Client {
  const call: Client['call'] = (method, rawPath, options = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path: rawPath, headers: { 'X-Neo-Device': device, ...signInAt(port), ...options.headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        let json: unknown = null;
        if (body.length > 0 && String(res.headers['content-type']).startsWith('application/json')) json = JSON.parse(body.toString('utf8'));
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body, json });
      });
    });
    req.on('error', reject);
    // Several writes with no Content-Length make the request chunked.
    for (const chunk of options.chunks ?? []) req.write(chunk);
    req.end(options.body);
  });
  const file = (p: string) => `/v1/files/${p.split('/').map(encodeURIComponent).join('/')}`;
  const q = (v: string | undefined): Record<string, string> => (v === undefined ? {} : { 'If-Match': `"${v}"` });
  return {
    url: `http://127.0.0.1:${port}`,
    call,
    get: (p) => call('GET', file(p)),
    put: (p, body, headers = {}) => call('PUT', file(p), { body, headers }),
    del: (p, ifMatch) => call('DELETE', file(p), { headers: q(ifMatch) }),
    move: (from, to, ifMatch) => call('POST', '/v1/moves', {
      body: JSON.stringify({ from, to, ...(ifMatch === undefined ? {} : { ifMatch }) }), headers: { 'Content-Type': 'application/json' },
    }),
    changes: (since, limit) => call('GET', `/v1/changes?since=${since}${limit === undefined ? '' : `&limit=${limit}`}`),
  };
}

export const clientFor = (server: Server, device?: string): Client => clientAt((server.address() as AddressInfo).port, device);

export interface StartOptions { folders?: Folders; bodyLimit?: number; web?: string; guard?: GuardOptions; hoardTools?: Omit<HoardToolsOptions, 'repo' | 'state' | 'log' | 'serves'> & Partial<Pick<HoardToolsOptions, 'serves'>>; signIn?: Partial<Omit<SignInOptions, 'state' | 'log'>> }

/**
 * `hoardTools`, when given, opens the hoard tools on the same repo and state folder, and closes them after the server. `web` is a built page folder.
 * Sign-in is on only for a test that gives `signIn`, and is kept in the hoard's state folder.
 */
export async function startServer(t: Cleanup, hoard: Hoard, options: StartOptions = {}): Promise<{ tree: Tree; client: Client; server: Server; lines: LogLine[]; tools?: HoardTools }> {
  const { tree, lines } = await openTestTree(hoard, undefined, options.folders && { folders: options.folders });
  const log = (level: string, msg: string, data?: Record<string, unknown>) => { lines.push({ level, msg, ...data }); };
  const tools = options.hoardTools ? await openHoardTools({ repo: hoard.repo, state: hoard.state, log, serves: () => true, ...options.hoardTools }) : undefined;
  const web = options.web === undefined ? undefined : await openWeb(options.web, log);
  const signIn = options.signIn ? await openSignIn({ checkAfterMinutes: 30, checkEveryHours: 12, ...options.signIn, state: hoard.state, log }) : 'open-for-tests';
  const server = createServer(tree, { log, bodyLimit: options.bodyLimit, hoard: tools, web, guard: options.guard, signIn });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await tools?.close(); await tree.close(); });
  return { tree, client: clientFor(server), server, lines, tools };
}

const MAIN = fileURLToPath(new URL('../../../server/main.ts', import.meta.url));

/** The server does not start without an identity for the librarian. */
export const LIBRARIAN_ARGS = ['--librarian', `${LIBRARIAN.name} <${LIBRARIAN.email}>`];

/** The real entry point on a free loopback port; resolves with its port once it listens. `nodeArgs` go to Node itself. */
export async function launch(t: Cleanup, args: string[], nodeArgs: string[] = []): Promise<number> {
  const listening = await addedTo(args);
  const child = spawn(process.execPath, [...nodeArgs, MAIN, '--port', '0', ...LIBRARIAN_ARGS, ...args], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => { child.kill('SIGKILL'); });
  let out = '';
  return new Promise((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      out += chunk.toString('utf8');
      const line = out.split('\n').slice(0, -1).map((l) => JSON.parse(l)).find((l) => l.msg === 'listening');
      if (line) resolve(listening(line.address.port));
    });
    child.once('exit', (code) => reject(new Error(`the server stopped with ${code}: ${out}`)));
  });
}
