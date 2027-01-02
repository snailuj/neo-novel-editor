// What a print job asks for, checked, and how each kind is made in the computer's browser.
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { interiorFacts, kdpTakes, setCover, setInterior, type Lay, type Paperback, type Say } from '../../src/print/kdp.ts';
import { exactPageBox, LAYOUT, manuscriptSize, numberContents, pagedLibrary, pagedSetup, readingSetup, SCRIPT_SETUP, type Paper, type Setup } from '../../src/print/layout.ts';
import { ApiError } from '../errors.ts';
import type { Log } from '../log.ts';
import type { Browser } from './browser.ts';
import { openPage } from './page.ts';

export type PrintJob =
  | { kind: 'reading'; html: string; paper: Paper }
  | { kind: 'script'; html: string }
  | { kind: 'manuscript'; html: string; paper: Paper }
  | ({ kind: 'paperback'; locale: string } & Paperback);

/** `files` by the name each is fetched under; `facts` are told with the job. */
export interface Made { files: Record<string, Buffer>; facts: Record<string, unknown> }

const bad = (what: string) => new ApiError('bad_json', 400, `a print job's ${what}`);

/** A short line of text, or `or` where none was sent. */
function words(body: Record<string, unknown>, name: string, or = ''): string {
  const value = body[name] ?? or;
  if (typeof value !== 'string' || value.length > 2_000) throw bad(`${name} must be a string of up to 2000 characters`);
  return value;
}

function paperOf(body: Record<string, unknown>): Paper {
  if (body.paper !== 'Letter' && body.paper !== 'A4') throw bad('paper must be Letter or A4');
  return body.paper;
}

const KINDS: Record<PrintJob['kind'], (html: string, body: Record<string, unknown>) => PrintJob> = {
  reading: (html, body) => ({ kind: 'reading', html, paper: paperOf(body) }),
  script: (html) => ({ kind: 'script', html }),
  manuscript: (html, body) => ({ kind: 'manuscript', html, paper: paperOf(body) }),
  paperback(html, body) {
    const { trim, paper, pagesGuess = 200 } = body;
    if (!kdpTakes(trim, paper)) throw bad('trim and paper must be ones KDP takes');
    if (typeof pagesGuess !== 'number' || !(pagesGuess > 0)) throw bad('pagesGuess must be a number over 0');
    return { kind: 'paperback', html, trim: trim as string, paper: paper as string, pagesGuess, title: words(body, 'title'), author: words(body, 'author'), language: words(body, 'language', 'en'), locale: words(body, 'locale', 'en') };
  },
};

/** The job a request's body asks for. */
export function readJob(body: unknown): PrintJob {
  const sent = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const { kind, html } = sent;
  if (typeof kind !== 'string' || !Object.hasOwn(KINDS, kind)) throw bad(`kind must be one of ${Object.keys(KINDS).join(', ')}`);
  if (typeof html !== 'string' || html === '') throw bad('html must be the page to print');
  return KINDS[kind as PrintJob['kind']](html, sent);
}

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** The cover template's words in the language of the page that asked. */
async function wordsOf(locale: string): Promise<Say> {
  const i18n = createRequire(import.meta.url)('../../i18n.js') as { t: Say; setLocale(code: string, words: object, english: object): void };
  const folder = path.join(ROOT, 'locales');
  const there = new Set(await readdir(folder));
  const read = async (code: string) => (there.has(`${code}.json`) ? JSON.parse(await readFile(path.join(folder, `${code}.json`), 'utf8')) : {});
  const [english, base, regional] = await Promise.all(['en', locale.split('-')[0]!, locale].map(read));
  // set at each call, since i18n.js holds one language for the whole program
  return (text, vars) => { i18n.setLocale(there.has(`${locale}.json`) ? locale : locale.split('-')[0]!, { ...base, ...regional }, english); return i18n.t(text, vars); };
}

/** Prints the page as it comes, its contents page with the numbers of a first printing. */
async function asItComes(browser: Browser, html: string, setup: Setup): Promise<Made> {
  const page = await openPage(browser, html);
  const first = await page.print(setup);
  const numbers = numberContents(html, first);
  if (numbers) await page.run(numbers);
  const pdf = numbers ? await page.print(setup) : first;
  await page.close();
  return { files: { book: pdf }, facts: {} };
}

/** Lays a page out with Paged.js, or takes it as it stands, and prints it. */
const layIn = (browser: Browser): Lay => async (html, { width, height, plain }) => {
  const page = await openPage(browser, html);
  if (!plain) await page.run(pagedLibrary());
  const pages = plain ? 1 : await page.run(LAYOUT) as number;
  const pdf = exactPageBox(await page.print(pagedSetup(width, height)), width, height);
  await page.close();
  return { pdf, pages };
};

async function paperback(browser: Browser, job: Extract<PrintJob, { kind: 'paperback' }>, log: Log): Promise<Made> {
  const lay = layIn(browser);
  const { pdf, pages } = await setInterior(job, lay, (what, err) => log('warn', 'print.hyphens', { what, message: String(err) }));
  const cover = await setCover(job, pages, lay, await wordsOf(job.locale));
  return { files: { book: pdf, cover }, facts: interiorFacts(job, pages) };
}

export async function make(browser: Browser, job: PrintJob, log: Log): Promise<Made> {
  switch (job.kind) {
    case 'reading': return asItComes(browser, job.html, readingSetup(job.paper));
    case 'script': return asItComes(browser, job.html, SCRIPT_SETUP);
    case 'manuscript': {
      const { pdf, pages } = await layIn(browser)(job.html, manuscriptSize(job.paper));
      return { files: { book: pdf }, facts: { pages } };
    }
    default: return paperback(browser, job, log);
  }
}
