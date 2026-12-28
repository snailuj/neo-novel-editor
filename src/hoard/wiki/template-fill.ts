// What a template becomes for one note: its {{date}}, {{time}} and {{title}} filled in, its body and
// properties taken out of the file, and its links led from the note's folder. Pure.
import { decode, escapeAttr, escapeHtml, markup, propertyTags, textOf } from '../../librarian/html-note.ts';
import { movedNote } from '../../librarian/note-address.ts';
import { parseModel } from '../../note-editor/model.ts';
import { titleOf } from '../pages/identity.ts';

const BLANK = /\{\{(date|time|title)(?::([^{}<>]+))?\}\}/g;
// text in [brackets] is kept, and the longer form of a letter is tried first
const LETTERS = /\[([^\]]*)\]|YYYY|YY|MMMM|MMM|MM|M|Do|DD|D|dddd|ddd|HH|H|hh|h|mm|m|ss|A|a/g;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHAPES = { date: 'YYYY-MM-DD', time: 'HH:mm' };

const two = (n: number) => String(n).padStart(2, '0');
const ordinal = (day: number) => `${day}${day % 100 > 10 && day % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][day % 10] ?? 'th'}`;

const WRITTEN: Record<string, (at: Date) => string> = {
  YYYY: (at) => String(at.getFullYear()), YY: (at) => two(at.getFullYear() % 100),
  MMMM: (at) => MONTHS[at.getMonth()]!, MMM: (at) => MONTHS[at.getMonth()]!.slice(0, 3),
  MM: (at) => two(at.getMonth() + 1), M: (at) => String(at.getMonth() + 1),
  Do: (at) => ordinal(at.getDate()), DD: (at) => two(at.getDate()), D: (at) => String(at.getDate()),
  dddd: (at) => DAYS[at.getDay()]!, ddd: (at) => DAYS[at.getDay()]!.slice(0, 3),
  HH: (at) => two(at.getHours()), H: (at) => String(at.getHours()),
  hh: (at) => two(at.getHours() % 12 || 12), h: (at) => String(at.getHours() % 12 || 12),
  mm: (at) => two(at.getMinutes()), m: (at) => String(at.getMinutes()), ss: (at) => two(at.getSeconds()),
  A: (at) => (at.getHours() < 12 ? 'AM' : 'PM'), a: (at) => (at.getHours() < 12 ? 'am' : 'pm'),
};

const shaped = (format: string, at: Date) => format.replace(LETTERS, (letters, kept: string | undefined) => kept ?? WRITTEN[letters]!(at));

const filled = (source: string, now: Date, title: string, escape: (text: string) => string) =>
  source.replace(BLANK, (whole, what: 'date' | 'time' | 'title', format: string | undefined) => {
    if (what === 'title') return format === undefined ? escape(title) : whole;
    return escape(shaped(format === undefined ? SHAPES[what] : decode(format), now));
  });

const inValue = (text: string) => escapeAttr(text).replace(/'/g, '&#39;');
/** An attribute's value as written, its quotes included where it has any. */
const VALUE = /(=\s*)("[^"]*"|'[^']*'|[^\s"'>]+)/g;

/** The same opening tag with its attribute values filled; a bare value that changes gets quotes. */
const filledTag = (tag: string, now: Date, title: string) => tag.replace(VALUE, (whole, sign: string, value: string) => {
  const after = filled(value, now, title, inValue);
  if (after === value) return whole;
  return sign + (/^["']/.test(value) ? after : `"${after}"`);
});

/** HTML with the words filled into its text and attribute values; comments, scripts and styles stay as they are. */
export function fill(html: string, now: Date, title: string): string {
  let out = '';
  let from = 0;
  for (const piece of markup(html)) {
    out += filled(html.slice(from, piece.at), now, title, escapeHtml);
    const bytes = html.slice(piece.at, piece.end);
    out += piece.tag && !piece.closes && !piece.silent ? filledTag(bytes, now, title) : bytes;
    from = piece.end;
  }
  return out + filled(html.slice(from), now, title, escapeHtml);
}

/** The properties that are a file's own, which a template does not hand on. */
const OWN = new Set(['title', 'created', 'modified', 'aliases', 'provenance']);

export interface TemplateProperty { name: string; sub: string; tag: string }
export interface Template { body: string; props: TemplateProperty[] }

const folded = (text: string) => text.replace(/\s+/g, ' ').trim().normalize('NFC');

/** The file less a first heading that only says the template's own name, with the line that heading was on. */
function untitled(html: string, name: string): string {
  const first = parseModel(html).root.children[0];
  if (first?.tag !== 'h1' || folded(textOf(html.slice(first.openTo, first.closeFrom))) !== folded(name)) return html;
  return html.slice(0, first.from) + html.slice(first.to).replace(/^\r?\n/, '');
}

/** The template at `from`, as it goes into the note at `to`. */
export function templateFor(html: string, { from, to, title, now }: { from: string; to: string; title: string; now: Date }): Template {
  const ready = movedNote(fill(untitled(html, titleOf(from)), now, title), from, to);
  const { body } = parseModel(ready);
  return {
    body: ready.slice(body.from, body.to).replace(/^[ \t\r\n\f]+/, '').replace(/(?<![ \t\r\n\f])[ \t\r\n\f]+$/, ''),
    props: [...propertyTags(ready)].filter((p) => !OWN.has(p.name)).map(({ name, sub, at, end }) => ({ name, sub, tag: ready.slice(at, end) })),
  };
}
