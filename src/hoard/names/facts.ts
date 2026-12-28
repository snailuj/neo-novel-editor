// One read of a note, for everything the note finder asks of it: its old names, its word
// count and every link out. Pure, over the file's text, so ordinary HTML notes and NEO's
// own pages (bare paragraphs) are read the same way.
//
// What counts as a link follows what the librarian's relink counts: an address to a note,
// a [[link]] typed as text outside code and outside another link, and a topic in the head.
//
// White space is collapsed as the words are taken in, so every place after that is a place
// in what the reader sees, and nothing here goes back over a block for each link in it.
import { attr, decode, markup, noteHref, pathFrom, propertyTags, type Markup } from '../../librarian/html-note.ts';
import { maskCodeSpans, pageName } from '../../librarian/links.ts';
import { noteValues } from '../../librarian/note-values.ts';
import { plainName } from '../../note-editor/names.ts';
import { titleOf } from '../pages/identity.ts';
import { WRITTEN, type ReadLink, type ReadNote } from './types.ts';

/** Stands for a unit no [[link]] may be read from: a line break, which no link crosses and collapsed words never hold. */
const HIDDEN = '\n';
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

interface Address { from: number; to: number; name: string; path: string | null }
interface Span extends Address { kind: 'href' | 'typed'; shown: string }

/** The words of one block, white space collapsed as a browser shows it. Every place in it counts UTF-16 units of `text`. */
interface Run {
  /** In a heading. */
  heading: boolean;
  text: string;
  /** `text` with what no [[link]] may be read from blanked. */
  open: string;
  /** The words as written, and where in them each unit of `text` stands: a name with two spaces in it keeps both. */
  raw: string;
  place: number[];
  /** `text` ends in white space, or holds nothing yet, so more white space adds nothing. */
  blank: boolean;
  hrefs: Address[];
}

interface Within {
  run: Run;
  pre: number;
  code: number;
  /** In a paragraph of a fenced block (wiki/convert.ts). */
  fenced: boolean;
  /** The <a> the words are in; its address is null when it leads to no note. */
  anchor: { from: number; name: string | null; path: string | null } | null;
}

const newRun = (heading = false): Run => ({ heading, text: '', open: '', raw: '', place: [], blank: true, hrefs: [] });

/** The white space a browser collapses; a non-breaking or an ideographic space is a letter to it. */
const collapses = (code: number) => code === 32 || (code >= 9 && code <= 13 && code !== 11);
const isSpace = (ch: string) => /\s/.test(ch);

/** [from, to) without the white space at its ends. */
function tight(text: string, from: number, to: number): [number, number] {
  let [a, b] = [Math.min(from, text.length), Math.min(to, text.length)];
  while (a < b && isSpace(text[a]!)) a++;
  while (b > a && isSpace(text[b - 1]!)) b--;
  return [a, b];
}

function addWords(w: Within, words: string): void {
  const { run } = w;
  const before = run.raw.length;
  let kept = '';
  for (let i = 0; i < words.length; i++) {
    const blank = collapses(words.charCodeAt(i));
    if (blank && run.blank) continue;
    run.blank = blank;
    kept += blank ? ' ' : words[i]!;
    run.place.push(before + i);
  }
  run.raw += words;
  run.text += kept;
  const hidden = w.pre > 0 || w.code > 0 || w.fenced || w.anchor !== null;
  run.open += hidden ? HIDDEN.repeat(kept.length) : kept;
}

function closeAnchor(w: Within): void {
  const a = w.anchor;
  w.anchor = null;
  if (!a || a.name === null) return;
  w.run.hrefs.push({ from: a.from, to: w.run.text.length, name: a.name, path: a.path });
}

function openAnchor(w: Within, id: string, attrs: string): void {
  closeAnchor(w);
  const href = attr(attrs, 'href');
  const to = href === null ? null : noteHref(href);
  w.anchor = { from: w.run.text.length, name: to ? href : null, path: to ? pathFrom(id, to.file) : null };
}

function inline(w: Within, id: string, m: Markup): void {
  if (m.tag === 'br') addWords(w, ' ');
  else if (m.tag === 'code') w.code = Math.max(0, w.code + (m.closes ? -1 : 1));
  else if (m.tag === 'a' && m.closes) closeAnchor(w);
  else if (m.tag === 'a') openAnchor(w, id, m.attrs);
}

/** Ends the block at a block tag and begins the next. */
function nextBlock(w: Within, m: Markup): Run {
  closeAnchor(w);
  const done = w.run;
  w.run = newRun(!m.closes && /^h[1-6]$/.test(m.tag));
  w.code = 0;
  if (m.tag === 'pre') w.pre = Math.max(0, w.pre + (m.closes ? -1 : 1));
  w.fenced = m.tag === 'p' && !m.closes && /(?:^|\s)wiki-code(?:\s|$)/.test(attr(m.attrs, 'class') ?? '');
  return done;
}

