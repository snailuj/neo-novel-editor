// What applying one ripple proposal does, worked out before anything is written, so the
// rules can be tested without a disk: a plan the engine (engine.ts) carries out.
//
// - A claim on the librarian's words is written over them, inside a librarian commit
//   pair. A claim on words the author wrote (by blame, or anywhere on a page that is the
//   author's, which every page of an author's tree is) becomes the librarian's suggestion for
//   the author to take or leave: the author's words are never written over (hoard's
//   spans rule, read from blame).
// - A topic adds its line to a page of the librarian's, or comments it onto one of the
//   author's.
// - A mint makes a new wiki page, unless a page or alias holds the title.
// - A quote that is not the source's words, a target that is not a page, and anchor
//   words that are gone or found twice defer the proposal with the reason.
// - Run again after a kill, a plan finds its own change already there and says done, so
//   replay duplicates nothing.
import { randomBytes } from 'node:crypto';
import type { Mark, MarkAnchor } from '../../generated/hoard-marks-v1.js';
import type { BlameLine } from '../../../server/history/blame.ts';
import { appendParagraph, isHtmlNote, linkTo } from '../../librarian/html-note.ts';
import { WIKILINK } from '../../librarian/links.ts';
import { blameParagraphs } from '../../../server/history/align.ts';
import { paragraphHtml, paragraphTexts, replaceInner, textOf } from '../html.ts';
import { anchorAt } from '../marks/anchor.ts';
import { inline } from '../wiki/inline.ts';
import { plainText, quoteIn } from './contract.ts';
import { findPage, type PageLibrary, type RipplePage } from './library.ts';
import type { RippleProposal } from './rulings.ts';

export type Plan =
  | { type: 'write'; page: RipplePage; /** The page as the plan read it, which the write is checked against. */ before: string; html: string; outcome: 'written'; delta?: string }
  | { type: 'mark'; page: RipplePage; mark: MarkRequest; outcome: 'suggested' | 'commented'; delta?: string }
  | { type: 'mint'; title: string; paragraphs: string[]; origin: string; outcome: 'minted' }
  | { type: 'done'; outcome: 'written' | 'suggested' | 'commented' | 'minted'; delta: string; page?: RipplePage }
  | { type: 'defer'; delta: string };

export interface MarkRequest {
  kind: 'substitution' | 'deletion' | 'comment';
  anchor: Omit<MarkAnchor, 'commit'>;
  proposed?: string;
  body: string;
}

export interface PlanInput {
  proposal: RippleProposal;
  library: PageLibrary;
  /** The source's text where its quotes are checked: as it stood at the job's commit. */
  source: string;
  /** A page's file as it is now. */
  html(page: RipplePage): Promise<string | null>;
  /** Who wrote each line of a page's file; [] with no history. */
  blame(page: RipplePage): Promise<BlameLine[]>;
  /** A page's marks now. */
  marks(page: RipplePage): Promise<Mark[]>;
  /** Where a page came from, as its sidecar says, for a page ripple minted. */
  origin(page: RipplePage): string | null;
  newBlockId?: () => string;
}

/** NEO's serialiser escapes these, so a page file holds a paragraph's words like this. */
export function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
}

const count = (hay: string, needle: string) => (needle ? hay.split(needle).length - 1 : 0);

/**
 * A line of the librarian's Markdown as the page writes one. NEO's pages keep a [[link]]
 * as its words; an ordinary HTML note holds a real link to the page, where there is one.
 */
function inlineFor(page: RipplePage, html: string, text: string, library: PageLibrary): string {
  return isHtmlNote(html) ? noteInline(page.id, text, library) : inline(text).html;
}

/** A line of Markdown as an ordinary HTML note at `id` writes it, its [[links]] real ones. */
export function noteInline(id: string, text: string, library: PageLibrary): string {
  const made = inline(text).html;
  return made.split(/(<code>[\s\S]*?<\/code>)/).map((part) => (part.startsWith('<code>') ? part : part.replace(WIKILINK, (whole, ...rest) => {
    const link = rest.at(-1) as { target: string; anchor?: string; display?: string };
    const target = findPage(library, textOf(link.target).trim());
    if (!target) return whole;
    const shown = textOf(link.display ?? '').replace(/^\\?\|/, '') || target.title;
    return linkTo(id, target.id, shown, textOf(link.anchor ?? ''));
  }))).join('');
}

/**
 * Whether the page's paragraph is the author's to change: on a page of the author's, or
 * written or touched by the author (by blame). With a history, a paragraph blame cannot
 * place is the author's too.
 */
async function authorsOwn(page: RipplePage, html: string, pIdx: number, input: PlanInput): Promise<boolean> {
  if (page.owner === 'author') return true;
  const blame = await input.blame(page);
  if (!blame.length) return false;
  const blamed = blameParagraphs(blame)[pIdx];
  return !blamed || blamed.text !== paragraphTexts(html)[pIdx] || blamed.line.who !== 'librarian';
}

const quoted = (q: string) => `“${q}”`;

function from(p: RippleProposal): string {
  return `From [[${p.source.title}]]`;
}

const waitingMine = (m: Mark) => m.created.who === 'librarian' && (m.state === 'open' || m.state === 'flagged');

