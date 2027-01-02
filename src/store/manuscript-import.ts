// A manuscript read in: Word, plain text and Markdown into chapters, a script as its source. The
// desktop (main.js) and the browser (src/web/import.ts) both read files through here, so a file
// makes the same book on both. Pure: bytes in, no disk and no page touched.

export const MANUSCRIPT_FILE = /\.(docx|txt|md|fountain|fdx)$/i;

export interface ImportedPara { text?: string; scene?: boolean }
export interface ImportedChapter { title: string; paras: ImportedPara[]; role: 'prologue' | 'epilogue' | null }
export type Imported =
  | { name: string; title: string | null; author: string | null; chapters: ImportedChapter[] }
  | { name: string; script: 'fountain' | 'fdx'; source: string };

/** As much of JSZip as a Word file needs. */
export interface Unzipper {
  loadAsync(bytes: Uint8Array): Promise<{ file(path: string): { async(type: 'string'): Promise<string> } | null }>;
}

interface Para { text: string; pageBreak: boolean; heading?: boolean; title?: boolean }
interface Style { name?: string; bold: boolean; italic: boolean }
interface RawStyle { basedOn: string | undefined; name: string; bold: boolean | undefined; italic: boolean | undefined }
interface Run { text: string; bold: boolean; italic: boolean }

