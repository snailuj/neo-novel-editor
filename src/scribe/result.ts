// The text a person reads, and the writing of it beside the recording without ever
// overwriting a file.
import { lstat, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Damage, Span } from './audio.ts';
import { quietStretches, stuckRuns } from './gaps.ts';
import type { Segment } from './whisper.ts';

const PAUSE = 2000;
const LONG = 1200;
const SENTENCE_END = /[.!?…。！？]["'”’)\]」』]*$/;

export function paragraphs(segments: readonly Segment[]): string[] {
  const done: string[] = [];
  let current = '';
  let heard = 0;
  for (const { from, to, text } of segments) {
    if (text === '[BLANK_AUDIO]') continue;
    if (current && (from - heard >= PAUSE || (current.length >= LONG && SENTENCE_END.test(current)))) {
      done.push(current);
      current = '';
    }
    current = current ? `${current} ${text}` : text;
    heard = to;
  }
  if (current) done.push(current);
  return done;
}

export function clock(ms: number): string {
  const total = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, '0');
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor(total / 60) % 60;
  return hours ? `${hours}:${two(minutes)}:${two(total % 60)}` : `${minutes}:${two(total % 60)}`;
}

/** The day in the computer's own time zone. */
function day(ms: number): string {
  const date = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function listed(title: string, spans: readonly Span[]): string[] {
  return spans.length ? ['', title, ...spans.map(({ from, to }) => `- ${clock(from)} to ${clock(to)}`)] : [];
}

export interface Transcript { name: string; length: number; damage?: Damage | null; modified: number; segments: readonly Segment[] }

function damageLine(length: number, { stated }: Damage): string {
  const read = clock(length);
  const known = stated !== null && stated > length && clock(stated) !== read;
  return `The recording is damaged. ${known ? `Only ${read} of its ${clock(stated)}` : `${read} of it`} could be read, so words may be missing.`;
}

export function compose({ name, length, damage, modified, segments }: Transcript): string {
  const body = paragraphs(segments);
  return [
    ...(body.length ? [body.join('\n\n'), ''] : []),
    '---',
    '',
    `Recording: ${name}`,
    `Length: ${clock(length)}`,
    `Date: ${day(modified)}`,
    ...(damage ? [damageLine(length, damage)] : []),
    'Whisper wrote this; nobody has checked it.',
    ...listed('Nothing was heard in these stretches:', quietStretches(segments, length)),
    ...listed('Whisper may have got stuck here:', stuckRuns(segments)),
    '',
  ].join('\n');
}

/** A file scribe writes beside a recording. `written` is false while the file may be half made. */
export interface Output { file: string; written: boolean }
export type Remember = (output: Output) => Promise<void>;

/** True also for a link that leads nowhere. */
export async function exists(file: string): Promise<boolean> {
  try {
    await lstat(file);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw e;
  }
}

async function put(file: string, flag: 'wx' | 'a', bytes: Buffer): Promise<boolean> {
  let handle;
  try {
    handle = await open(file, flag);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return true;
}

/**
 * Picks up a write that a crash cut short. Only a file that holds the start of these very
 * bytes is added to, so nothing in it changes; false means it is someone else's.
 */
async function finish(file: string, bytes: Buffer): Promise<boolean> {
  let there: Buffer;
  try {
    there = await readFile(file);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return put(file, 'wx', bytes);
    throw e;
  }
  if (!bytes.subarray(0, there.length).equals(there)) return false;
  return there.length === bytes.length || put(file, 'a', bytes.subarray(there.length));
}

/**
 * Writes `<stem>.txt`, or the first free `<stem> (n).txt`. The name is remembered before
 * the file is made, so that a restart neither writes it twice nor, once it is written,
 * brings back a file the person has deleted.
 */
export async function writeBeside(dir: string, stem: string, content: string, sofar: Output | null, remember: Remember): Promise<void> {
  if (sofar?.written) return;
  const bytes = Buffer.from(content);
  if (sofar && await finish(path.join(dir, sofar.file), bytes)) {
    await remember({ file: sofar.file, written: true });
    return;
  }
  for (let n = 1; n <= 1000; n += 1) {
    const file = n === 1 ? `${stem}.txt` : `${stem} (${n}).txt`;
    if (await exists(path.join(dir, file))) continue;
    await remember({ file, written: false });
    if (await put(path.join(dir, file), 'wx', bytes)) {
      await remember({ file, written: true });
      return;
    }
  }
  throw new Error(`no free name for ${stem}.txt after 1000 tries`);
}