async function claim(p: RippleProposal, input: PlanInput): Promise<Plan> {
  const anchor = p.anchor ?? '';
  const text = p.text ?? '';
  const page = findPage(input.library, p.target ?? '');
  if (!page) return { type: 'defer', delta: `No page is called ${p.target}.` };
  const html = await input.html(page);
  if (html === null) return { type: 'defer', delta: `The page ${page.title} is not there.` };
  const paras = paragraphTexts(html);
  const hits = paras.flatMap((t, i) => Array.from({ length: count(t, anchor) }, () => i));
  const marks = await input.marks(page);
  const suggested = marks.some((m) => waitingMine(m) && m.anchor.exact === anchor && (m.proposed ?? '') === text);
  if (suggested) return { type: 'done', outcome: 'suggested', delta: 'The suggestion is already on the page.', page };
  if (!hits.length) {
    if (text && paras.some((t) => t.includes(text) || plainText(t).includes(plainText(text)))) return { type: 'done', outcome: 'written', delta: 'The new words are already on the page.', page };
    return { type: 'defer', delta: 'The words the claim rewrites are no longer on the page.' };
  }
  if (hits.length > 1) return { type: 'defer', delta: 'The words the claim rewrites are on the page more than once, so it is not clear which to change.' };
  if (!quoteIn(p.quote ?? '', input.source)) return { type: 'defer', delta: 'The quote is not in the source as it stood.' };
  const pIdx = hits[0]!;
  const off = paras[pIdx]!.indexOf(anchor);
  const suggestion = (delta?: string): Plan => ({
    type: 'mark', page, outcome: 'suggested', delta,
    mark: {
      kind: text === '' ? 'deletion' : 'substitution',
      anchor: withoutCommit(anchorAt(paras, { pIdx, off, len: anchor.length })),
      ...(text === '' ? {} : { proposed: text }),
      body: `${from(p)}: ${p.reason}\n\n${quoted(p.quote ?? '')}`,
    },
  });
  if (await authorsOwn(page, html, pIdx, input)) return suggestion();
  const inner = paragraphHtml(html)[pIdx] ?? '';
  const escaped = escapeText(anchor);
  let next: string | null = null;
  const words = inlineFor(page, html, text, input.library);
  if (count(inner, escaped) === 1) next = inner.replace(escaped, () => words);
  else if (textOf(inner) === anchor && !/<(?!br\b)[^>]+>/i.test(inner)) next = words;
  if (next === null) return suggestion('The words carry formatting the librarian cannot rewrite cleanly, so the change waits as a suggestion.');
  return { type: 'write', page, before: html, html: replaceInner(html, pIdx, next || '<br>'), outcome: 'written' };
}

function withoutCommit(anchor: MarkAnchor): Omit<MarkAnchor, 'commit'> {
  const { commit: _commit, ...rest } = anchor;
  return rest;
}

async function topic(p: RippleProposal, input: PlanInput): Promise<Plan> {
  const line = p.line ?? '';
  const page = findPage(input.library, p.target ?? '');
  if (!page) return { type: 'defer', delta: `No page is called ${p.target}.` };
  const html = await input.html(page);
  if (html === null) return { type: 'defer', delta: `The page ${page.title} is not there.` };
  const paras = paragraphTexts(html);
  if (paras.some((t) => plainText(t) === plainText(line))) return { type: 'done', outcome: 'written', delta: 'The line is already on the page.', page };
  const body = `Ripple suggests adding this line, ${from(p).toLowerCase()}: ${quoted(line)}\n\n${p.reason}`;
  const marks = await input.marks(page);
  if (marks.some((m) => waitingMine(m) && m.thread[0]?.body === body)) return { type: 'done', outcome: 'commented', delta: 'The comment is already on the page.', page };
  if (!quoteIn(p.quote ?? '', input.source)) return { type: 'defer', delta: 'The quote is not in the source as it stood.' };
  if (page.owner === 'author') {
    const last = paras.reduce((at, t, i) => (t.trim() ? i : at), 0);
    if (!paras[last]) return { type: 'defer', delta: `The page ${page.title} is empty, so there is nowhere to comment.` };
    return { type: 'mark', page, outcome: 'commented', mark: { kind: 'comment', anchor: withoutCommit(anchorAt(paras, { pIdx: last, off: 0, len: 0 })), body } };
  }
  if (isHtmlNote(html)) return { type: 'write', page, before: html, html: appendParagraph(html, inlineFor(page, html, line, input.library)), outcome: 'written' };
  const id = input.newBlockId?.() ?? randomBytes(3).toString('hex');
  const added = `<p data-block="${id}">${inline(line).html || '<br>'}</p>`;
  const kept = /^<p[^>]*><br><\/p>$/i.test(html.trim()) ? '' : html;
  return { type: 'write', page, before: html, html: kept + added, outcome: 'written' };
}

function mint(p: RippleProposal, input: PlanInput): Plan {
  const title = (p.target ?? '').trim();
  const origin = `ripple:${p.id}`;
  const there = findPage(input.library, title);
  if (/[/\\]/.test(title)) return { type: 'defer', delta: `A page title cannot hold a slash, so ${title} cannot be a new page.` };
  if (there) {
    if (input.origin(there) === origin) return { type: 'done', outcome: 'minted', delta: 'The page is already in the wiki.', page: there };
    return { type: 'defer', delta: `A page or alias already holds the title ${title}.` };
  }
  if (!quoteIn(p.quote ?? '', input.source)) return { type: 'defer', delta: 'The quote is not in the source as it stood.' };
  const paragraphs = (p.text ?? '').split(/\n\s*\n/).map((t) => t.replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  return { type: 'mint', title, paragraphs, origin, outcome: 'minted' };
}

/** What applying a proposal would do. Reads; never writes. */
export async function plan(input: PlanInput): Promise<Plan> {
  const p = input.proposal;
  if (p.kind === 'claim') return claim(p, input);
  if (p.kind === 'topic') return topic(p, input);
  if (p.kind === 'mint') return mint(p, input);
  throw new RangeError(`a ${p.kind} has nothing to apply`);
}
