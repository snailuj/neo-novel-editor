// The HTTP face of the tree, under `/v1`. Each route maps to one tree call; this layer
// parses the request, reports errors as `{ code, message, ...extra }`, and logs the request.
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pipeline, type Readable } from 'node:stream';
import { ApiError } from './errors.ts';
import { refusal, type GuardOptions } from './guard.ts';
import type { History } from './history.ts';
import type { Gate } from './history/gate.ts';
import type { HoardTools } from './hoard.ts';
import type { Log } from './log.ts';
import { KEY_PATTERN } from './op-keys.ts';
import type { Ops } from './ops.ts';
import type { Printing } from './printing.ts';
import { TurnedAway, type SignIn } from './sign-in.ts';
import { checkPath } from './paths.ts';
import type { Preconditions, Tree } from './tree.ts';
import type { TrayLibrary, Waiting } from './waiting.ts';
import type { Web } from './web.ts';

export interface HttpOptions {
  /** Who may ask under `/v1`. The server as started always has it; only a test of another part goes without. */
  signIn: SignIn | 'open-for-tests';
  log: Log; bodyLimit?: number; hoard?: HoardTools; ops?: Ops; web?: Web; guard?: GuardOptions;
  /** The waiting tray; absent without a scribe store. */
  waiting?: Waiting;
  /** Makes PDFs with the computer's own browser. */
  printing?: Printing;
  /** Told of each file a device changes: a page it held is the writer's again. A held page stops the sync, so one never freed stops it for good. */
  gate?: Pick<Gate, 'saved'>;
  /** Runs each save of a device, so it knows when an edit the device told of is on the page. */
  history?: Pick<History, 'saving'>;
}

/** A `stream` is sent as it is read, so its headers must say its type and length. */
export interface Reply { status: number; json?: unknown; bytes?: Buffer; stream?: Readable; headers?: Record<string, string | string[]> }

/** An error report from the page is a message and a few lines of stack, no more. */
const PAGE_LOG_LIMIT = 8 * 1024;
/** A sign-in sends a code or a passkey's answer; its body is read before anyone is signed in. */
const SIGN_IN_LIMIT = 64 * 1024;

const tooLarge = (limit: number) => new ApiError('too_large', 413, `the body is over the ${limit} byte limit`);
const methodNotAllowed = () => new ApiError('method_not_allowed', 405, 'method not allowed for this route');

/** A body over its limit is still taken in, up to this much, and thrown away. */
const MOST_DISCARDED = 64 * 1024 * 1024;

/**
 * Reads the whole body, or refuses one over `limit`. The refusal waits for the end of the body: where
 * the answer closes the connection while the other side still sends, Windows resets it and the answer
 * is lost, so a page could not say that a note is too long. Past MOST_DISCARDED it waits no longer.
 */
