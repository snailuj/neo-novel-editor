import { blobId } from './blob.ts';

// The hoard API's file routes, as the device uses them (contract: hoard-api-stage-briefs.md).
// Every answer the contract allows comes back as a value; a server that cannot be reached, or
// that fails in a way a retry may cure (5xx), throws SyncOffline so the caller tries later.

export interface ServerSync { state: string; at: string | null; message: string }
export interface Change { path: string; version: string | null }
export interface ChangesPage { epoch: string; seq: number; changes: Change[]; more: boolean }
/** `path`: for a case_clash, the server's file whose name, or a folder in it, differs by case only. */
export interface Refused { ok: false; status: number; code: string; version?: string | null; path?: string }
/**
 * `merged`: the save is in, but the server's file is not the bytes sent: it merged them with its copy
 * (Clashes-Merge-By-Paragraph), or this is a repeat and the file changed since. `version` null, only
 * then: the save went in and the file is gone since.
 */
export type PutResult = { ok: true; version: string; seq: number; merged?: boolean } | { ok: true; version: null; seq: number; merged: true } | Refused;
export type RemoveResult = { ok: true; seq: number } | Refused;
/** `job`: the server goes on with it, and `result` is null; what comes of it is asked for by this id. */
export type OpResult = { ok: true; result: unknown; seq: number; job?: string } | (Refused & { reason?: string; message?: string });

/** Work the server goes on with after it has answered the op (server/jobs.ts). */
export interface JobAnswer { state: 'running' | 'done' | 'failed' | 'interrupted'; result?: unknown; error?: { message: string } }

export interface Remote {
  readonly url: string;
  /** `history.sync`: how the server's own backup of the library stands, where it says. `folders`: what the server says it serves (`readFolders`); left out by one that serves everything. */
  state(): Promise<{ epoch: string; seq: number; history?: { sync: ServerSync }; folders?: unknown }>;
  changes(since: number, limit?: number): Promise<ChangesPage>;
  /** null when the server has no such file. */
  get(p: string): Promise<{ bytes: Uint8Array; version: string } | null>;
  /**
   * `base` null creates (If-None-Match: *). `key` goes as the Idempotency-Key: a save sent again
   * under its key, with the same base and bytes, is the same save. A server from before the keys
   * ignores it. Any answer that is not the library server's own throws SyncOffline.
   */
  put(p: string, bytes: Uint8Array, base: string | null, key?: string): Promise<PutResult>;
  remove(p: string, base: string): Promise<RemoveResult>;
  /**
   * A librarian op on the server (`POST /v1/ops/<channel>`, Librarian-Moves-To-Server). A refusal,
   * a 5xx included, comes back as a value only in the library server's own form, `{ code, message }`
   * (server/errors.ts); any other failed answer came from something in between and throws SyncOffline.
   */
  /** `key` goes as the Idempotency-Key header: a server that answered it already answers the same again, and does not run the op twice. */
  op(channel: string, payload: unknown, key?: string): Promise<OpResult>;
}

export class SyncOffline extends Error {
  /** The answer was about every file for now, not this one. */
  readonly whole: boolean;
  /** The request was turned away, or found nobody to send it to: a save it carried cannot be on the server. */
  readonly refused: boolean;
  /** The status of the answer that stopped the request; absent where no answer came. */
  readonly status?: number;
  /** The server's code in that answer, where it gave one. */
  readonly code?: string;
  /** The server does not serve this path: it is not in its list, or it goes through a link there. */
  readonly notServed: boolean;
  constructor(message: string, { whole = false, refused = false, status, code, notServed = false, ...options }: { cause?: unknown; whole?: boolean; refused?: boolean; status?: number; code?: string; notServed?: boolean } = {}) {
    super(message, options);
    this.name = 'SyncOffline';
    this.whole = whole;
    this.refused = refused;
    this.status = status;
    this.code = code;
    this.notServed = notServed;
  }
}