/** The note's words a block at a time, parted as noteBlocks parts them. */
function* runs(id: string, html: string): Generator<Run> {
  const w: Within = { run: newRun(), pre: 0, code: 0, fenced: false, anchor: null };
  let from = 0;
  for (const m of markup(html)) {
    addWords(w, decode(html.slice(from, m.at)));
    from = m.end;
    // a comment parts no words
    if (!m.tag && html.startsWith('<!--', m.at)) continue;
    if (m.block) yield nextBlock(w, m);
    else inline(w, id, m);
  }
  addWords(w, decode(html.slice(from)));
  closeAnchor(w);
  yield w.run;
}

/** A [[link]] in a text: where it stands, and where its name, its #anchor and its display are; an empty place for a part it lacks. */
interface Typed { from: number; to: number; name: [number, number]; anchor: [number, number]; display: [number, number] }

/**
 * The [[links]] of a text of one line, as WIKILINK reads them, but in time that grows with
 * the text alone. No part of a link holds a `]`, so the first `]` past a `[[` decides it: a
 * `[[` that no `]]` closes is passed over once, however many stand in a row. As there, a
 * `[[` left open takes the next `]]` on its line for its own. One with an empty name is no link.
 */
function* typedLinks(text: string): Generator<Typed> {
  for (let from = 0, close = text.indexOf(']'); close !== -1; from = close + 1, close = text.indexOf(']', from)) {
    if (text[close + 1] !== ']') continue;
    // a name begins with neither a pipe nor an anchor; WIKILINK then tries the next `[[`
    const line = Math.max(from, text.slice(from, close).lastIndexOf('\n') + from + 1);
    const open = /!?\[\[(?![|#^\]\n]|\\\|)/.exec(text.slice(line, close));
    if (!open) continue;
    const at = line + open.index;
    const start = at + open[0].length;
    const inner = text.slice(start, close);
    const pipe = inner.indexOf('|');
    const head = pipe === -1 ? inner : inner.slice(0, pipe).replace(/\\$/, '');
    const hash = head.search(/[#^]/);
    const name = tight(text, start, start + (hash === -1 ? head.length : hash));
    if (name[0] === name[1]) continue;
    yield {
      from: at, to: close + 2, name,
      anchor: hash === -1 ? [close, close] : tight(text, start + hash, start + head.length),
      // an embed's "display" is a size, not words
      display: pipe === -1 || open[0][0] === '!' ? [close, close] : tight(text, start + pipe + 1, close),
    };
  }
}

/** The words a [[link]] shows. */
const shownBy = (text: string, l: Typed) => text.slice(...l.display) || text.slice(...l.name) + text.slice(...l.anchor);

/** Words as written, but for a break or a tab in them, which no name holds. */
export const nameIn = (written: string) => written.replace(/[ \t\r\n\f]+/g, (gap) => (/[^ ]/.test(gap) ? ' ' : gap));

/** The addresses of a block, read once it is whole: a look at its text while it grows costs the length of the text each time. */
const hrefSpans = (run: Run): Span[] => run.hrefs.map((h) => {
  const [from, to] = tight(run.text, h.from, h.to);
  return { ...h, kind: 'href', from, to, shown: run.text.slice(from, to) };
});

function typedSpans(run: Run): Span[] {
  if (!run.open.includes('[[')) return [];
  const spans: Span[] = [];
  for (const l of typedLinks(maskCodeSpans(run.open))) {
    // code between backticks is blanked, so it can hide a hidden unit
    if (run.open.slice(l.from, l.to).includes(HIDDEN)) continue;
    const name = nameIn(run.raw.slice(run.place[l.name[0]], run.place[l.name[1] - 1]! + 1));
    spans.push({ kind: 'typed', from: l.from, to: l.to, name, path: null, shown: shownBy(run.text, l) });
  }
  return spans;
}

/** A block as a reader sees it, each typed link as the words it shows, and each link's place in that. */
interface Shown { text: string; spans: Span[] }

function asShown(run: Run): Shown {
  let text = '';
  let done = 0;
  const spans: Span[] = [];
  for (const s of [...hrefSpans(run), ...typedSpans(run)].sort((a, b) => a.from - b.from)) {
    text += run.text.slice(done, s.from);
    spans.push({ ...s, from: text.length, to: text.length + s.shown.length });
    text += s.shown;
    // an address with no words can stand inside a typed link
    done = Math.max(done, s.to);
  }
  return { text: text + run.text.slice(done), spans };
}

/** Where a sentence ends, and where its words are without the space at their ends. */
interface Sentence { end: number; words: [number, number] }

/** The sentence around each span, and where its words are in it; the spans come in order. */
function around(text: string, spans: readonly Span[]): { sentence: string; at: [number, number] }[] {
  if (!text) return spans.map(() => ({ sentence: '', at: [0, 0] }));
  const segments = sentences.segment(text);
  let first: Sentence = { end: 0, words: [0, 0] };
  let last = first;
  // `held` when it holds the place: the places come in order, so many links in one sentence look it up once
  const holding = (i: number, held: Sentence): Sentence => {
    if (i < held.end) return held;
    const { index, segment } = segments.containing(i)!;
    return { end: index + segment.length, words: tight(text, index, index + segment.length) };
  };
  return spans.map(({ from, to }) => {
    first = holding(Math.min(from, text.length - 1), first);
    last = holding(Math.min(Math.max(from, to - 1), text.length - 1), first.end > last.end ? first : last);
    // the space at a sentence's ends goes, unless the link's own words reach into it
    const start = Math.min(from, first.words[0]);
    return { sentence: text.slice(start, Math.max(to, last.words[1])), at: [from - start, to - start] };
  });
}

function linksOf({ text, spans }: Shown): ReadLink[] {
  const places = around(text, spans);
  return spans.map(({ kind, name, path, shown }, i) => ({ kind, name, path, shown, ...places[i]! }));
}

const wordsOf = (text: string): number => (text.match(/\S+/g) ?? []).filter((t) => /[\p{L}\p{N}]/u.test(t)).length;

/** A name's letters and numbers alone: the file that a title is kept in cannot hold its every sign. */
const spelled = (name: string): string => (name.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');

function namesNote(id: string, aliases: readonly string[], text: string): boolean {
  const title = titleOf(id);
  // a note begun by a name another has gets the next number after it (wiki/note-start.ts), which its heading does not say
  return [title, plainName(title), title.replace(/ \d+$/, ''), ...aliases].some((name) => spelled(name) === spelled(text));
}

/** The blocks of a note as they are shown, each with how many words it adds to the note: none, for the heading that says its title. */
function* blocks(id: string, html: string, aliases: readonly string[]): Generator<Shown & { words: number }> {
  let headed = false;
  for (const run of runs(id, html)) {
    const shown = asShown(run);
    const isTitle = run.heading && !headed && namesNote(id, aliases, shown.text);
    headed ||= run.heading;
    yield { ...shown, words: isTitle ? 0 : wordsOf(shown.text) };
  }
}

const topic = (name: string, path: string | null, shown: string): ReadLink => ({ kind: 'topic', name, path, shown, sentence: null, at: null });

/** The old names and topics the head states. */
function headOf(id: string, html: string): { aliases: string[]; topics: ReadLink[] } {
  const aliases: string[] = [];
  const topics: ReadLink[] = [];
  for (const p of propertyTags(html)) {
    if (p.sub) continue;
    if (p.name === 'aliases' && p.value.trim()) aliases.push(p.value.trim());
    else if (p.name !== 'topics') continue;
    else if (p.to !== undefined) {
      topics.push(topic(attr(html.slice(p.at + '<link'.length, p.end), 'href') ?? p.to, pathFrom(id, p.to), pageName(p.to)));
    } else {
      for (const l of typedLinks(p.value)) {
        const name = p.value.slice(...l.name);
        topics.push(topic(name, null, p.value.slice(...l.display) || name));
      }
    }
  }
  return { aliases: [...new Set(aliases)], topics };
}

export function readNote(id: string, html: string): ReadNote {
  const { aliases, topics } = headOf(id, html);
  const links = [...topics];
  let words = 0;
  for (const block of blocks(id, html, aliases)) {
    links.push(...linksOf(block));
    words += block.words;
  }
  return { title: titleOf(id), folder: id.slice(0, id.lastIndexOf('/')), aliases, words, links, values: noteValues(html) };
}

/** How many words a note has, as readNote counts them; no further than the block that reaches `enough`. */
export function wordsIn(id: string, html: string, enough = Infinity): number {
  let words = 0;
  for (const block of blocks(id, html, headOf(id, html).aliases)) {
    words += block.words;
    if (words >= enough) break;
  }
  return words;
}

/** Whether a note has more in it than one only started (types.ts), its words counted no further than it takes to tell. */
export const isWritten = (id: string, html: string): boolean => wordsIn(id, html, WRITTEN) >= WRITTEN;
