// The reader of photos: claude finds how a picture is turned, and on the turned picture
// where its pages are, then copies out one page at a time. What it has
// answered is saved as it arrives, so no question is paid for twice.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { ask, Unavailable } from './claude.ts';
import { ProgramError } from './exec.ts';
import { Failure, LastFailure, logText, TRIES } from './failure.ts';
import { cutPage, fourTurns, isPages, isTurn, SHEET, shrink, upright, type Box, type Layout, type Turn } from './pictures.ts';
import type { Answered, Context, Kept, Reader } from './reader.ts';
import { BLANK, composePhoto } from './result.ts';
import { discard, shortId } from './store.ts';

export const PHOTO_SUFFIXES = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'];

/** A layout, and the text of each page read so far. */
export interface Photo extends Layout {
  read: string[];
  /**
   * How many answers about the turn there have been while it is not settled. After an odd one the turn has
   * been found and is to be checked; after an even one it is to be found again. No page is read until this is gone.
   */
  looks?: number;
  /** Which of those pages were kept though claude did not mark them off, counted from 0. */
  doubtful?: number[];
  /** How many answers for the next page were not marked off. */
  unmarked?: number;
}

const SHEET_PROMPT = `The same photo of handwriting is shown four times, each turned differently. In exactly one of them the writing is upright, so that it reads from left to right with the tops of the letters up. Do not copy any of the writing out. Answer with JSON and nothing else: {"upright": "top left"}, naming top left, top right, bottom left or bottom right.`;

const LAYOUT_PROMPT = `This is a photo of handwriting. Do not copy any of the writing out. Say how the photo must be turned, and where its pages are.
Answer with JSON and nothing else, in this shape:
{"turn": 90, "pages": [{"left": 0.02, "top": 0.05, "right": 0.49, "bottom": 0.95}]}
- turn: how far to turn the photo clockwise so that the writing is upright: 0, 90, 180 or 270.
- pages: one box for each written page, as the picture is after that turn, in reading order. left, top, right and bottom are fractions of the turned picture's width and height, from 0 to 1, measured from its top left corner. Leave out blank pages and anything that is not a written page.`;

const READ_PROMPT = `Copy out the handwriting in the photo, exactly as written. Put the copy between a line <page> and a line </page>, like this:
<page>
the writing
</page>
- Every word, in reading order.
- Keep the writer's spelling, abbreviations, crossings-out you can still read, and mistakes. Do not correct or complete anything.
- A word you are not sure of: write your best guess followed by [?]. A word you cannot read: [illegible]. Mark every doubt; an unmarked wrong word is the worst mistake you can make.
- Words in a sketch or diagram: copy them, one label to a line, after the line "[diagram]".
- Words cut off at the edge belong to the neighbouring page: leave them out.
- Keep the writer's line breaks. Add nothing of your own: no title, summary or comment.
- If there is no writing at all, put exactly [no writing] between those two lines.
- If you cannot copy the page out, answer exactly [cannot read] and nothing else.`;

const WHOLE: Layout = { turn: 0, pages: [{ left: 0, top: 0, right: 1, bottom: 1 }] };
/** Twice found and twice checked. */
const MOST_LOOKS = 4;
const UNSURE = 'Claude could not tell which way up the photo is. Turn it upright and send it again.';

interface Found {
  /** How much further it must be turned, or null when the answer does not say. */
  turn: Turn | null;
  /** Null when there is none to go by. */
  pages: Box[] | null;
}

/** What an answer says of the turn and of the pages. Each stands without the other: a doubt about the turn counts though the boxes are no good. */
export function layoutIn(answer: string): Found {
  let found: Partial<Layout> | null = null;
  try {
    found = JSON.parse(/\{[\s\S]*\}/.exec(answer)?.[0] ?? 'null') as Partial<Layout> | null;
  } catch {
    // the parser's message quotes the answer, so the caller logs only that there was no layout
  }
  const { turn, pages } = found ?? {};
  return {
    turn: isTurn(turn) ? turn : null,
    pages: isPages(pages) ? pages.map(({ left, top, right, bottom }) => ({ left, top, right, bottom })) : null,
  };
}