// numeric references too, and &amp; last, so a literal "&lt;" in the text
// stays "&lt;" instead of turning into "<"
const fromCode = (whole: string, code: number) => { try { return String.fromCodePoint(code); } catch { return whole; } };
const decodeEntities = (s: string) => s
  .replace(/&#x([0-9a-f]+);/gi, (m, h) => fromCode(m, parseInt(h, 16)))
  .replace(/&#(\d+);/g, (m, d) => fromCode(m, parseInt(d, 10)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
// a document's own * _ and \ are text, not emphasis: they travel escaped,
// the way Markdown writes them, and the window turns them back into letters
const escapeMarks = (s: string) => s.replace(/[\\*_]/g, '\\$&');

// Is a formatting tag (<w:b>, <w:i>) present, and is it on? Returns true,
// false (present but switched off -- Word writes <w:i w:val="0"/> to cancel
// a style's italics), or undefined when the run says nothing about it.
function docxFormatOn(rpr: string, tag: string): boolean | undefined {
  const hit = rpr.match(new RegExp('<' + tag + '(?:\\s[^>]*)?/?>'));
  if (!hit) return undefined;
  const val = (hit[0].match(/w:val="([^"]*)"/) || [])[1];
  return val === undefined || /^(true|1|on)$/i.test(val);
}

function rawStyle(body: string): RawStyle {
  const basedOn = (body.match(/<w:basedOn\s+w:val="([^"]+)"/) || [])[1];
  // only the style's own run properties, not the paragraph-mark ones
  const rpr = (body.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0];
  // the style's name: always English in the file ("heading 1", "Title"),
  // while its id follows Word's language ("berschrift1", "Titre1")
  const name = (body.match(/<w:name\s+w:val="([^"]*)"/) || [])[1] || '';
  return { basedOn, name, bold: docxFormatOn(rpr, 'w:b'), italic: docxFormatOn(rpr, 'w:i') };
}

// Italics and bold don't always sit on the run: a manuscript may carry them
// in a character style ("Emphasis", Scrivener's "Italic") or a paragraph
// style. Read word/styles.xml once into { styleId: { bold, italic } },
// following basedOn so a style built on an italic one stays italic.
function docxStyleFormats(stylesXml: string): Map<string, Style> {
  const out = new Map<string, Style>();
  const raw = new Map<string, RawStyle>();
  for (const m of stylesXml.matchAll(/<w:style\s[^>]*w:styleId="([^"]+)"[^>]*>([\s\S]*?)<\/w:style>/g)) raw.set(m[1]!, rawStyle(m[2]!));
  const resolve = (id: string, depth: number): Style => {
    const done = out.get(id);
    if (done) return done;
    const st = raw.get(id);
    if (!st || depth > 8) return { bold: false, italic: false };
    const base = st.basedOn ? resolve(st.basedOn, depth + 1) : { bold: false, italic: false };
    const style = { name: st.name, bold: st.bold ?? base.bold, italic: st.italic ?? base.italic };
    out.set(id, style);
    return style;
  };
  for (const id of raw.keys()) resolve(id, 0);
  return out;
}

// the run's text in order: its words, and the tabs, line breaks and
// no-break hyphens between them (only <w:t> used to count, which ran
// "red,⏎violets" together into "red,violets")
function runText(run: string): string {
  return [...run.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\/>|<w:br(\s[^>]*)?\/>|<w:cr\/>|<w:noBreakHyphen\/>/g)]
    .map((found) => {
      if (found[1] !== undefined) return escapeMarks(decodeEntities(found[1]));
      if (found[0].startsWith('<w:tab')) return ' ';
      if (found[0].startsWith('<w:noBreakHyphen')) return '\u2011';
      if (/w:type="(page|column)"/.test(found[0])) return '';
      return '\n';
    }).join('');
}

function docxRun(run: string, styles: Map<string, Style>, paragraph: Style): Run {
  const rpr = (run.match(/<w:rPr>[\s\S]*?<\/w:rPr>/) || [''])[0];
  const named = (rpr.match(/<w:rStyle\s+w:val="([^"]*)"/) || [])[1];
  const base = (named && styles.get(named)) || paragraph;
  return { text: runText(run), bold: docxFormatOn(rpr, 'w:b') ?? base.bold, italic: docxFormatOn(rpr, 'w:i') ?? base.italic };
}

// markers hug the words: "** bold **" isn't emphasis to a reader of
// Markdown, and a run with no words (a tab, a break) gets none at all
function wrapMarks(run: Run, piece: string): string {
  const [, before, words, after] = piece.match(/^(\s*)([\s\S]*?)(\s*)$/)!;
  let marked = words!;
  if (!marked) return piece;
  if (run.bold) marked = '**' + marked + '**';
  if (run.italic) marked = '*' + marked + '*';
  return before + marked + after;
}

function markedText(runs: Run[]): string {
  // make sure **one**"+"**two** becomes one "**onetwo**", not "**one****two**"
  const merged: Run[] = [];
  for (const run of runs) {
    const last = merged.at(-1);
    if (last && last.bold === run.bold && last.italic === run.italic) last.text += run.text;
    else merged.push({ ...run });
  }
  // (each line of a run on its own: the paragraph is cut at its line
  // breaks later, and an italic poem keeps its italics on every line)
  return merged.map((run) => run.text.split('\n').map((piece) => wrapMarks(run, piece)).join('\n'))
    .join('').replace(/[ \t]*\n[ \t]*/g, '\n').trim();
}

// Word marks headings with a paragraph style such as <w:pStyle w:val="Heading1"/>.
// Any heading style (Heading1..9, Heading 1..9, or bare "Heading") starts a new chapter and
// gives it its title -- regardless of locale, the underlying style id is
// always "Heading*".
const isHeadingStyle = (id: string) => /^heading\s*\d*$/i.test(id);
// Google Docs exports each of a document's tabs under a "Title"-styled
// line, and the book's own title page uses the same style: the first one
// names the book, later ones start chapters (see chapterize)
const isTitleStyle = (id: string) => /^title$/i.test(id);

function docxParagraph(p: string, styles: Map<string, Style>): Para {
  const pageBreak = /<w:br [^>]*w:type="page"/.test(p) || /<w:pageBreakBefore/.test(p);
  const pStyle = (p.match(/<w:pStyle\s+w:val="([^"]*)"/) || [])[1] || '';
  // what the paragraph's style says, before any run has its say
  const base = styles.get(pStyle) || { bold: false, italic: false };
  const name = base.name || '';
  const runs = [...p.matchAll(/<w:r[ >][\s\S]*?<\/w:r>/g)].map((found) => docxRun(found[0], styles, base));
  return {
    text: markedText(runs), pageBreak,
    heading: isHeadingStyle(pStyle) || isHeadingStyle(name),
    title: isTitleStyle(pStyle) || isTitleStyle(name),
  };
}

// a line break inside a Word paragraph (a poem, an address) becomes
// a paragraph of its own: NEO's lines are paragraphs
function cutAtBreaks(p: Para): Para[] {
  if (!p.text.includes('\n')) return [p];
  return p.text.split('\n').map((text, i) => {
    const first = i === 0;
    return { ...p, text: text.trim(), pageBreak: p.pageBreak && first, heading: p.heading && first, title: p.title && first };
  });
}

async function wordParas(bytes: Uint8Array, zip: Unzipper, where: string): Promise<Para[]> {
  const files = await zip.loadAsync(bytes);
  const document = files.file('word/document.xml');
  if (!document) throw new Error('Not a valid .docx: ' + where);
  const xml = await document.async('string');
  const styles = docxStyleFormats((await files.file('word/styles.xml')?.async('string')) ?? '');
  return [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].flatMap((found) => cutAtBreaks(docxParagraph(found[0], styles)));
}

// A text file in whatever it was saved as: UTF-8 (with or without its
// mark), UTF-16 (Notepad's "Unicode"), or, when it isn't valid UTF-8, the
// Windows code page Word's plain-text export uses
function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  } catch {
    // Latin-1 plus the code page's own 0x80-0x9F (curly quotes, dashes, the euro sign).
    // Not TextDecoder('latin1'): a browser and Node do not agree on what that means.
    const cp = '\u20AC\uFFFD\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\uFFFD\u017D\uFFFD' +
      '\uFFFD\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\uFFFD\u017E\u0178';
    const letters: string[] = [];
    for (let i = 0; i < bytes.length; i += 0x8000) letters.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    return letters.join('').replace(/[\u0080-\u009F]/g, (c) => cp[c.charCodeAt(0) - 0x80]!);
  }
}

