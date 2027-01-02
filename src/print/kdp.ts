// The paperback for KDP, apart from whoever draws the pages: the margins, the soft hyphens, the
// passes until the page count settles, and the cover template. main.js draws with the desktop's
// own window and server/print with the computer's browser.
import { createRequire } from 'node:module';

const fromHere = createRequire(import.meta.url);

/** What the window asks for (app/print.js). */
export interface Paperback {
  /** The book, with __NEO_GUTTER__ where the inside margin goes, since that depends on the page count. */
  html: string;
  trim: string; paper: string;
  pagesGuess?: number; title?: string; author?: string; language?: string;
}
export type Say = (text: string, vars?: Record<string, string | number>) => string;
/** Lays a page of HTML out and prints it; `plain` prints it as it stands. */
export type Lay = (html: string, size: { width: number; height: number; plain?: boolean }) => Promise<{ pdf: Buffer; pages: number }>;

// KDP's trim sizes NEO offers (inches), its paper (spine thickness per page),
// and its minimum inside margin by page count. kdp.amazon.com, Oct 2026.
const KDP_TRIMS: Record<string, [number, number]> = { '5x8': [5, 8], '5.25x8': [5.25, 8], '5.5x8.5': [5.5, 8.5], '6x9': [6, 9] };
const KDP_PAPER: Record<string, number> = { white: 0.002252, cream: 0.0025, groundwood: 0.00235 };
const KDP_MAX_PAGES: Record<string, number> = { white: 828, cream: 776, groundwood: 812 };
function kdpGutterMin(pages: number): number {
  return pages <= 150 ? 0.375 : pages <= 300 ? 0.5 : pages <= 500 ? 0.625 : pages <= 700 ? 0.75 : 0.875;
}
// the inside margin NEO sets: KDP's minimum plus a quarter inch, so words
// never run into the fold
export function kdpGutter(pages: number): number { return kdpGutterMin(pages) + 0.25; }