function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let chunks: Buffer[] = [];
    let size = 0;
    const refuse = () => {
      req.removeListener('data', onData);
      req.resume();
      reject(tooLarge(limit));
    };
    const onData = (chunk: Buffer) => {
      size += chunk.length;
      if (size > MOST_DISCARDED) refuse();
      else if (size > limit) chunks = [];
      else chunks.push(chunk);
    };
    if (Number(req.headers['content-length']) > MOST_DISCARDED) { refuse(); return; }
    req.on('data', onData);
    req.on('end', () => { if (size > limit) reject(tooLarge(limit)); else resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

async function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  try {
    return JSON.parse((await readBody(req, limit)).toString('utf8'));
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError('bad_json', 400, 'the body is not valid JSON');
  }
}

/** `"abc"`, `W/"abc"` and `abc` all mean the version abc. */
function etag(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  return value.trim().replace(/^W\//, '').replace(/^"(.*)"$/, '$1');
}

/** The header that names a file's version; none for a file that is gone. */
const versionHeader = (version: string | null): Record<string, string> => (version === null ? {} : { ETag: `"${version}"` });

function preconditions(req: IncomingMessage): Preconditions {
  const none = req.headers['if-none-match'];
  if (none !== undefined && none !== '*') throw new ApiError('bad_header', 400, 'If-None-Match accepts only *');
  const device = req.headers['x-neo-device'];
  const saveId = req.headers['idempotency-key'];
  if (saveId !== undefined && (typeof saveId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(saveId))) {
    throw new ApiError('bad_header', 400, 'Idempotency-Key must be 1 to 128 characters of A-Z, a-z, 0-9, dot, underscore, colon and dash');
  }
  return {
    ifMatch: etag(req.headers['if-match']), ifNoneMatch: none, ...(saveId === undefined ? {} : { saveId }),
    ...(typeof device === 'string' && device !== '' ? { device } : {}),
  };
}

function decodePath(rest: string): string {
  try {
    return checkPath(decodeURIComponent(rest));
  } catch (e) {
    if (e instanceof URIError) throw new ApiError('bad_path', 400, 'the path is not valid percent-encoding');
    throw e;
  }
}

function intParam(params: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const raw = params.get(name);
  if (raw === null) return fallback;
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < min || n > max) throw new ApiError('bad_query', 400, `${name} must be an integer from ${min} to ${max}`);
  return n;
}

/** The device a request names, or undefined; the history cleans it before it reaches a commit. */
function deviceOf(req: IncomingMessage): string | undefined {
  const device = req.headers['x-neo-device'];
  return typeof device === 'string' && device !== '' ? device : undefined;
}

/** A device's save of a page: the quick note's PUT, and the tray's Keep. */
async function savePage(tree: Tree, { gate, history }: Pick<HttpOptions, 'gate' | 'history'>, p: string, bytes: Buffer, pre: Preconditions, device: string | undefined) {
  const save = () => tree.put(p, bytes, pre);
  const result = await (history ? history.saving(p, { device, base: pre.ifMatch }, save) : save());
  gate?.saved(p);
  return result;
}

async function route(tree: Tree, { hoard, ops, gate, history }: Pick<HttpOptions, 'hoard' | 'ops' | 'gate' | 'history'>, req: IncomingMessage, limit: number): Promise<Reply> {
  const url = req.url ?? '/';
  // Not `new URL(...)`: that would resolve `..` segments before the path check sees them.
  const q = url.indexOf('?');
  const pathname = q === -1 ? url : url.slice(0, q);
  const params = new URLSearchParams(q === -1 ? '' : url.slice(q + 1));
  const method = req.method ?? 'GET';

  if (pathname === '/v1/state') {
    if (method !== 'GET') throw methodNotAllowed();
    return { status: 200, json: await tree.state() };
  }
  if (pathname === '/v1/changes') {
    if (method !== 'GET') throw methodNotAllowed();
    const since = intParam(params, 'since', 0, 0, Number.MAX_SAFE_INTEGER);
    return { status: 200, json: tree.changes(since, intParam(params, 'limit', 500, 1, 5000)) };
  }
  if (pathname === '/v1/moves') {
    if (method !== 'POST') throw methodNotAllowed();
    const body = await readJson(req, limit) as { from?: unknown; to?: unknown; ifMatch?: unknown } | null;
    const { from, to, ifMatch } = body ?? {};
    if (typeof from !== 'string' || typeof to !== 'string' || (ifMatch !== undefined && typeof ifMatch !== 'string')) {
      throw new ApiError('bad_json', 400, 'the body must be { "from": string, "to": string, "ifMatch": string }');
    }
    const moved = await tree.move(from, to, etag(ifMatch), deviceOf(req));
    gate?.saved(from);
    gate?.saved(to);
    return { status: 200, json: moved };
  }
  if (pathname.startsWith('/v1/ops/')) {
    if (!ops) throw new ApiError('tool_unavailable', 503, 'the librarian ops are not configured');
    if (pathname.startsWith('/v1/ops/jobs/')) {
      if (method !== 'GET') throw methodNotAllowed();
      let id = pathname.slice('/v1/ops/jobs/'.length);
      try { id = decodeURIComponent(id); } catch { /* an undecodable id matches no job */ }
      return { status: 200, json: ops.job(id) };
    }
    if (method !== 'POST') throw methodNotAllowed();
    const body = await readBody(req, limit);
    let payload: unknown = null;
    if (body.length > 0) {
      try {
        payload = JSON.parse(body.toString('utf8'));
      } catch {
        throw new ApiError('bad_json', 400, 'the body is not valid JSON');
      }
    }
    const key = req.headers['idempotency-key'];
    if (key !== undefined && (typeof key !== 'string' || !KEY_PATTERN.test(key))) {
      throw new ApiError('bad_header', 400, 'Idempotency-Key must be 1 to 128 characters of A-Z, a-z, 0-9, dot, underscore, colon and dash');
    }
    const reply = await ops.run(decodeURIComponent(pathname.slice('/v1/ops/'.length)), payload, deviceOf(req), key);
    return { status: 'job' in reply ? 202 : 200, json: reply };
  }
  if (pathname.startsWith('/v1/hoard/')) {
    if (!hoard) throw new ApiError('tool_unavailable', 503, 'hoard tools are not configured');
    return hoard.handle(method, pathname.slice('/v1/hoard'.length), () => readBody(req, limit));
  }
  if (pathname.startsWith('/v1/files/')) {
    const p = decodePath(pathname.slice('/v1/files/'.length));
    if (method === 'GET') {
      const { bytes, version } = await tree.read(p);
      return { status: 200, bytes, headers: versionHeader(version) };
    }
    if (method === 'PUT') {
      const pre = preconditions(req);
      const bytes = await readBody(req, limit);
      const result = await savePage(tree, { gate, history }, p, bytes, pre, deviceOf(req));
      return { status: 200, json: result, headers: versionHeader(result.version) };
    }
    if (method === 'DELETE') {
      const removed = await tree.remove(p, etag(req.headers['if-match']), deviceOf(req));
      gate?.saved(p);
      return { status: 200, json: removed };
    }
    throw methodNotAllowed();
  }
  throw new ApiError('not_found', 404, `no route ${method} ${pathname}`);
}

const isApi = (pathname: string) => pathname === '/v1' || pathname.startsWith('/v1/');
const isPrint = (pathname: string) => pathname === '/v1/print' || pathname.startsWith('/v1/print/');
const isWaiting = (pathname: string) => pathname === '/v1/waiting' || pathname.startsWith('/v1/waiting/');

/** The library as the tray may use it: it reads a file, and makes a new one as `device`. */
function trayLibrary(tree: Tree, options: HttpOptions, device: string | undefined): TrayLibrary {
  return {
    lists: (p) => tree.lists(p),
    read: (p) => tree.read(p).then(({ bytes }) => bytes, (e: unknown) => {
      if (e instanceof ApiError && e.code === 'not_found') return null;
      throw e;
    }),
    create: async (p, bytes, saveId) => {
      await savePage(tree, options, p, bytes, { ifNoneMatch: '*', saveId, ...(device === undefined ? {} : { device }) }, device);
    },
  };
}

async function waitingRoute(tree: Tree, options: HttpOptions, rest: string, req: IncomingMessage, limit: number): Promise<Reply> {
  if (!options.waiting) throw new ApiError('not_served', 404, 'this server has no scribe store; start it with --scribe-store');
  const { range, 'idempotency-key': key } = req.headers;
  return options.waiting.handle(rest, {
    method: req.method ?? 'GET', range, key: typeof key === 'string' ? key : undefined,
    json: () => readJson(req, limit), library: trayLibrary(tree, options, deviceOf(req)),
  });
}

async function printRoute({ printing }: HttpOptions, rest: string, req: IncomingMessage, limit: number): Promise<Reply> {
  if (!printing) throw new ApiError('tool_unavailable', 503, 'this server makes no PDFs');
  return printing.handle(req.method ?? 'GET', rest, () => readJson(req, limit));
}

/** The page's own errors, so they can be read here: a phone's browser has no console to hand. */
async function pageLog(log: Log, req: IncomingMessage, method: string): Promise<Reply> {
  if (method !== 'POST') throw methodNotAllowed();
  const body = await readJson(req, PAGE_LOG_LIMIT) as { message?: unknown } | null;
  if (typeof body?.message !== 'string') throw new ApiError('bad_json', 400, 'the body must be { "message": string }');
  log('warn', 'page.error', { device: deviceOf(req) ?? null, message: body.message });
  return { status: 200, json: {} };
}

/** What is refused is logged by the route alone: the rest of its path may be the name of a note. */
const ROUTE_NAME = /^\/v1\/(?:sign-in(?:\/(?:add|check)(?:\/options)?|\/used|\/out|\/app)?(?![^/])|(?:files|moves|state|changes|ops|hoard|waiting|print|log)(?![^/]))/;
const routeName = (pathname: string) => ROUTE_NAME.exec(pathname)?.[0] ?? '/v1';
/** Outside `/v1`, a path that names no file of the page may be a note's under a mistyped address. */
const pageName = (web: Web | undefined, pathname: string) => (web?.has(pathname) ? pathname : '(not a page)');
/** What the log says of a path it is not to take whole. */
const safeName = (web: Web | undefined, pathname: string) => (isApi(pathname) ? routeName(pathname) : pageName(web, pathname));
/** The codes of the guard's refusals and of sign-in's. */
const TURNED_AWAY = new Set(['foreign_host', 'foreign_origin', 'sign_in', 'not_added', 'bad_code', 'check_failed', 'needs_address']);

/** A request under `/v1` that sign-in lets by. */
function serveApi(tree: Tree, options: HttpOptions, pathname: string, req: IncomingMessage, limit: number): Promise<Reply> {
  if (pathname === '/v1/log') return pageLog(options.log, req, req.method ?? 'GET');
  if (isWaiting(pathname)) return waitingRoute(tree, options, pathname.slice('/v1/waiting'.length), req, limit);
  if (isPrint(pathname)) return printRoute(options, pathname.slice('/v1/print'.length), req, limit);
  return route(tree, options, req, limit);
}

/** The API under `/v1` is matched first; every other path is the page's, when there is one. */
function dispatch(tree: Tree, options: HttpOptions, req: IncomingMessage, limit: number): Promise<Reply> {
  const { log, web, guard, signIn } = options;
  const pathname = (req.url ?? '/').split('?')[0];
  const method = req.method ?? 'GET';
  const toPage = !isApi(pathname);
  const refused = refusal(method, req.headers, { ...guard, toPage });
  if (refused) {
    log('warn', 'request.refused', { code: refused.code, method, path: safeName(web, pathname), host: req.headers.host ?? null, origin: req.headers.origin ?? null });
    return Promise.reject(refused);
  }
  if (web && toPage) return web.answer(method, pathname, req.headers);
  const serve = (mostBytes = limit) => serveApi(tree, options, pathname, req, Math.min(limit, mostBytes));
  // the page's files hold no notes
  if (toPage || signIn === 'open-for-tests') return serve();
  // ahead of any reading of the body, so that nothing is taken from whoever may not send it
  return signIn.handle({ method, pathname, headers: req.headers, json: () => readJson(req, Math.min(limit, SIGN_IN_LIMIT)) }, serve);
}

function sendStream(res: ServerResponse, log: Log, { status, headers }: Reply, stream: Readable): void {
  res.writeHead(status, headers);
  pipeline(stream, res, (e) => {
    // a player that seeks drops the reply it was reading, which is no fault
    if (e) log(e.code === 'ERR_STREAM_PREMATURE_CLOSE' ? 'debug' : 'error', 'request.stream_ended', { status, code: e.code });
  });
}

function send(res: ServerResponse, log: Log, reply: Reply): void {
  if (reply.stream) { sendStream(res, log, reply, reply.stream); return; }
  // a 304 and a 204 have no body, so no length or type of one either
  if (reply.status === 304 || reply.status === 204) { res.writeHead(reply.status, reply.headers).end(); return; }
  const body = reply.bytes ?? Buffer.from(JSON.stringify(reply.json));
  res.writeHead(reply.status, {
    'Content-Type': reply.bytes ? 'application/octet-stream' : 'application/json; charset=utf-8',
    'Content-Length': body.length,
    ...(reply.status === 413 ? { Connection: 'close' } : {}),
    ...reply.headers,
  });
  res.end(body);
}

export function createServer(tree: Tree, options: HttpOptions): Server {
  const { log, bodyLimit = 50 * 1024 * 1024 } = options;
  return createHttpServer((req, res) => {
    const start = performance.now();
    const seqBefore = tree.currentSeq();
    let turnedAway: string | undefined;
    dispatch(tree, options, req, bodyLimit).then((reply) => reply, (e: unknown): Reply => {
      if (e instanceof ApiError) {
        if (e instanceof TurnedAway || TURNED_AWAY.has(e.code)) turnedAway = e.code;
        return { status: e.status, json: { code: e.code, message: e.message, ...e.extra }, headers: e instanceof TurnedAway ? e.headers : {} };
      }
      log('error', 'request.failed', { method: req.method, url: req.url, stack: e instanceof Error ? e.stack : String(e) });
      return { status: 500, json: { code: 'internal', message: 'internal error' } };
    }).then((reply) => {
      const pathname = (req.url ?? '').split('?')[0];
      // nothing of the library, a refusal included, is kept by a browser or anything between
      send(res, log, isApi(pathname) ? { ...reply, headers: { ...reply.headers, 'Cache-Control': 'no-store' } } : reply);
      // a page load is dozens of files, and the logger writes every level it is given
      if (reply.status < 400 && !isApi(pathname)) return;
      const path = isApi(pathname) ? pathname : pageName(options.web, pathname);
      const who = turnedAway === undefined ? { path, device: deviceOf(req) ?? null } : { path: safeName(options.web, pathname), device: null, code: turnedAway };
      log('info', 'request', { method: req.method, ...who, seqBefore, seqAfter: tree.currentSeq(), status: reply.status, ms: Math.round(performance.now() - start) });
    }).catch((e: unknown) => {
      // The client went away mid-response; there is nobody left to tell.
      log('error', 'request.respond_failed', { method: req.method, url: req.url, stack: e instanceof Error ? e.stack : String(e) });
    });
  });
}
