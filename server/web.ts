// The phone page: the files of the built folder (`npm run web`), indexed once when the server
// starts. A request is answered only from that index, so a request path never becomes a path
// on disk. A rebuild therefore needs a restart.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { IncomingHttpHeaders } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { ApiError } from './errors.ts';
import type { Reply } from './http.ts';
import type { Log } from './log.ts';

export interface Web {
  /** Answers a request for anything outside `/v1`, or throws the ApiError that says why not. */
  answer(method: string, pathname: string, headers: IncomingHttpHeaders): Promise<Reply>;
  /** Whether the path names a file of the page, or a page still to be built. */
  has(pathname: string): boolean;
}

/** `zipped` is made on the first request that takes it, so the dictionaries do not slow the start. */
interface Entry { file: string; type: string; tag: string; zips: boolean; policy?: string; zipped?: Promise<Buffer> }

const compress = promisify(gzip);
/** Types that are text end in `charset=utf-8`; the rest are packed already or not worth it. */
const worthZipping = (type: string, size: number) => type.endsWith('charset=utf-8') && size > 1024;

/** `no-cache`: the phone asks about every file each time, and the ETag makes asking cheap. */
const ALWAYS = { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

const PAGES: Record<string, string> = { '/': '/index.html', '/capture': '/capture.html', '/waiting': '/waiting.html' };

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.aff': 'text/plain; charset=utf-8', '.dic': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
};

/** A comment or a script element, whichever starts first, so neither is read inside the other. */
const COMMENT_OR_SCRIPT = /<!--[\s\S]*?-->|<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;

/**
 * The Content-Security-Policy of a page: its own files, and the inline scripts it was built
 * with, each by hash. The browser hashes a script with its line ends made `\n`.
 * `wasm-unsafe-eval` is for the spellchecker; inline styles are the editor's own. `plays`:
 * the tray page plays a recording the server holds.
 */
function policyOf(html: string, plays: boolean): string {
  const hashes = [...html.matchAll(COMMENT_OR_SCRIPT)]
    .filter(([, attributes]) => attributes !== undefined && !/(^|\s)src\s*=/i.test(attributes))
    .map(([, , script]) => `'sha256-${createHash('sha256').update(script.replace(/\r\n?/g, '\n')).digest('base64')}'`);
  return [
    "default-src 'none'", ["script-src 'self' 'wasm-unsafe-eval'", ...hashes].join(' '), "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:", ...(plays ? ["media-src 'self'"] : []), "font-src 'self' data:", "connect-src 'self'", "worker-src 'self' blob:", 'frame-src blob: data:', "manifest-src 'self'",
    "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; ');
}

/** Every plain file under `folder` by its URL path. A symlink is left out, so none leads outside. */
async function indexFolder(folder: string): Promise<Map<string, Entry>> {
  const index = new Map<string, Entry>();
  const found = await readdir(folder, { recursive: true, withFileTypes: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return []; // not built yet, which openWeb reports
    throw e;
  });
  for (const item of found) {
    if (!item.isFile()) continue;
    const file = path.join(item.parentPath, item.name);
    const url = `/${path.relative(folder, file).split(path.sep).join('/')}`;
    const type = TYPES[path.extname(item.name).toLowerCase()] ?? 'application/octet-stream';
    const bytes = await readFile(file);
    const policy = type.startsWith('text/html') ? policyOf(bytes.toString('utf8'), url === PAGES['/waiting']) : undefined;
    index.set(url, { file, type, policy, tag: createHash('sha1').update(bytes).digest('hex'), zips: worthZipping(type, bytes.length) });
  }
  return index;
}

/** The index key a request path names; a path that is not valid percent-encoding names none. */
function keyOf(pathname: string): string | undefined {
  if (Object.hasOwn(PAGES, pathname)) return PAGES[pathname];
  try {
    return decodeURIComponent(pathname);
  } catch {
    return undefined; // answered as not found
  }
}

/** Whether If-None-Match names this ETag. A weakened `W/` tag still names it. */
function holds(header: string | undefined, etag: string): boolean {
  return (header ?? '').split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);
}

function takesGzip(header: string | string[] | undefined): boolean {
  const offer = String(header ?? '').toLowerCase().split(',').map((part) => part.trim().split(/\s*;\s*/)).find(([name]) => name === 'gzip');
  return offer !== undefined && !/^q=0(\.0*)?$/.test(offer[1] ?? '');
}

/** The gzipped file, kept for the next request. A failure is passed on and not kept. */
function zippedBytes(entry: Entry): Promise<Buffer> {
  entry.zipped ??= readFile(entry.file).then((bytes) => compress(bytes)).catch((e: unknown) => {
    entry.zipped = undefined;
    throw e;
  });
  return entry.zipped;
}

async function fileReply(entry: Entry, headers: IncomingHttpHeaders): Promise<Reply> {
  const zip = entry.zips && takesGzip(headers['accept-encoding']);
  // the two forms are different bytes, so each has an ETag of its own
  const etag = `"${entry.tag}${zip ? '-gz' : ''}"`;
  const out: Record<string, string> = { ...ALWAYS, 'Content-Type': entry.type, ETag: etag };
  if (entry.zips) out.Vary = 'Accept-Encoding';
  if (entry.policy) out['Content-Security-Policy'] = entry.policy;
  if (holds(headers['if-none-match'], etag)) return { status: 304, headers: out };
  if (!zip) return { status: 200, bytes: await readFile(entry.file), headers: out };
  return { status: 200, bytes: await zippedBytes(entry), headers: { ...out, 'Content-Encoding': 'gzip' } };
}

export async function openWeb(folder: string, log: Log): Promise<Web> {
  const index = await indexFolder(folder);
  const built = index.has('/index.html');
  if (!built) log('warn', 'web.not_built', { folder, hint: 'run `npm run web`, then restart the server' });
  else log('info', 'web.ready', { folder, files: index.size });
  const found = (pathname: string) => (built ? index.get(keyOf(pathname) ?? '') : undefined);
  const has = (pathname: string) => found(pathname) !== undefined || (!built && Object.hasOwn(PAGES, pathname));
  return {
    has,
    async answer(method, pathname, headers) {
      const entry = found(pathname);
      if (!has(pathname)) throw new ApiError('not_found', 404, `no route ${method} ${pathname}`);
      if (method !== 'GET' && method !== 'HEAD') throw new ApiError('method_not_allowed', 405, 'method not allowed for this route');
      if (!entry) throw new ApiError('web_not_built', 503, 'the web page is not built: run `npm run web`, then restart the server');
      return fileReply(entry, headers);
    },
  };
}