// Soft hyphens where the language allows a break, so a justified line
// hyphenates the same on every computer (Chromium hyphenates by itself only
// on a Mac). Never in a capitalised word (names), never fewer than three
// letters either side, and not in a paragraph's last word.
const SHY = '\u00ad';
const HYPHEN_LANGS: Record<string, string> = { en: 'en-us', 'en-gb': 'en-gb', 'en-au': 'en-gb', fr: 'fr', es: 'es', de: 'de-1996', nl: 'nl', pl: 'pl', pt: 'pt', ro: 'ro', ru: 'ru', el: 'el-monoton', hu: 'hu', it: 'it' };
type Hyphenate = (word: string) => string;
const hyphenators: Record<string, Hyphenate | null> = {};
function hyphenatorFor(lang: string | undefined, failed: (what: string, err: unknown) => void): Hyphenate | null {
  const code = String(lang || 'en').toLowerCase();
  const key = HYPHEN_LANGS[code] || HYPHEN_LANGS[code.split('-')[0]];
  if (!key) return null;
  if (!(key in hyphenators)) {
    try {
      const create = fromHere('../../print/hyphen/hyphen.js');
      hyphenators[key] = create(fromHere('../../print/hyphen/patterns/' + key + '.js'), { hyphenChar: SHY, minWordLength: 6 });
    } catch (err) { failed('hyphen ' + key, err); hyphenators[key] = null; }
  }
  return hyphenators[key];
}
function hyphenateWord(word: string, hy: Hyphenate, nouns: boolean): string {
  // a capital is a name, so the word stays whole; except in German, where
  // every noun has one
  if (!nouns && /^\p{Lu}/u.test(word)) return word;
  const h = hy(word);
  if (h === word) return word;
  let out = '';
  let at = 0; // letters so far
  const letters = word.length;
  for (const ch of h) {
    if (ch === SHY) { if (at >= 3 && letters - at >= 3) out += ch; continue; }
    out += ch;
    at++;
  }
  return out;
}
export function hyphenateHtml(html: string, lang?: string, failed: (what: string, err: unknown) => void = () => {}): string {
  const hy = hyphenatorFor(lang, failed);
  if (!hy) return html;
  const nouns = /^de\b/i.test(String(lang || ''));
  // only the paragraphs the window marked .hy (prose), text between tags only
  return html.replace(/(<p\b[^>]*\bclass="[^"]*\bhy\b[^"]*"[^>]*>)([\s\S]*?)(<\/p>)/g, (_m, open: string, inner: string, close: string) => {
    const parts = inner.split(/(<[^>]+>|&[#\w]+;)/);
    // the last word of the paragraph keeps its hyphens out of the last line
    let lastText = -1;
    parts.forEach((part, i) => { if (i % 2 === 0 && /\p{L}/u.test(part)) lastText = i; });
    return open + parts.map((part, i) => {
      if (i % 2 === 1) return part;
      const words = part.split(/([\p{L}\p{M}]+)/u);
      let lastWord = -1;
      if (i === lastText) words.forEach((w, k) => { if (k % 2 === 1) lastWord = k; });
      return words.map((w, k) => (k % 2 === 1 && k !== lastWord && w.length >= 6 ? hyphenateWord(w, hy, nouns) : w)).join('');
    }).join('') + close;
  });
}

// The cover template: the whole wrap (back, spine, front) at KDP's size for
// this page count, with the bleed, the trim, the spine, the safe areas and
// the barcode's place drawn in, each labelled. A designer works on top of it.
export function kdpCoverHtml({ trim, paper, pages, title, author }: Omit<Paperback, 'html'> & { pages: number }, t: Say): string {
  const [tw, th] = KDP_TRIMS[trim];
  const bleed = 0.125;
  const spine = pages * KDP_PAPER[paper];
  const W = bleed + tw + spine + tw + bleed;
  const H = bleed + th + bleed;
  const inch = (n: number) => n.toFixed(4) + 'in';
  const box = (x: number, y: number, w: number, h: number, cls: string, label = '') => `<div class="${cls}" style="left:${inch(x)};top:${inch(y)};width:${inch(w)};height:${inch(h)}">${label}</div>`;
  const esc = (v?: string) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const fmt = (n: number) => n.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  const mm = (n: number) => (n * 25.4).toFixed(1);
  const backX = bleed;
  const spineX = bleed + tw;
  const frontX = bleed + tw + spine;
  const safe = 0.125;
  const spineText = pages >= 79;
  const paperName = { white: t('white paper'), cream: t('cream paper'), groundwood: t('groundwood paper') }[paper] ?? paper;
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page { size: ${inch(W)} ${inch(H)}; margin: 0; }
html, body { margin: 0; padding: 0; }
body { width: ${inch(W)}; height: ${inch(H)}; position: relative; overflow: hidden; font: 8pt/1.35 -apple-system, "Segoe UI", "Helvetica Neue", Arial, sans-serif; color: #1f4f8a; background: #fff; }
div { position: absolute; box-sizing: border-box; }
.bleed { background: #f6d5d5; }
.trim { border: 1px solid #c0392b; background: #fff; }
.spine { background: #eef3fa; border-left: 1px solid #1f4f8a; border-right: 1px solid #1f4f8a; }
.safe { border: 1px dashed #1f4f8a; }
.spinesafe { border-left: 1px dashed #1f4f8a; border-right: 1px dashed #1f4f8a; }
.barcode { background: #fff7d6; border: 1px solid #b7950b; color: #7d6608; display: flex; align-items: center; justify-content: center; text-align: center; padding: 0.08in; }
.lbl { padding: 0.06in; }
.panel { display: flex; align-items: center; justify-content: center; text-align: center; color: #9fb4cf; font-size: 20pt; letter-spacing: 0.12em; }
.info { color: #1f4f8a; }
.vert { writing-mode: vertical-rl; display: flex; align-items: center; justify-content: center; text-align: center; color: #1f4f8a; font-size: 7pt; }
</style></head><body>
${box(0, 0, W, H, 'bleed')}
${box(bleed, bleed, W - 2 * bleed, H - 2 * bleed, 'trim')}
${box(spineX, bleed, spine, th, 'spine')}
${box(backX + safe, bleed + safe, tw - 2 * safe, th - 2 * safe, 'safe')}
${box(frontX + safe, bleed + safe, tw - 2 * safe, th - 2 * safe, 'safe')}
${spine > 0.125 ? box(spineX + 0.0625, bleed + safe, spine - 0.125, th - 2 * safe, 'spinesafe') : ''}
${box(backX, bleed, tw, th, 'panel', esc(t('BACK COVER')))}
${box(frontX, bleed, tw, th, 'panel', esc(t('FRONT COVER')))}
${box(backX + tw - 0.25 - 2, bleed + th - 0.25 - 1.2, 2, 1.2, 'barcode', esc(t('Barcode area (KDP adds it here)')) + '<br>2 × 1.2 in')}
${box(frontX + safe + 0.05, bleed + safe + 0.05, tw - 2 * safe - 0.1, 1.6, 'lbl info', `<b>${esc(title)}</b>${author ? ' · ' + esc(author) : ''}<br>
${esc(t('Full cover: {w} × {h} in ({wmm} × {hmm} mm), bleed included', { w: fmt(W), h: fmt(H), wmm: mm(W), hmm: mm(H) }))}<br>
${esc(t('Trim: {w} × {h} in · {pages} pages · {paper}', { w: fmt(tw), h: fmt(th), pages, paper: paperName }))}<br>
${esc(t('Spine: {s} in ({smm} mm)', { s: fmt(spine), smm: mm(spine) }))}${spineText ? '' : ' · ' + esc(t('under 79 pages: no text on the spine'))}<br>
<span style="color:#c0392b">${esc(t('Pink: bleed, cut off. Red line: trim.'))}</span> ${esc(t('Dashed: keep text inside.'))}<br>
${esc(t('Use this page as a guide layer and hide it before you export your cover: one PDF, at least 300 DPI.'))}</div>`)}
${spine > 0.3 ? box(spineX, bleed, spine, th, 'vert', esc(t('SPINE'))) : ''}
</body></html>`;
}

/** False for a trim or a paper KDP does not take, whatever asks. */
export const kdpTakes = (trim: unknown, paper: unknown): boolean => typeof trim === 'string' && typeof paper === 'string' && Object.hasOwn(KDP_TRIMS, trim) && Object.hasOwn(KDP_PAPER, paper);

/**
 * The interior: laid out, its page count checked against the margin it was set with, laid out again
 * if it crossed into another of KDP's bands, and evened up to end on a left-hand page.
 */
export async function setInterior({ html, trim, paper, pagesGuess, language }: Paperback, lay: Lay, failed?: (what: string, err: unknown) => void): Promise<{ pdf: Buffer; pages: number }> {
  if (!kdpTakes(trim, paper)) throw new Error('Unknown trim size or paper');
  const [width, height] = KDP_TRIMS[trim];
  const hyphenated = hyphenateHtml(html, language, failed);
  // The margin only ever widens (a wider one than KDP asks is fine, a
  // narrower one is refused), and the blank page goes in or out to even
  // the count, so this settles in a few passes.
  let gutter = kdpGutter(Math.max(24, pagesGuess || 200));
  let pad = false;
  for (let pass = 0; pass < 10; pass++) {
    const page = hyphenated.replace(/__NEO_GUTTER__/g, gutter.toFixed(3) + 'in')
      .replace('</body>', pad ? '<div class="neo-pad"></div></body>' : '</body>');
    const result = await lay(page, { width, height });
    if (kdpGutter(result.pages) > gutter) gutter = kdpGutter(result.pages);
    // an odd count ends on a right-hand page: one blank page in (or out) evens it
    else if (result.pages % 2 === 1) pad = !pad;
    else return result;
  }
  throw new Error('The page count would not settle');
}

/** The cover template for that many pages, printed. */
export async function setCover({ trim, paper, title, author }: Paperback, pages: number, lay: Lay, t: Say): Promise<Buffer> {
  const [width, height] = KDP_TRIMS[trim];
  return (await lay(kdpCoverHtml({ trim, paper, pages, title, author }, t), { width: 0.25 + width * 2 + pages * KDP_PAPER[paper], height: height + 0.25, plain: true })).pdf;
}

/** What the writer is told of it. */
export const interiorFacts = ({ paper }: Paperback, pages: number) => ({
  pages, spine: +(pages * KDP_PAPER[paper]).toFixed(3),
  tooFew: pages < 24, tooMany: pages > KDP_MAX_PAGES[paper],
});
