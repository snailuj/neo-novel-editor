// How a book's HTML becomes a PDF, apart from whoever draws it: the sizes and margins, Paged.js and
// what is asked of it, the contents' page numbers, and the PDF's exact page size. main.js draws with
// the desktop's own window and server/print with the computer's browser.
import { readFileSync } from 'node:fs';

export type Paper = 'Letter' | 'A4';

/** How Chromium is to print the page; lengths in inches, the margin the same on each side. */
export interface Setup {
  width: number; height: number; margin: number;
  background: boolean;
  /** The page's own @page size is followed. */
  cssSize: boolean;
  /** Tagged for screen readers. */
  tagged: boolean;
  /** Headings become the PDF's bookmarks. */
  outline: boolean;
}

const LETTER = { width: 8.5, height: 11 };
const A4 = { width: 8.27, height: 11.7 };
/** The reading copy: chapter headings become bookmarks, for jumping around in Preview or Acrobat. */
export const readingSetup = (paper: Paper): Setup => ({ ...(paper === 'A4' ? A4 : LETTER), margin: 1, background: false, cssSize: false, tagged: true, outline: true });
// A script prints on US letter whatever the country (the industry's page),
// with the margins laid out in the page itself
export const SCRIPT_SETUP: Setup = { ...LETTER, margin: 0, background: false, cssSize: true, tagged: true, outline: false };
/** A page Paged.js laid out, or one drawn as it stands. The size is given outright, not through CSS:
 * Chromium rounds a CSS page to its pixel grid, and KDP checks a cover's size to the hundredth. */
export const pagedSetup = (width: number, height: number): Setup => ({ width, height, margin: 0, background: true, cssSize: false, tagged: false, outline: false });
export const manuscriptSize = (paper: unknown) => (paper === 'A4' ? { width: 8.2677, height: 11.6929 } : LETTER);

/** Paged.js, which a page needs before LAYOUT. */
export const pagedLibrary = (): string => `window.PagedConfig = { auto: false };\n${readFileSync(new URL('../../print/paged.polyfill.js', import.meta.url), 'utf8')}`;
/**
 * Lays the page out, and is a promise of how many pages that made. Page 1 is the page that holds
 * .pg1, the story's first: each page's number is set on it outright, which Chromium follows where
 * Paged.js's own counter reset doesn't carry past that page.
 */
export const LAYOUT = 'window.PagedPolyfill.preview().then(() => { const pp = [...document.querySelectorAll(".pagedjs_page")]; const s = pp.findIndex((p) => p.querySelector(".pg1:not([data-split-from])")); if (s >= 0) pp.forEach((p, i) => { p.style.counterReset = "page " + (i >= s ? i - s + 1 : 0); p.style.counterIncrement = "none"; }); return pp.length; })';

/**
 * A book's contents page can't know its page numbers until the book has
 * been printed once: this reads where each entry landed from that printing, and
 * is the script that writes the numbers in, for a second printing. Each number has a fixed width
 * on the page, so nothing moves between the two. Null where there is nothing to write.
 */
export function numberContents(html: string, pdf: Buffer): string | null {
  if (!html.includes('class="toc-pg"')) return null;
  const at = pdfAnchorPages(pdf);
  // page 1 is the story's first page; the ones before it aren't counted
  const first = /data-p1="([A-Za-z0-9_-]+)"/.exec(html);
  const skip = first && at[first[1]] ? at[first[1]] - 1 : 0;
  if (!Object.keys(at).length) return null;
  const pages = Object.fromEntries(Object.entries(at).map(([k, n]) => [k, n - skip > 0 ? n - skip : '']));
  return `(() => {
    const pages = ${JSON.stringify(pages)};
    for (const el of document.querySelectorAll('.toc-pg')) el.textContent = pages[el.dataset.for] || '';
  })()`;
}

// The page each link target starts on (1 for the first page), read from a
// PDF Chromium just printed. Skia writes the file's objects as plain text
// (only page contents are compressed) and lists every linked-to anchor in
// the catalog's /Dests, so the cross-reference table leads straight to them.
// Anything laid out otherwise gives {}, and the contents go without numbers.
export function pdfAnchorPages(buf: Buffer): Record<string, number> {
  try {
    const s = buf.toString('latin1');
    const sx = s.lastIndexOf('startxref');
    const xref = parseInt(s.slice(sx + 9, sx + 40).trim(), 10);
    const head = /^xref\s+(\d+)\s+(\d+)\s*?[\r\n]+/.exec(s.slice(xref, xref + 64));
    const root = /\/Root (\d+) 0 R/.exec(s.slice(Math.max(0, sx - 4000), sx));
    if (!head || !root) return {};
    const first = +head[1];
    const count = +head[2];
    const table = xref + head[0].length;
    const obj = (n: number) => {
      if (n - first < 0 || n - first >= count) return '';
      const at = parseInt(s.substr(table + (n - first) * 20, 10), 10);
      return s.slice(at, s.indexOf('endobj', at));
    };
    const catalog = obj(+root[1]);
    const pagesRef = /\/Pages (\d+) 0 R/.exec(catalog);
    const destsRef = /\/Dests (\d+) 0 R/.exec(catalog);
    if (!pagesRef || !destsRef) return {};
    const order: number[] = [];
    const walk = (n: number, depth: number) => {
      const o = obj(n);
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(o);
      if (/\/Type\s*\/Pages\b/.test(o) && kids && depth < 32) {
        for (const k of kids[1].matchAll(/(\d+) 0 R/g)) walk(+k[1], depth + 1);
      } else order.push(n);
    };
    walk(+pagesRef[1], 0);
    const index = new Map(order.map((n, i) => [n, i + 1]));
    const out: Record<string, number> = {};
    for (const m of obj(+destsRef[1]).matchAll(/\/([A-Za-z0-9_.-]+)\s*\[\s*(\d+) 0 R/g)) {
      if (index.has(+m[2])) out[m[1]] = index.get(+m[2])!;
    }
    return out;
  } catch {
    return {};
  }
}

// Chromium rounds a printed page to the nearest hundredth of an inch; KDP
// wants a cover to the thousandth (11.635 in, not 11.64). The page's box is
// written back exact, in the same number of bytes, so the PDF's index of
// where each object starts stays true.
export function exactPageBox(pdf: Buffer, widthIn: number, heightIn: number): Buffer {
  const s = pdf.toString('latin1');
  const fit = (value: number, old: string) => {
    let out = value.toFixed(5).replace(/0+$/, '').replace(/\.$/, '');
    if (out.length > old.length) out = value.toFixed(Math.max(0, old.length - String(Math.floor(value)).length - 1));
    if (out.length > old.length) return old;
    if (out.length < old.length) out = out.includes('.') ? out.padEnd(old.length, '0') : (out + '.').padEnd(old.length, '0');
    return out;
  };
  const fixed = s.replace(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g, (_m, w: string, h: string) => `/MediaBox [0 0 ${fit(widthIn * 72, w)} ${fit(heightIn * 72, h)}]`);
  return Buffer.from(fixed, 'latin1');
}
