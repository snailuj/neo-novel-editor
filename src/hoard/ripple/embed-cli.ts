// npm run ripple:embed -- --library <NEO Library> [--device cpu|dml|cuda] [--cache <folder>]
// Adds the meaning model's pages to each packet still waiting for the judge, on the
// author's machine and outside NEO (snailuj's 16 Oct ruling: roster, then ten BM25
// pages, then ten from EmbeddingGemma 2 at full precision with page titles). Run it
// after Run Ripple and before the judge reads the packets. Only packets with no answer
// yet are written again, and only when the model changes them; jobs, rulings and pages
// are never touched. Vectors are cached outside the library (by default
// ~/.cache/neo-ripple), so the first run embeds the whole library and later runs only what
// changed. Needs transformers.js: npm i --no-save @huggingface/transformers.
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PageStore } from '../pages/store.ts';
import { ownerOf } from '../review/owner.ts';
import { EmbedderMissing, GEMMA, loadEmbedder } from './embedder.ts';
import { asRead, packetOf, rippleFiles, type Steady } from './engine.ts';
import { pagesCorpus, readLibrary } from './library.ts';
import { Rulings } from './rulings.ts';
import { diskWriter, type LibraryWriter } from '../writer.ts';
import type { Embed } from './shortlist.ts';

const say = (message: string): void => { process.stderr.write(`ripple-embed: ${message}\n`); };

export interface TopUp {
  waiting: number;
  written: number;
}

/** Writes each waiting packet again with the model's pages; returns how many changed. */
export async function topUp(library: string, embed: Embed, log: (message: string) => void = () => {}, o: { writer?: LibraryWriter; shown?: (file: string) => string; steady?: Steady; serves?: (path: string) => boolean } = {}): Promise<TopUp> {
  const writer = o.writer ?? diskWriter;
  const steady = o.steady ?? asRead;
  const quiet = () => {};
  const store = new PageStore({ library: () => library, log: quiet, serves: o.serves });
  const pages = await steady(() => readLibrary({ root: library, store, ownerOf: (root, page) => ownerOf(root, page, quiet), log: quiet }));
  if (!pages.pages.length) throw new Error(`${library} has no pages yet`);
  const state = new Rulings(() => library).read();
  const waiting = [...state.jobs.values()].filter((j) => j.state === 'packeted' && store.serves(j.source.page) && !existsSync(rippleFiles(library, j.id).answer));
  const out: TopUp = { waiting: waiting.length, written: 0 };
  if (!waiting.length) return out;
  const { corpus, byPath } = pagesCorpus(pages, quiet);
  for (const job of waiting) {
    const html = (await steady(() => store.read(job.source.page)))?.html;
    if (html === undefined) continue;
    const packet = await packetOf({ library, job, html, corpus, byPath, embed, shown: o.shown });
    const target = rippleFiles(library, job.id).packet;
    const was = existsSync(target) ? readFileSync(target) : null;
    if (was?.equals(Buffer.from(packet.text))) continue;
    await writer.write(target, packet.text, was);
    out.written++;
    log(`${job.source.title}: ${packet.candidates.length} candidates`);
  }
  return out;
}

async function main(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      library: { type: 'string' },
      device: { type: 'string' },
      cache: { type: 'string', default: path.join(homedir(), '.cache', 'neo-ripple') },
    },
  });
  if (!values.library) throw new Error('name the library: --library <NEO Library folder>');
  const library = path.resolve(values.library);
  if (!existsSync(path.join(library, '.neo', 'ripple', 'rulings.jsonl'))) throw new Error(`${library} has no ripple log yet: choose Run Ripple in NEO first`);
  mkdirSync(values.cache, { recursive: true });
  let embed: Embed;
  try {
    embed = await loadEmbedder({
      ...GEMMA, device: values.device,
      cacheFile: path.join(values.cache, `${GEMMA.model.replace(/[^\w.-]+/g, '_')}-${GEMMA.dtype}.jsonl`),
    }, say);
  } catch (err) {
    if (err instanceof EmbedderMissing) throw new Error(`the meaning model ${err.message}`);
    throw err;
  }
  const done = await topUp(library, embed, say);
  say(done.waiting
    ? `${done.written} of ${done.waiting} waiting packet${done.waiting === 1 ? '' : 's'} now carry the model's pages`
    : 'no packet is waiting for the judge');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    say(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