export interface RemoteOptions {
  url: string;
  device: string;
  /** This device's sign-in at `url` (app-token.ts). A browser has a cookie in its place. */
  token?: string | null;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** What is said of the connection, the sign-in, the rate or the name the server was called by (421), and never of the op itself. */
const ABOUT_THE_REQUEST = new Set([401, 403, 407, 408, 421, 425, 429]);
/** `fetch` failed before there was a connection. */
const NO_CONNECTION = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

const NOT_A_STATE = "not a library server's state";

/** What the server answers, before it has looked at the request, to a device that is to be checked again or was never added. */
const SIGNED_OUT = ['sign_in', 'not_added'] as const;
/** Which of the two an answer is, or null for any other. Its body is still there to be read. */
export async function signedOut(res: Response): Promise<(typeof SIGNED_OUT)[number] | null> {
  if (res.status !== 401) return null;
  const body = await res.clone().json().catch(() => null) as { code?: unknown } | null; // another's 401 page
  return SIGNED_OUT.find((code) => code === body?.code) ?? null;
}
/** Nothing was done and nothing judged, so what the request carried waits for the sign-in as it does for a connection. The words name no file: a page sends them to the server's log, signed in or not. */
export async function unlessSignedOut(res: Response, method: string): Promise<Response> {
  const code = await signedOut(res);
  if (code) throw new SyncOffline(`${method}: 401 ${code}`, { whole: true, refused: true, status: 401, code });
  return res;
}

const filePath = (p: string) => `/v1/files/${p.split('/').map(encodeURIComponent).join('/')}`;

export function createRemote({ url, device, token, timeoutMs = 30_000, fetch: fetchFn = fetch }: RemoteOptions): Remote & {
  /** Throws SyncOffline where the library server gave no answer of its own; a job it does not know is a failed one. */
  job(id: string): Promise<JobAnswer>;
} {
  const base = url.replace(/\/+$/, '');

  async function call(method: string, route: string, init: { body?: Uint8Array; headers?: Record<string, string>; answers5xx?: boolean } = {}): Promise<Response> {
    let res: Response;
    try {
      res = await fetchFn(base + route, {
        method,
        headers: { 'X-Neo-Device': device, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...init.headers },
        body: init.body as BodyInit | undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw new SyncOffline(`${method} ${route}: ${(err as Error).message}`, { cause: err, refused: NO_CONNECTION.has((err as { cause?: { code?: string } }).cause?.code ?? '') });
    }
    await unlessSignedOut(res, method);
    if (res.status === 429) throw new SyncOffline(`${method} ${route}: 429, asked to wait`, { whole: true, refused: true, status: 429 });
    if (res.status >= 500 && !init.answers5xx) {
      const text = await res.text().catch(() => '');
      // the library is held as a whole while the server's git is stuck: no other file will do better
      let code: string | undefined;
      try { code = JSON.parse(text).code; } catch { /* not the library server's own answer */ }
      throw new SyncOffline(`${method} ${route}: ${res.status} ${text}`, { whole: text.includes('"rebase_in_progress"'), status: res.status, code });
    }
    return res;
  }

  async function json(res: Response): Promise<any> {
    try { return await res.json(); } catch (err) { throw new SyncOffline(`unreadable JSON from ${res.url}`, { cause: err }); }
  }

  async function refused(res: Response): Promise<Refused & { reason?: string; message?: string }> {
    const body = await json(res).catch(() => ({}));
    return {
      ok: false, status: res.status, code: String(body.code ?? 'unknown'),
      ...('version' in body ? { version: body.version } : {}),
      ...(typeof body.path === 'string' ? { path: body.path } : {}),
      ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
      ...(typeof body.message === 'string' ? { message: body.message } : {}),
    };
  }

  const ok = (res: Response) => res.status >= 200 && res.status < 300;

  return {
    url: base,
    async state() {
      const res = await call('GET', '/v1/state');
      if (!ok(res)) throw new SyncOffline(`GET /v1/state: ${res.status}`, { status: res.status });
      const body = await json(res);
      // taken for a state, it would say that the server lists nothing, and so serves everything
      if (typeof body?.epoch !== 'string' || !Number.isInteger(body.seq)) throw new SyncOffline(`GET /v1/state: ${NOT_A_STATE}`);
      const sync = body.history?.sync;
      const history = typeof sync?.state === 'string' ? { sync: { state: sync.state, at: typeof sync.at === 'string' ? sync.at : null, message: String(sync.message ?? '') } } : undefined;
      return { epoch: body.epoch, seq: body.seq, ...(history ? { history } : {}), ...('folders' in body ? { folders: body.folders } : {}) };
    },
    async changes(since, limit) {
      const res = await call('GET', `/v1/changes?since=${since}${limit === undefined ? '' : `&limit=${limit}`}`);
      if (!ok(res)) throw new SyncOffline(`GET /v1/changes: ${res.status}`, { status: res.status });
      const body = await json(res);
      return { epoch: String(body.epoch), seq: Number(body.seq), changes: body.changes, more: Boolean(body.more) };
    },
    async get(p) {
      const res = await call('GET', filePath(p));
      // only the library server's own word that the file is gone: a proxy's 404 page is no reason to delete it here
      if (!ok(res)) {
        const { code } = await refused(res);
        if (res.status === 404 && code === 'not_found') return null;
        throw new SyncOffline(`GET ${p}: ${res.status}`, { status: res.status, notServed: code === 'not_served' });
      }
      const version = (res.headers.get('etag') ?? '').replace(/^(W\/)?"|"$/g, ''); // a proxy that packs the answer weakens the tag
      const bytes = new Uint8Array(await res.arrayBuffer().catch((err) => { throw new SyncOffline(`GET ${p}: cut off`, { cause: err }); }));
      if (blobId(bytes) !== version) throw new SyncOffline(`GET ${p}: not the bytes of the version it names`);
      return { bytes, version };
    },
    async put(p, bytes, baseVersion, key) {
      const res = await call('PUT', filePath(p), {
        body: bytes,
        headers: { 'Content-Type': 'application/octet-stream', ...(key === undefined ? {} : { 'Idempotency-Key': key }), ...(baseVersion === null ? { 'If-None-Match': '*' } : { 'If-Match': `"${baseVersion}"` }) },
      });
      if (!ok(res)) return refused(res);
      const body = await json(res);
      if (typeof body?.seq === 'number' && body.version === null && body.merged === true) return { ok: true, version: null, seq: body.seq, merged: true };
      if (typeof body?.seq !== 'number' || typeof body.version !== 'string') throw new SyncOffline(`PUT ${p}: a ${res.status} that is not the library server's answer`);
      return { ok: true, version: body.version, seq: body.seq, ...(body.merged === true ? { merged: true } : {}) };
    },
    async op(channel, payload, key) {
      const res = await call('POST', `/v1/ops/${encodeURIComponent(channel)}`, {
        body: new TextEncoder().encode(JSON.stringify(payload ?? null)),
        answers5xx: true,
        headers: { 'Content-Type': 'application/json', ...(key === undefined ? {} : { 'Idempotency-Key': key }) },
      });
      if (!ok(res)) {
        const out = await refused(res);
        const verdict = out.code !== 'unknown' && out.message !== undefined && (out.code === 'not_served' || !ABOUT_THE_REQUEST.has(res.status));
        if (!verdict) throw new SyncOffline(`POST /v1/ops/${channel}: ${res.status}, not the library server's answer`, { status: res.status });
        return out;
      }
      const body = await json(res);
      return { ok: true, result: body.result ?? null, seq: Number(body.seq), ...(typeof body.job?.id === 'string' ? { job: body.job.id } : {}) };
    },
    async job(id) {
      const route = `/v1/ops/jobs/${encodeURIComponent(id)}`;
      const res = await call('GET', route);
      if (!ok(res)) {
        const { code, message } = await refused(res);
        if (code === 'unknown' || message === undefined || ABOUT_THE_REQUEST.has(res.status)) throw new SyncOffline(`GET ${route}: ${res.status}, not the library server's answer`, { status: res.status });
        return { state: 'failed', error: { message } };
      }
      const { state, result, error } = await json(res);
      return { state, result, error };
    },
    async remove(p, baseVersion) {
      const res = await call('DELETE', filePath(p), { headers: { 'If-Match': `"${baseVersion}"` } });
      if (!ok(res)) return refused(res);
      const body = await json(res);
      return { ok: true, seq: Number(body.seq) };
    },
  };
}

export type ServerCheck = { ok: true; server: string } | { ok: false; reason: 'bad_address' | 'unreachable' | 'not_hoard' | 'not_added' };

/** Whether a hoard API server answers at this address and lets this device in; the address to keep is its origin. */
export async function checkServer(url: unknown, device: string, { timeoutMs = 5000, token = null }: { timeoutMs?: number; token?: string | null } = {}): Promise<ServerCheck> {
  let parsed: URL;
  try { parsed = new URL(String(url)); } catch { return { ok: false, reason: 'bad_address' }; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { ok: false, reason: 'bad_address' };
  try {
    const state = await createRemote({ url: parsed.origin, device, token, timeoutMs }).state();
    if (!state.epoch) return { ok: false, reason: 'not_hoard' };
  } catch (err) {
    if (err instanceof SyncOffline && SIGNED_OUT.some((code) => code === err.code)) return { ok: false, reason: 'not_added' };
    return { ok: false, reason: err instanceof SyncOffline && (err.message.endsWith(NOT_A_STATE) || /unreadable JSON|: [1-4]\d\d$/.test(err.message)) ? 'not_hoard' : 'unreachable' };
  }
  return { ok: true, server: parsed.origin };
}