// Paragraphs are split on blank lines, unless the file barely has any
// and puts each paragraph on a line of its own (Word's "Plain Text",
// Notepad, Scrivener): then every line is a paragraph
function textParas(raw: string, ext: string): Para[] {
  const lines = raw.split(/\r\n|\r|\n/);
  const blanks = lines.filter((l) => !l.trim()).length;
  const filled = lines.length - blanks;
  // (a file hard-wrapped at ~70 columns, Project Gutenberg style, has a
  // blank line between paragraphs: it keeps the blank-line rule)
  const perLine = ext === '.txt' && filled > 3 && blanks <= Math.max(1, filled / 20);
  return (perLine ? lines : raw.split(/(?:\r\n|\r|\n)\s*(?:\r\n|\r|\n)/))
    .map((b) => ({ text: (perLine ? b : b.replace(/\s*(?:\r\n|\r|\n)\s*/g, ' ')).trim(), pageBreak: false }))
    .filter((p) => p.text);
}

// Headings that are only NEO's own numbering, in the languages NEO speaks
const CHAPTER_WORDS = new RegExp('^(' + [
  'chapter', 'prologue', 'epilogue', 'part',                       // en
  'chapitre', 'épilogue', 'partie',                                // fr
  'capítulo', 'capitulo', 'prólogo', 'prologo', 'epílogo', 'epilogo', 'parte', // es, pt, it
  'capitolo',                                                      // it
  'kapitel', 'prolog', 'epilog', 'teil',                           // de
  'hoofdstuk', 'proloog', 'epiloog', 'deel',                       // nl
  'rozdział', 'rozdzial', 'część', 'czesc',                         // pl
  // ro (prolog, epilog above). A bare "Capitol" only before a number:
  // on its own it is an English word, and "Capitol Hill was quiet." is prose
  'capitol(?=\\s+\\d)', 'capitolul', 'partea',
  'глава', 'пролог', 'эпилог', 'часть',                            // ru
  'розділ', 'епілог', 'частина',                                   // uk (глава, пролог above)
  'κεφάλαιο', 'κεφαλαιο', 'πρόλογος', 'προλογος',
  'επίλογος', 'επιλογος', 'μέρος', 'μερος',
  'ραψωδία', 'ραψωδια',                                             // el
  // hu: the number comes first ("3. fejezet", "II. rész")
  'prológus', 'prologus', 'epilógus', 'epilogus',
  '(?:\\d{1,3}|[ivxlc]{1,7})\\.\\s*(?:fejezet|rész|resz)',
  // ko: the number sits inside ("제3장", "제2부", a serial's "제12화"). A bare
  // "3장" only as the whole line: "3장 남았다." is prose
  '프롤로그', '에필로그', '서장', '종장',
  '제\\s*(?:\\d{1,3}|[일이삼사오육칠팔구십백]{1,4})\\s*[장부화]', '\\d{1,3}\\s*[장화]\\s*$',
].join('|') + ')(?![\\p{L}\\d])', 'iu');

