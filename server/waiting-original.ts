// The kept original, streamed to the page: whole, or one range of bytes so that a player can seek.
import { open, type FileHandle } from 'node:fs/promises';
import { ApiError } from './errors.ts';
import type { Reply } from './http.ts';
import type { Recorded } from './waiting-store.ts';

interface Span { start: number; end: number }

/** The bytes a Range header asks for; null when it is not one range, and the whole is given. */
export function spanOf(header: string | undefined, size: number): Span | null | 'unsatisfiable' {
  const [, first = '', last = ''] = /^bytes=(\d*)-(\d*)$/.exec(header ?? '') ?? [];
  if (first === '' && last === '') return null;
  if (first === '') {
    const length = Math.min(Number(last), size);
    return length === 0 ? 'unsatisfiable' : { start: size - length, end: size - 1 };
  }
  const start = Number(first);
  const end = last === '' ? Infinity : Number(last);
  if (end < start) return null;
  return start < size ? { start, end: Math.min(end, size - 1) } : 'unsatisfiable';
}

/** `inline` under the dropped name, without what would end the header's value or name a folder. */
function disposition(name: string): string {
  const safe = name.toWellFormed().replace(/[\p{Cc}"\\/]/gu, '_');
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `inline; filename="${safe.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encoded}`;
}

async function opened(file: string): Promise<FileHandle> {
  try {
    return await open(file, 'r');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    throw new ApiError('not_found', 404, 'the original is not in the store');
  }
}

export async function originalReply({ original, name, type }: Recorded, range: string | undefined): Promise<Reply> {
  const handle = await opened(original);
  let streamed = false;
  try {
    const { size } = await handle.stat();
    const span = spanOf(range, size);
    if (span === 'unsatisfiable') {
      const json = { code: 'range_not_satisfiable', message: `the original has ${size} bytes` };
      return { status: 416, json, headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${size}` } };
    }
    const { start, end } = span ?? { start: 0, end: size - 1 };
    const headers: Record<string, string> = {
      'Content-Type': type, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff', 'Content-Disposition': disposition(name),
      ...(span ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    };
    const status = span ? 206 : 200;
    if (size === 0) return { status, bytes: Buffer.alloc(0), headers };
    streamed = true;
    // the stream closes the handle when it ends or is destroyed
    return { status, stream: handle.createReadStream({ start, end }), headers };
  } finally {
    if (!streamed) await handle.close();
  }
}