/** The lines between the first `<page>` and the last `</page>`, since the writing itself may hold either; or null. */
function betweenMarkers(answer: string): string | null {
  const lines = answer.split('\n');
  const marks = lines.map((line) => line.trim());
  const [from, to] = [marks.indexOf('<page>'), marks.lastIndexOf('</page>')];
  return from !== -1 && from < to ? lines.slice(from + 1, to).join('\n') : null;
}

/** What an answer gives as the page, its own line breaks kept, and whether it was marked off as asked. */
function pageIn(answer: string): { text: string; marked: boolean } {
  const whole = answer.replaceAll('\r\n', '\n');
  const inside = betweenMarkers(whole);
  const text = (inside ?? whole).replace(/^\s*\n/, '').trimEnd();
  if (text.trim() === '') throw new Failure('Claude gave an empty answer.');
  if (text.trim() === '[cannot read]') throw new Failure('Claude answered that it cannot read it.');
  return { text, marked: inside !== null || text.trim() === BLANK };
}

interface Job extends Kept {
  context: Context;
  /** The upright picture. */
  source: string;
}

/** The most questions for one step, over restarts too, whatever became of the answers. */
const MOST_ASKED = 5;

/** Whether nothing can have been paid for a question that ended like this. */
const isUnpaid = (e: unknown) => (e instanceof Unavailable && !e.paid) || (e instanceof ProgramError && e.fault === 'missing');

/** One question, counted in the record before it is asked: each may be charged for, whether or not its answer is ever saved. */
async function question({ item, work, context }: Job, picture: string, prompt: string): Promise<string> {
  const { config, run, log, save } = context;
  const before = item.asked ?? 0;
  if (before >= MOST_ASKED) throw new LastFailure(`Claude was asked about the same part of it ${before} times, and no answer could be kept.`, before);
  item.asked = before + 1;
  try {
    await save();
  } catch (e) {
    item.asked = before;
    throw new Unavailable('store', `the record could not be saved: ${logText(e)}`);
  }
  try {
    return await ask(config.claude!, config.claudeModel, { picture, prompt, cwd: work, heard: context.answered }, run);
  } catch (e) {
    if (isUnpaid(e)) {
      item.asked = before;
      // left as it was, the count is one too high, which only ends the asking sooner
      await save().catch((fault: unknown) => log('warn', 'question.still-counted', { id: shortId(item.sha256), error: logText(fault) }));
    }
    throw e;
  }
}

/** The next step starts with nothing counted against it. */
const answered = (photo: Photo): Answered => ({ photo, asked: 0, tries: 0, waiting: null });

const CORNERS = ['top left', 'top right', 'bottom left', 'bottom right'];

/** The turn a sheet's answer gives, or null when it names no one corner. */
function turnIn(answer: string): Turn | null {
  const named = CORNERS.flatMap((corner, i) => (answer.toLowerCase().includes(corner) ? [SHEET[i]] : []));
  return named.length === 1 ? named[0] : null;
}

/**
 * Finds the turn. Asked for it as a number, claude now and then gives a wrong one and then makes up much of
 * the text. Shown all four turns side by side it was right each of 32 times.
 */
async function findTurn(job: Job, looks: number): Promise<Photo> {
  const { item, work, source, context: { config, run, log, bank } } = job;
  const sheet = path.join(work, 'sheet.jpg');
  const started = Date.now();
  await fourTurns(config.ffmpeg, source, sheet, run);
  const turn = turnIn(await question(job, sheet, SHEET_PROMPT));
  if (turn === null) {
    log('warn', 'photo.turn-unusable', { id: shortId(item.sha256) });
    if (looks + 2 >= MOST_LOOKS) throw new LastFailure(UNSURE, TRIES);
  }
  // with no turn there is nothing to check, so it is found again
  const photo: Photo = { ...WHOLE, turn: turn ?? 0, read: [], looks: looks + (turn === null ? 2 : 1) };
  await bank(answered(photo));
  if (turn !== null) log('info', 'photo.turned', { id: shortId(item.sha256), turn: photo.turn, ms: Date.now() - started });
  return photo;
}

