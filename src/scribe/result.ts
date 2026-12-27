// The text a person reads, and the writing of it beside the recording without ever
// overwriting a file.
import { lstat, open, readFile, unlink, type FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { whileLocked } from '../../server/durable.ts';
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

/** `doubtful`: which pages, counted from 0, may hold something claude said instead of what is written. */
export interface PhotoTranscript { name: string; modified: number; pages: readonly string[]; doubtful?: readonly number[] }

/** What claude is asked to answer for a page with nothing written on it. */
export const BLANK = '[no writing]';

export function composePhoto({ name, modified, pages, doubtful = [] }: PhotoTranscript): string {
  const blank = (page: number) => (pages.length === 1 ? 'There is no writing in this photo.' : `There is no writing on page ${page}.`);
  const doubt = (page: number) => `Claude did not mark where ${pages.length === 1 ? 'the page begins and ends, so its' : `page ${page} begins and ends, so that`} text may not be a copy of it.`;
  const marked = (mark: RegExp) => pages.join('\n').match(mark)?.length ?? 0;
  return [
    pages.map((text, i) => (text.trim() === BLANK ? blank(i + 1) : text)).join('\n\n'),
    '',
    '---',
    '',
    `Photo: ${name}`,
    `Date: ${day(modified)}`,
    'Claude read this; nobody has checked it. A word it was unsure of is followed by [?]. A word it could not read is [illegible].',
    ...doubtful.map((i) => doubt(i + 1)),
    `Marked [?]: ${marked(/\[\?\]/g)}. Marked [illegible]: ${marked(/\[illegible\]/gi)}.`,
    '',
  ].join('\n');
}

/** A file scribe writes beside a recording. */
export interface Output {
  file: string;
  /** False while the file may be half made. */
  written: boolean;
  /** Which file on the disk scribe made under that name, once it has; another file there is someone else's. */
  made: string | null;
}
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

/** Holds for one file from its making to its end, though the disk may give its number to a later one. */
async function identityOf(handle: FileHandle): Promise<string> {
  const { ino, birthtimeNs } = await handle.stat({ bigint: true });
  return `${ino}:${birthtimeNs}`;
}

/** False when there is a file of that name. `made` hears which file it is before anything is in it. */
async function create(file: string, bytes: Buffer, made: (identity: string) => Promise<void>): Promise<boolean> {
  let handle: FileHandle;
  try {
    handle = await open(file, 'wx');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
  try {
    await made(await identityOf(handle));
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  return true;
}

/**
 * Picks up a write that a crash cut short. Only the very file scribe made is added to, and
 * only while it holds the start of these bytes; false means it is, or may be, someone else's.
 */
async function finish(file: string, bytes: Buffer, made: string | null): Promise<boolean> {
  if (!(await lstat(file)).isFile()) return false;
  const there = await readFile(file);
  if (there.equals(bytes)) return true;
  if (made === null || !bytes.subarray(0, there.length).equals(there)) return false;
  const handle = await open(file, 'r+');
  try {
    if (await identityOf(handle) !== made) return false;
    // a disk with little room can take a part of a write and call that no error
    let at = there.length;
    let took = 1;
    while (at < bytes.length && took > 0) {
      took = (await handle.write(bytes, at, bytes.length - at, at)).bytesWritten;
      at += took;
    }
    await handle.sync();
    if ((await handle.stat()).size !== bytes.length) throw new Error('the file could not be written whole');
  } finally {
    await handle.close();
  }
  return true;
}

/** What a file beside a recording is called after. */
export interface Title { name: string; mark: '' | '.failed' | '.waiting'; id: string }

/** The most bytes a file name may have on Linux. Windows counts letters, which are never more. */
const LONGEST = 255;

/** `<name>.txt`, with ` (n)` from the second on. A name with no room for that is cut, and the id then tells it apart. */
function fileFor({ name, mark, id }: Title, n: number): string {
  const ending = `${mark}${n === 1 ? '' : ` (${n})`}.txt`;
  if (Buffer.byteLength(name + ending) <= LONGEST) return name + ending;
  let room = LONGEST - Buffer.byteLength(`~${id}${ending}`);
  let start = '';
  for (const letter of name) {
    room -= Buffer.byteLength(letter);
    if (room < 0) break;
    start += letter;
  }
  return `${start}~${id}${ending}`;
}

/**
 * Writes `<name>.txt`, or the first free `<name> (n).txt`. The name is remembered before
 * the file is made, so that a restart neither writes it twice nor, once it is written,
 * brings back a file the person has deleted.
 */
export async function writeBeside(dir: string, title: Title, content: string, sofar: Output | null, remember: Remember): Promise<void> {
  if (sofar?.written) return;
  const bytes = Buffer.from(content);
  const make = async (file: string) => {
    let made: string | null = null;
    await remember({ file, written: false, made });
    const created = await create(path.join(dir, file), bytes, (identity) => {
      made = identity;
      return remember({ file, written: false, made });
    });
    if (created) await remember({ file, written: true, made });
    return created;
  };
  if (sofar) {
    if (!await exists(path.join(dir, sofar.file))) {
      if (await make(sofar.file)) return;
    } else if (await finish(path.join(dir, sofar.file), bytes, sofar.made)) {
      await remember({ ...sofar, written: true });
      return;
    }
  }
  for (let n = 1; n <= 1000; n += 1) {
    const file = fileFor(title, n);
    if (!await exists(path.join(dir, file)) && await make(file)) return;
  }
  throw new Error('no free name for the file after 1000 tries');
}

/**
 * The one removal of anything outside the store: a file scribe wrote, and only while every
 * byte of it is still what was written. False means it has been changed and stays.
 */
export async function removeOwn(file: string, body: string): Promise<boolean> {
  try {
    if (!(await lstat(file)).isFile() || !(await readFile(file)).equals(Buffer.from(body))) return false;
    // a scanner on Windows can hold a file that was just read
    await whileLocked(() => unlink(file));
  } catch (e) {
    // the person has removed it already
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  return true;
}