// A manuscript's own Prologue / Epilogue headings give those chapters their role
const PROLOGUE_WORDS = /^(prologue|prólogo|prologo|prolog|proloog|prológus|prologus|프롤로그|서장)(?![\p{L}\d])/iu;
const EPILOGUE_WORDS = /^(epilogue|épilogue|epílogo|epilogo|epilog|epiloog|epilógus|epilogus|에필로그|종장)(?![\p{L}\d])/iu;
const SPELLED = /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\.?$/i;
// a line of marks alone is a scene break
const SCENE_BREAK = /^\s*([*#•~⁂\u2014\u2013-]\s*){1,7}$/;

const isNumeralish = (t: string) => /^\d{1,3}\.?$/.test(t) || /^[IVXLC]{1,7}\.?$/.test(t) || SPELLED.test(t);
// a heading set in bold ("**Chapter 1**") is still a heading
const bare = (t: string | undefined) => String(t || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*]+)\*/g, '$1').replace(/\\([\\*_])/g, '$1').trim();
// A markdown heading: one or more "#" then text -- any "size" (depth) counts.
const isMdHeading = (t: string) => /^#{1,6}\s+\S/.test(t);
// A line that only opens with one of the chapter words and reads as a sentence
// ("Part of me wanted to run.", "Часть денег пропала.") is prose: it stays in the text.
const readsAsSentence = (t: string) => /[.!?…][”’"'»)]*$/.test(t) && t.trim().split(/\s+/).length > 2;

// Chapterize: page breaks and heading lines start new chapters. Headings
// include "Chapter N" styles plus bare chapter numbers -- "7", "VII",
// "Seven" -- which get stripped so NEO's own numbering doesn't duplicate them.
function headingRules(paras: Para[]) {
  // Bare numbers only count as chapter markers when there's a ladder of them --
  // a story that merely OPENS with "Seven." keeps its seven.
  const numeralMode = paras.filter((p) => p.text && isNumeralish(bare(p.text))).length >= 2;
  // A heading that is purely NEO's own numbering ("Chapter 2", "Prologue",
  // bare "7") carries no title -- NEO numbers chapters itself.
  const isNumbered = (t: string) => (CHAPTER_WORDS.test(t) && t.length < 60 && !readsAsSentence(t)) || (numeralMode && isNumeralish(t));
  return {
    isHeading: (t: string) => !!t && (isMdHeading(t) || isNumbered(bare(t))),
    // The chapter title that a heading contributes. Markdown hashes and any
    // emphasis markers are stripped, and pure numbering yields no title.
    titleOf(line: string): string {
      const t = bare(isMdHeading(line) ? line.replace(/^#{1,6}\s*/, '').trim() : line)
        .replace(/(^|[^\p{L}\p{N}_])_([^_]+)_(?![\p{L}\p{N}_])/gu, '$1$2');
      return isNumbered(t) ? '' : t;
    },
  };
}
type Rules = ReturnType<typeof headingRules>;

const newChapter = (): ImportedChapter => ({ title: '', paras: [], role: null });

/** A heading line sets up the chapter it opens; the line itself is replaced by NEO's numbering. */
function headChapter(chapter: ImportedChapter, line: string, rules: Rules): void {
  const words = line.replace(/^#{1,6}\s*/, '').trim();
  chapter.role = PROLOGUE_WORDS.test(words) ? 'prologue' : EPILOGUE_WORDS.test(words) ? 'epilogue' : null;
  chapter.title = rules.titleOf(line);
}

// a heading that follows another with no prose between (a Google
// Docs tab named "Chapter 2" holding a "The Long Way Home" heading)
// refines the chapter's title instead of opening an empty chapter
function refineTitle(chapter: ImportedChapter, more: string): void {
  if (more) chapter.title = chapter.title ? `${chapter.title} \u2014 ${more}` : more;
}

function chapterize(paras: Para[], rules: Rules, usePageBreaks: boolean) {
  const chapters: ImportedChapter[] = [];
  let open = newChapter();
  let styledTitle: string | null = null; // a Title-styled first line: the book's name
  let seenProse = false;
  let lastWasHeading = false;
  const close = () => {
    if (open.paras.length) chapters.push(open);
    open = newChapter();
  };
  const heading = (p: Para, brk: boolean) => {
    if (lastWasHeading && !open.paras.length && !brk) { refineTitle(open, rules.titleOf(p.text)); return; }
    close();
    headChapter(open, p.text, rules);
  };
  const prose = (text: string) => {
    if (SCENE_BREAK.test(text)) open.paras.push({ scene: true });
    else if (text) { open.paras.push({ text }); seenProse = true; }
  };
  for (const p of paras) {
    const brk = usePageBreaks && p.pageBreak;
    if (!p.text && !brk && !p.heading && !p.title) continue;
    // a Title line before any prose is the book's title, not a chapter's
    if (p.title && !seenProse && styledTitle === null && p.text) { styledTitle = rules.titleOf(p.text); continue; }
    const isH = !!(p.heading || p.title || rules.isHeading(p.text));
    if (isH) heading(p, brk);
    else {
      if (brk) close();
      prose(p.text);
    }
    lastWasHeading = isH;
  }
  close();
  return { chapters, styledTitle };
}

const countAllWords = (list: ImportedChapter[]) =>
  list.reduce((n, ch) => n + ch.paras.reduce((m, p) => m + (p.text ? p.text.trim().split(/\s+/).length : 0), 0), 0);

// First pass trusts page breaks. Some word processors sprinkle page-break
// formatting on every paragraph, exploding a story into confetti -- if the
// result is absurd (lots of tiny "chapters"), re-run trusting headings only.
function intoChapters(paras: Para[]) {
  const rules = headingRules(paras);
  let cut = chapterize(paras, rules, true);
  if (cut.chapters.length > 6 && countAllWords(cut.chapters) / cut.chapters.length < 250) cut = chapterize(paras, rules, false);
  if (!cut.chapters.length) cut.chapters.push({ title: '', paras: [{ text: '' }], role: null });
  return cut;
}

// letters of any script; NFC because a Mac may hand over the file name
// decomposed while the text inside is composed
const norm = (s: string) => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const PARTICLE = /^(de|da|di|do|dos|das|du|des|del|della|la|le|van|von|der|den|ten|ter|y|e)$/;

// "by Jane Doe" -- or its equivalent in another language. Those words also
// open ordinary sentences ("Par une nuit…", "Von Anfang an"), so outside
// English the rest must look like a name: capitalized words (name
// particles aside), no sentence punctuation.
function bylineOf(s: string): string | null {
  const en = s.match(/^by\s+(.{2,60})$/i);
  if (en) return en[1]!;
  // Romanian "de Ion Creangă" is lowercase on a title page; a capital "De"
  // opens titles ("De Profundis", Dutch "De Eerste Dag") and stays text
  const m = s.match(/^(?:par|por|von|di|door|autor:?|автор:?)\s+(.{2,60})$/iu) || s.match(/^de\s+(.{2,60})$/u);
  if (!m || /[.!?,;…]/.test(m[1]!)) return null;
  const words = m[1]!.trim().split(/\s+/);
  return words.length <= 5 && words.every((w) => /^\p{Lu}/u.test(w) || PARTICLE.test(w)) ? m[1]! : null;
}

const textAt = (chapter: ImportedChapter, i: number) => (chapter.paras[i]?.text || '').trim();

function looksLikeTitle(chapter: ImportedChapter, name: string): boolean {
  const line = textAt(chapter, 0);
  if (!line || line.length >= 90 || /[.!?]$/.test(line)) return false;
  return (norm(line).length > 3 && norm(name).includes(norm(line))) ||
    !!bylineOf(textAt(chapter, 1)) ||
    (line === line.toUpperCase() && /\p{Lu}.*\p{Lu}/u.test(line) && line.length < 60);
}

// Front matter: a short title line and a "by Author" line belong on the
// title page, not in the body. Detect, harvest, and remove them.
function frontMatter(chapters: ImportedChapter[], name: string) {
  let title: string | null = null;
  let author: string | null = null;
  const first = chapters[0]!;
  if (!first.paras.length) return { title, author };
  if (looksLikeTitle(first, name)) {
    title = bare(textAt(first, 0));
    first.paras.shift();
  }
  const by = bylineOf(textAt(first, 0));
  if (by) {
    author = bare(by);
    first.paras.shift();
  }
  if (!first.paras.length) chapters.shift();
  if (!chapters.length) chapters.push({ title: '', paras: [{ text: '' }], role: null });
  return { title, author };
}

// a role only holds in its place: the prologue first, the epilogue last
function settleRoles(chapters: ImportedChapter[]): void {
  chapters.forEach((ch, i) => {
    const misplaced = (ch.role === 'prologue' && i !== 0) || (ch.role === 'epilogue' && i !== chapters.length - 1);
    if (misplaced || chapters.length < 2) ch.role = null;
  });
}

function bookFrom(name: string, paras: Para[]): Imported {
  const { chapters, styledTitle } = intoChapters(paras);
  const front = frontMatter(chapters, name);
  let title = front.title ?? (styledTitle || null);
  settleRoles(chapters);
  if (styledTitle && title === styledTitle) title = bare(title);
  return { name, title, author: front.author, chapters };
}

/** `fileName` has no folders; `where` is what an error calls the file. */
export async function readManuscript(fileName: string, bytes: Uint8Array, zip: Unzipper, where: string = fileName): Promise<Imported> {
  const name = fileName.replace(/\.[^.]+$/, '');
  const dot = fileName.lastIndexOf('.');
  const ext = dot > 0 ? fileName.slice(dot).toLowerCase() : '';
  // a script (Fountain, or Final Draft's XML) is read as it stands; the
  // window sorts it into its elements (spFromFountain, spFromFdx in app/screenplay.js)
  if (ext === '.fountain' || ext === '.fdx') {
    return { name, script: ext === '.fdx' ? 'fdx' : 'fountain', source: new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes).replace(/^\uFEFF/, '') };
  }
  const paras = ext === '.docx' ? await wordParas(bytes, zip, where) : textParas(decodeText(bytes), ext);
  return bookFrom(name, paras);
}