/** Finds the pages on the turned picture, which must be called upright too, or the turn is found afresh. */
async function layOut(job: Job, { turn, looks = 0 }: Photo): Promise<Photo> {
  const { item, work, source, context: { config, run, log, bank } } = job;
  const small = path.join(work, 'small.jpg');
  const started = Date.now();
  await shrink(config.ffmpeg, source, turn, small, run);
  const found = layoutIn(await question(job, small, LAYOUT_PROMPT));
  if (found.turn === null || !found.pages) log('warn', 'photo.layout-unusable', { id: shortId(item.sha256) });
  // an answer that says nothing of the turn leaves it as the sheet gave it, and its boxes may be of a picture turned otherwise
  const more = found.turn ?? 0;
  const pages = (found.turn === null ? null : found.pages) ?? WHOLE.pages;
  if (more !== 0) {
    log('warn', 'photo.turn-doubted', { id: shortId(item.sha256), turn, more });
    if (looks + 1 >= MOST_LOOKS) throw new LastFailure(UNSURE, TRIES);
  }
  const photo: Photo = { turn, pages, read: [], ...(more === 0 ? {} : { looks: looks + 1 }) };
  await bank(answered(photo));
  if (more === 0) log('info', 'photo.laid-out', { id: shortId(item.sha256), turn, pages: pages.length, ms: Date.now() - started });
  return photo;
}

/** The next step towards pages that can be read. */
const settle = (job: Job, photo: Photo | null) => (photo && photo.looks! % 2 === 1 ? layOut(job, photo) : findTurn(job, photo?.looks ?? 0));

async function readPage(job: Job, photo: Photo): Promise<Photo> {
  const { turn, pages, read } = photo;
  const { item, work, source, context: { config, run, log, bank } } = job;
  const index = read.length;
  const page = path.join(work, `page-${index}.jpg`);
  const started = Date.now();
  try {
    await cutPage(config.ffmpeg, source, turn, pages[index], page, run);
    const { text, marked } = pageIn(await question(job, page, READ_PROMPT));
    const unmarked = marked ? 0 : (photo.unmarked ?? 0) + 1;
    if (unmarked > 0 && unmarked < TRIES) {
      // saved with the failed try
      item.photo = { ...photo, unmarked };
      throw new Failure('Claude did not mark where the page begins and ends.');
    }
    const next: Photo = { ...photo, unmarked: 0, read: [...read, text], doubtful: [...photo.doubtful ?? [], ...(marked ? [] : [index])] };
    await bank(answered(next));
    log('info', 'page.done', { id: shortId(item.sha256), page: index + 1, of: pages.length, ms: Date.now() - started });
    return next;
  } finally {
    await discard(page);
  }
}

export const photoReader: Reader = {
  suffixes: PHOTO_SUFFIXES,
  usable: (config) => config.claude !== null,
  asksClaude: ({ photo }) => !photo || photo.read.length < photo.pages.length,
  async read(kept, context) {
    // every program run from here on stops at shutdown
    const stoppable: Context = { ...context, run: (command, args, options) => context.run(command, args, { ...options, signal: context.signal }) };
    const { item, name, original, work } = kept;
    if (photoReader.asksClaude!(item)) {
      await mkdir(work, { recursive: true });
      const job: Job = { ...kept, context: stoppable, source: path.join(work, 'upright.jpg') };
      await upright(stoppable.config.ffmpeg, original, item.ext, job.source, stoppable.run);
      let photo = item.photo;
      while (!photo || photo.looks !== undefined) photo = await settle(job, photo);
      while (photo.read.length < photo.pages.length) photo = await readPage(job, photo);
    }
    return composePhoto({ name, modified: item.modified, pages: item.photo!.read, doubtful: item.photo!.doubtful });
  },
};
