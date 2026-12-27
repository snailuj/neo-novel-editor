// The reader of photos: claude finds how a picture is turned and where its pages are,
// then copies out one page at a time. What it has answered is saved as it arrives, so no
// question is paid for twice.
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { ask } from './claude.ts';
import { Failure } from './failure.ts';
import { cutPage, isLayout, shrink, upright, type Layout } from './pictures.ts';
import type { Context, Kept, Reader } from './reader.ts';
import { composePhoto } from './result.ts';
import { discard, shortId } from './store.ts';

export const PHOTO_SUFFIXES = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'heif'];

/** A layout, and the text of each page read so far. */
export interface Photo extends Layout { read: string[] }

const LAYOUT_PROMPT = `This is a photo of handwriting. Do not copy any of the writing out. Say how the photo must be turned, and where its pages are.
Answer with JSON and nothing else, in this shape:
{"turn": 90, "pages": [{"left": 0.02, "top": 0.05, "right": 0.49, "bottom": 0.95}]}
- turn: how far to turn the photo clockwise so that the writing is upright: 0, 90, 180 or 270.
- pages: one box for each written page, as the picture is after that turn, in reading order. left, top, right and bottom are fractions of the turned picture's width and height, from 0 to 1, measured from its top left corner. Leave out blank pages and anything that is not a written page.`;

const READ_PROMPT = `Copy out the handwriting in the photo, exactly as written.
- Every word, in reading order.
- Keep the writer's spelling, abbreviations, crossings-out you can still read, and mistakes. Do not correct or complete anything.
- A word you are not sure of: write your best guess followed by [?]. A word you cannot read: [illegible]. Mark every doubt; an unmarked wrong word is the worst mistake you can make.
- Words in a sketch or diagram: copy them, one label to a line, after the line "[diagram]".
- Words cut off at the edge belong to the neighbouring page: leave them out.
- Keep the writer's line breaks. Add nothing of your own: no title, summary or comment.
- If there is no writing at all, answer exactly: [no writing]`;

const WHOLE: Layout = { turn: 0, pages: [{ left: 0, top: 0, right: 1, bottom: 1 }] };
/** The layout in an answer, or null when there is none to go by. */
export function layoutIn(answer: string): Layout | null {
  let found: unknown;
  try {
    found = JSON.parse(/\{[\s\S]*\}/.exec(answer)?.[0] ?? 'null');
  } catch {
    // the parser's message quotes the answer, so the caller logs only that there was no layout
    return null;
  }
  if (!isLayout(found)) return null;
  const { turn, pages } = found;
  return { turn, pages: pages.map(({ left, top, right, bottom }) => ({ left, top, right, bottom })) };
}

/** A refusal is short, opens by excusing itself and speaks of the picture or the job; writing that does all three is not to be expected. */
const EXCUSE = /^\W*(i('|’| a)m (sorry|unable|not able)|i apologi[sz]e|i (can ?not|can('|’)t|won('|’)t|will not|am unable)|(sorry|unfortunately)\b)/i;
const THE_JOB = /\b(image|photo|photograph|picture|request|handwriting|transcri\w*)\b|\b(help|assist)( you)? with (that|this)\b/i;
const REFUSAL_LENGTH = 400;

/** The page an answer gives, its own line breaks kept. */
function pageIn(answer: string): string {
  const text = answer.replaceAll('\r\n', '\n').replace(/^\s*\n/, '').trimEnd();
  if (text === '') throw new Failure('Claude gave an empty answer.');
  if (text.length <= REFUSAL_LENGTH && EXCUSE.test(text) && THE_JOB.test(text)) throw new Failure('Claude would not read it.', 'the answer is a refusal');
  return text;
}

interface Job extends Kept {
  context: Context;
  /** The upright picture. */
  source: string;
}

async function question({ work, context }: Job, picture: string, prompt: string): Promise<string> {
  const { config, run } = context;
  const answer = await ask(config.claude!, config.claudeModel, { picture, prompt, cwd: work }, run);
  context.answered();
  return answer;
}

async function layOut(job: Job): Promise<Photo> {
  const { item, work, source, context: { config, run, log, save } } = job;
  const small = path.join(work, 'small.jpg');
  const started = Date.now();
  await shrink(config.ffmpeg, source, small, run);
  const layout = layoutIn(await question(job, small, LAYOUT_PROMPT));
  if (!layout) log('warn', 'photo.layout-unusable', { id: shortId(item.sha256) });
  item.photo = { ...(layout ?? WHOLE), read: [] };
  Object.assign(item, { tries: 0, waiting: null });
  await save();
  log('info', 'photo.laid-out', { id: shortId(item.sha256), turn: item.photo.turn, pages: item.photo.pages.length, ms: Date.now() - started });
  return item.photo;
}

async function readPage(job: Job, { turn, pages, read }: Photo): Promise<void> {
  const { item, work, source, context: { config, run, log, save } } = job;
  const index = read.length;
  const page = path.join(work, `page-${index}.jpg`);
  const started = Date.now();
  try {
    await cutPage(config.ffmpeg, source, turn, pages[index], page, run);
    read.push(pageIn(await question(job, page, READ_PROMPT)));
    Object.assign(item, { tries: 0, waiting: null });
    await save();
    log('info', 'page.done', { id: shortId(item.sha256), page: index + 1, of: pages.length, ms: Date.now() - started });
  } finally {
    await discard(page);
  }
}

export const photoReader: Reader = {
  suffixes: PHOTO_SUFFIXES,
  usable: (config) => config.claude !== null,
  asksClaude: true,
  async read(kept, context) {
    // every program run from here on stops at shutdown
    const stoppable: Context = { ...context, run: (command, args, options) => context.run(command, args, { ...options, signal: context.signal }) };
    const { item, name, original, work } = kept;
    if (!item.photo || item.photo.read.length < item.photo.pages.length) {
      await mkdir(work, { recursive: true });
      const job: Job = { ...kept, context: stoppable, source: path.join(work, 'upright.jpg') };
      await upright(stoppable.config.ffmpeg, original, item.ext, job.source, stoppable.run);
      const photo = item.photo ?? await layOut(job);
      while (photo.read.length < photo.pages.length) await readPage(job, photo);
    }
    return composePhoto({ name, modified: item.modified, pages: item.photo!.read });
  },
};
