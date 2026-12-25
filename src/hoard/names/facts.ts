// One read of a note, for everything the note finder asks of it: its old names, its word
// count and every link out. Pure, over the file's text, so ordinary HTML notes and NEO's
// own pages (bare paragraphs) are read the same way.
//
// What counts as a link follows what the librarian's relink counts: an address to a note,
// a [[link]] typed as text outside code and outside another link, and a topic in the head.
import { decode, markup, noteHref, pathFrom, propertyTags, type Markup } from '../../librarian/html-note.ts';
import { maskCodeSpans, pageName, WIKILINK } from '../../librarian/links.ts';
import { titleOf } from '../pages/identity.ts';
import type { ReadLink, ReadNote } from './types.ts';

/** Stands for a unit no [[link]] may be read from. */
const HIDDEN = '\u0001';
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });

interface Span { kind: 'href' | 'typed'; from: number; to: number; name: string; path: string | null; shown: string }

/** The words of one block: as written, with code blanked for the link grammar, and where its addresses lie. */
interface Run { text: string; open: string; hrefs: Span[] }

interface Within {
  run: Run;
  pre: number;
  code: number;
  /** In a paragraph of a fenced block (wiki/convert.ts). */
  fenced: boolean;
  /** The <a> the words are in; its address is null when it leads to no note. */
  anchor: { from: number; name: string | null; path: string | null } | null;
}

const newRun = (): Run => ({ text: '', open: '', hrefs: [] });

function attrOf(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(attrs);
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '') : null;
}

function addWords(w: Within, words: string): void {
  const hidden = w.pre > 0 || w.code > 0 || w.fenced || w.anchor !== null;
  w.run.text += words;
  w.run.open += hidden ? HIDDEN.repeat(words.length) : words;
}

function closeAnchor(w: Within): void {
  const a = w.anchor;
  w.anchor = null;
  if (!a || a.name === null) return;
  const to = w.run.text.length;
  w.run.hrefs.push({ kind: 'href', from: a.from, to, name: a.name, path: a.path, shown: w.run.text.slice(a.from, to) });
}

function openAnchor(w: Within, id: string, attrs: string): void {
  closeAnchor(w);
  const href = attrOf(attrs, 'href');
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
  w.run = newRun();
  w.code = 0;
  if (m.tag === 'pre') w.pre = Math.max(0, w.pre + (m.closes ? -1 : 1));
  w.fenced = m.tag === 'p' && !m.closes && /(?:^|\s)wiki-code(?:\s|$)/.test(attrOf(m.attrs, 'class') ?? '');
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

function typedSpans(run: Run): Span[] {
  if (!run.open.includes('[[')) return [];
  return [...maskCodeSpans(run.open).matchAll(WIKILINK)]
    .filter((m) => !m[0].includes(HIDDEN))
    .map((m) => {
      const name = m.groups!['target']!.trim();
      const display = m.groups!['display']?.replace(/^\\?\|/, '').trim();
      // an embed's "display" is a size, not words
      const shown = (!m.groups!['embed'] && display) || name + (m.groups!['anchor'] ?? '');
      return { kind: 'typed' as const, from: m.index, to: m.index + m[0].length, name, path: null, shown };
    });
}

/** The block as a reader sees it, each typed link as the words it shows, and each link's place in that. */
function asShown(run: Run): { text: string; spans: Span[] } {
  let text = '';
  let done = 0;
  const spans: Span[] = [];
  for (const s of [...run.hrefs, ...typedSpans(run)].sort((a, b) => a.from - b.from)) {
    text += run.text.slice(done, s.from);
    spans.push({ ...s, from: text.length, to: text.length + s.shown.length });
    text += s.shown;
    done = s.to;
  }
  return { text: text + run.text.slice(done), spans };
}

const squeeze = (text: string) => text.replace(/[ \t\r\n\f]+/g, ' ');

/** White space as a browser shows it, with the links moved to match and their own edges trimmed. */
function collapsed(shown: { text: string; spans: Span[] }): { text: string; spans: Span[] } {
  const text = squeeze(shown.text).trim();
  const lead = squeeze(shown.text).startsWith(' ') ? 1 : 0;
  const at = (i: number) => Math.min(text.length, Math.max(0, squeeze(shown.text.slice(0, i)).length - lead));
  const spans = shown.spans.map((s) => {
    let [from, to] = [at(s.from), at(s.to)];
    while (from < to && text[from] === ' ') from++;
    while (to > from && text[to - 1] === ' ') to--;
    return { ...s, from, to, shown: text.slice(from, to) };
  });
  return { text, spans };
}

/** The sentence around [from, to) of a block, and where those words are in it. */
function around(segments: Intl.Segments, text: string, from: number, to: number): { sentence: string; at: [number, number] } {
  if (!text) return { sentence: '', at: [0, 0] };
  const first = segments.containing(Math.min(from, text.length - 1))!;
  const last = segments.containing(Math.min(Math.max(from, to - 1), text.length - 1))!;
  const whole = text.slice(first.index, last.index + last.segment.length).trimEnd();
  return { sentence: whole, at: [from - first.index, to - first.index] };
}

function blockLinks(run: Run): { links: ReadLink[]; words: number } {
  const { text, spans } = collapsed(asShown(run));
  const words = (text.match(/\S+/g) ?? []).filter((t) => /[\p{L}\p{N}]/u.test(t)).length;
  if (!spans.length) return { links: [], words };
  const segments = sentences.segment(text);
  const links = spans.map(({ kind, name, path, shown, from, to }) => ({ kind, name, path, shown, ...around(segments, text, from, to) }));
  return { links, words };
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
      const tag = html.slice(p.at, p.end);
      topics.push(topic(attrOf(tag.slice(tag.indexOf(' ')), 'href') ?? p.to, pathFrom(id, p.to), pageName(p.to)));
    } else {
      for (const m of p.value.matchAll(WIKILINK)) {
        const name = m.groups!['target']!.trim();
        topics.push(topic(name, null, m.groups!['display']?.replace(/^\\?\|/, '').trim() || name));
      }
    }
  }
  return { aliases: [...new Set(aliases)], topics };
}

export function readNote(id: string, html: string): ReadNote {
  const { aliases, topics } = headOf(id, html);
  const links = [...topics];
  let words = 0;
  for (const run of runs(id, html)) {
    const found = blockLinks(run);
    links.push(...found.links);
    words += found.words;
  }
  return { title: titleOf(id), folder: id.slice(0, id.lastIndexOf('/')), aliases, words, links };
}
