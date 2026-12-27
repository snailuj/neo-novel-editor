// What the person did with each item, one file apiece in the server's state folder, since
// the scribe store is never written.
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { shortId } from '../src/scribe/store.ts';
import { makeSyncDir, writeFileDurable, type WriteDurable } from './durable.ts';
import { ApiError } from './errors.ts';
import type { Log } from './log.ts';

/**
 * A Keep that has begun: the page it is writing, the name and number it has come to, and the `wordsKey` of what it was sent.
 * A mark made before that was saved has none, and then no words are taken for its own.
 */
export interface Attempt { name: string; n: number; html: string; words?: string }

export interface Mark {
  aside: boolean;
  /** Saved before the page is written, so that a Keep cut off is finished with the very same page. */
  keeping: Attempt | null;
  /** `words` is the `wordsKey` of what the page was made from. */
  kept: { path: string; at: number; words?: string } | null;
}

const UNMARKED: Mark = { aside: false, keeping: null, kept: null };

function isMark(value: unknown): value is Mark {
  const v = value as Mark | null;
  if (typeof v !== 'object' || v === null || typeof v.aside !== 'boolean') return false;
  const { keeping, kept } = v;
  return (keeping === null || (typeof keeping?.name === 'string' && Number.isInteger(keeping.n) && typeof keeping.html === 'string'))
    && (kept === null || (typeof kept?.path === 'string' && typeof kept.at === 'number'));
}

export interface Marks {
  /** `id` must be a sha256. Throws on a mark that is there and cannot be read. */
  get(id: string): Promise<Mark>;
  set(id: string, mark: Mark): Promise<void>;
}

export function openMarks(state: string, log: Log, writeFile?: WriteDurable): Marks {
  const dir = path.join(state, 'waiting');
  const fileFor = (id: string) => path.join(dir, `${id}.json`);
  const sync = makeSyncDir(log);
  const write = writeFile ?? ((file, bytes) => writeFileDurable(file, bytes, sync));

  return {
    async get(id) {
      let text: string;
      try {
        text = await readFile(fileFor(id), 'utf8');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') return UNMARKED;
        throw e;
      }
      try {
        const mark: unknown = JSON.parse(text);
        if (isMark(mark)) return mark;
      } catch {
        // the parser's message quotes the page being kept, so it is not passed on
      }
      // to carry on as though unmarked could make a second page
      log('error', 'waiting.mark_unreadable', { id: shortId(id), file: fileFor(id) });
      throw new ApiError('unreadable', 422, 'what was done with this item cannot be read');
    },

    async set(id, mark) {
      await mkdir(dir, { recursive: true });
      await write(fileFor(id), `${JSON.stringify(mark)}\n`);
    },
  };
}
