// The addresses in an ordinary HTML note: every href, src, srcset and poster of its tags and
// the data of an <object>, changed one at a time. A note's links are relative to its own folder,
// so a page renamed or moved changes the addresses other notes have for it, and a note
// moved to another folder changes its own. The words of a link are the writer's: the one
// change to them is the one rewordLinks' caller asks for. Works on text, as html-note.ts does. Pure.
import { addressStep, decode, escapeAttr, escapeHtml, markup, openTags } from './html-note.ts';

const ATTRIBUTE = /([^\s"'>/=]+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s"'>]+)/g;
const ADDRESSES = new Set(['href', 'src', 'srcset', 'poster']);
/** One part of a srcset: an address, then its descriptor. A comma with no space after it is the address's own. */
const CANDIDATE = /([^\s,](?:\S*[^\s,])?)(\s[^,]*)?/g;
/** An address that does not depend on where the note is: another site, a root path, a place in the note itself. */
const FIXED = /^(?:[a-z][a-z0-9+.-]*:|[/#?]|$)/i;

export interface Readdressed {
  html: string;
  /** How many addresses changed. */
  changed: number;
}

/** The note with each address `fn` answers for replaced; null leaves one as it is written. */
function mapAddresses(html: string, fn: (address: string) => string | null): Readdressed {
  let out = '';
  let from = 0;
  let changed = 0;
  const one = (address: string) => {
    const now = FIXED.test(address) ? null : fn(address);
    if (now === null || now === address) return address;
    changed++;
    return now;
  };
  for (const { at, attrs } of openTags(html)) {
    const object = html.slice(html.lastIndexOf('<', at - 1) + 1, at).toLowerCase() === 'object';
    for (const m of attrs.matchAll(ATTRIBUTE)) {
      const [, name, equals, value] = m as unknown as [string, string, string, string];
      const attribute = name.toLowerCase();
      if (!ADDRESSES.has(attribute) && !(object && attribute === 'data')) continue;
      const quoted = value[0] === '"' || value[0] === "'";
      const was = decode(quoted ? value.slice(1, -1) : value);
      const now = attribute === 'srcset' ? was.replace(CANDIDATE, (_, address: string, rest = '') => one(address) + rest) : one(was);
      if (now === was) continue;
      const start = at + m.index + name.length + equals.length;
      out += html.slice(from, start) + (value[0] === "'" ? `'${escapeAttr(now).replace(/'/g, '&#39;')}'` : `"${escapeAttr(now)}"`);
      from = start + value.length;
    }
  }
  return { html: out + html.slice(from), changed };
}

const undo = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s; // a stray % is the name's own
  }
};

/** An address's file, and the ?query and #fragment after it. */
function parts(address: string): [file: string, tail: string] {
  const end = address.search(/[?#]/);
  return end === -1 ? [address, ''] : [address.slice(0, end), address.slice(end)];
}

const written = (id: string) => id.split('/').map(addressStep);

/** Where an address in the note at `at` leads, as steps from the library, each as it is written; steps that leave the library stay in front as `..`. */
function stepsTo(at: string, file: string): string[] {
  const out = written(at).slice(0, -1);
  for (const step of file.split('/')) {
    if (step === '..' && out.length && out.at(-1) !== '..') out.pop();
    else if (step !== '.' && step !== '') out.push(step);
  }
  return out;
}

/** The way from the note at `at` to a file given by its steps from the library. */
function route(at: string, to: readonly string[]): string {
  const dir = at.split('/').slice(0, -1);
  let same = 0;
  while (same < dir.length && same < to.length - 1 && dir[same] === undo(to[same]!)) same++;
  const way = [...dir.slice(same).map(() => '..'), ...to.slice(same)].join('/');
  // a first step with a colon would read as a scheme
  return /^[^/]*:/.test(way) ? `./${way}` : way;
}

const leads = (at: string, file: string, id: string) => stepsTo(at, file).map(undo).join('/') === id;

/** The note at `at` with every address of the page `from` changed to one of `to`. */
export function readdress(at: string, html: string, from: string, to: string): Readdressed {
  return mapAddresses(html, (address) => {
    const [file, tail] = parts(address);
    return leads(at, file, from) ? route(at, written(to)) + tail : null;
  });
}

/** What a link's words become, or null where they stay. */
export type Reword = (words: string) => string | null;

/** Whether a tag's href, the first one as a browser reads it, leads from the note at `at` to the page `id`. */
function linksTo(at: string, attrs: string, id: string): boolean {
  const value = [...attrs.matchAll(ATTRIBUTE)].find((m) => m[1]!.toLowerCase() === 'href')?.[3];
  if (value === undefined) return false;
  const address = decode(value[0] === '"' || value[0] === "'" ? value.slice(1, -1) : value);
  return !FIXED.test(address) && leads(at, parts(address)[0], id);
}

/**
 * The note at `at` with the words of each <a> that leads to the page `id` put through
 * `reword`. Only words that are one run of text: a tag or a comment among them leaves
 * them, and so does a link in code.
 */
export function rewordLinks(at: string, html: string, id: string, reword: Reword): Readdressed {
  let out = '';
  let from = 0;
  let changed = 0;
  let code = 0;
  /** Where the words of a link to the page begin, while nothing has come after its <a>. */
  let open: number | null = null;
  for (const m of markup(html)) {
    if (open !== null && m.tag === 'a' && m.closes) {
      const now = reword(decode(html.slice(open, m.at)));
      if (now !== null) {
        out += html.slice(from, open) + escapeHtml(now);
        from = m.at;
        changed++;
      }
    }
    if (m.tag === 'code' || m.tag === 'pre') code = Math.max(0, code + (m.closes ? -1 : 1));
    open = m.tag === 'a' && !m.closes && !code && linksTo(at, m.attrs, id) ? m.end : null;
  }
  return { html: out + html.slice(from), changed };
}

const folderOf = (id: string) => id.slice(0, id.lastIndexOf('/') + 1);
const nameOf = (id: string) => id.slice(folderOf(id).length).replace(/\.html$/, '');
const TITLE = /(<title\b[^>]*>)([\s\S]*?)(<\/title\s*>)/i;

/**
 * A note as it is to be once its file has gone from `from` to `to`: its addresses lead
 * where they led, those of itself to where it now is, and its <title>, where that was the
 * file's name, is the new name. Its heading is the writer's words, so it stays. The words of
 * its links to itself go through `reword` while they still have the old address, which tells
 * those not done yet: were they left for a write after, one done again would reword them twice.
 */
export function movedNote(html: string, from: string, to: string, reword: Reword | null = null): string {
  const worded = reword ? rewordLinks(from, html, from, reword).html : html;
  const led = folderOf(from) === folderOf(to) ? readdress(from, worded, from, to).html : mapAddresses(worded, (address) => {
    const [file, tail] = parts(address);
    const steps = stepsTo(from, file);
    if (steps.map(undo).join('/') === from) return route(to, written(to)) + tail;
    return route(to, steps) + (file.endsWith('/') ? '/' : '') + tail;
  }).html;
  return led.replace(TITLE, (whole, open: string, title: string, close: string) => (
    decode(title).trim() === nameOf(from) ? open + escapeHtml(nameOf(to)) + close : whole));
}
