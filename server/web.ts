// The phone page: the files of the built folder (`npm run web`), indexed once when the server
// starts. A request is answered only from that index, so a request path never becomes a path
// on disk. A rebuild therefore needs a restart.
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import type { IncomingHttpHeaders } from 'node:http';
import path from 'node:path';
import { ApiError } from './errors.ts';
import type { Reply } from './http.ts';
import type { Log } from './log.ts';

export interface Web {
  /** Answers a request for anything outside `/v1`, or throws the ApiError that says why not. */
  answer(method: string, pathname: string, headers: IncomingHttpHeaders): Promise<Reply>;
}

interface Entry { file: string; type: string; tag: string }

/** `no-cache`: the phone asks about every file each time, and the ETag makes asking cheap. */
const ALWAYS = { 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

const PAGES: Record<string, string> = { '/': '/index.html', '/capture': '/capture.html' };

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.map': 'application/json; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.aff': 'text/plain; charset=utf-8', '.dic': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm',
};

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
    const tag = createHash('sha1').update(await readFile(file)).digest('hex');
    index.set(url, { file, type: TYPES[path.extname(item.name).toLowerCase()] ?? 'application/octet-stream', tag });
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

async function fileReply(entry: Entry, headers: IncomingHttpHeaders): Promise<Reply> {
  const etag = `"${entry.tag}"`;
  const out: Record<string, string> = { ...ALWAYS, 'Content-Type': entry.type, ETag: etag };
  if (holds(headers['if-none-match'], etag)) return { status: 304, headers: out };
  return { status: 200, bytes: await readFile(entry.file), headers: out };
}

export async function openWeb(folder: string, log: Log): Promise<Web> {
  const index = await indexFolder(folder);
  const built = index.has('/index.html');
  if (!built) log('warn', 'web.not_built', { folder, hint: 'run `npm run web`, then restart the server' });
  else log('info', 'web.ready', { folder, files: index.size });
  return {
    async answer(method, pathname, headers) {
      const entry = built ? index.get(keyOf(pathname) ?? '') : undefined;
      const unbuilt = !built && Object.hasOwn(PAGES, pathname);
      if (!entry && !unbuilt) throw new ApiError('not_found', 404, `no route ${method} ${pathname}`);
      if (method !== 'GET' && method !== 'HEAD') throw new ApiError('method_not_allowed', 405, 'method not allowed for this route');
      if (!entry) throw new ApiError('web_not_built', 503, 'the web page is not built: run `npm run web`, then restart the server');
      return fileReply(entry, headers);
    },
  };
}
