// What a run writes between a region's markers: the table, byte for byte as the converter
// from Markdown writes one, and the callout under it that says which edits were refused.
// Ported from hoard's tables/render.py. Pure.
import { createHash } from 'node:crypto';
import { decode, escapeAttr, escapeHtml, hrefTo } from '../html-note.ts';
import { WIKILINK } from '../links.ts';
import { PyDate, pyStr } from '../py.ts';

/** How a list is written in one cell; the reading back splits on the same words. */
export const LIST_SEP = ', ';
export const CALLOUT_TITLE = 'Table changes not applied';

/** A property's value as the one line of words a cell shows. */
export function valueText(value: unknown): string {
  return textFor(value).replace(/\s+/g, ' ').trim();
}

function textFor(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return String(value);
  if (value instanceof PyDate) return value.isDate ? value.toString() : value.toString().replace(' ', 'T');
  if (Array.isArray(value)) return value.map(valueText).join(LIST_SEP);
  return pyStr(value);
}

/** Where a cell's links start from, and the page a name in one leads to. */
export interface Linking {
  path: string;
  find(name: string): string | null;
}

export const pageLink = (from: string, to: string, shown: string, anchor = '') => `<a href="${escapeAttr(hrefTo(from, to, anchor))}">${escapeHtml(shown)}</a>`;

/** The words of a cell: a [[link]] to a page is a link by address, one to no page stays typed. */
export function cellHtml(text: string, { path, find }: Linking): string {
  let out = '';
  let from = 0;
  for (const m of text.matchAll(WIKILINK)) {
    const { embed, target, anchor = '', display } = m.groups!;
    const page = embed ? null : find(target!);
    if (page === null) continue;
    const shown = display === undefined ? target! + anchor : display.replace(/^\\?\|/, '');
    out += escapeHtml(text.slice(from, m.index)) + pageLink(path, page, shown, anchor.slice(1));
    from = m.index + m[0].length;
  }
  return out + escapeHtml(text.slice(from));
}

/** A column's heading: its key with spaces for `_` and `-`, the first letter raised. */
export function headerText(key: string): string {
  const text = key.replace(/[_-]/g, ' ');
  return text.slice(0, 1).toUpperCase() + text.slice(1);
}

/** The tags of a region's table around the inner HTML of its cells. No rows, no body. */
export function tableHtml(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const row = (tag: string, cells: readonly string[]) => `<tr>${cells.map((c) => `<${tag}>${c}</${tag}>`).join('')}</tr>`;
  const body = rows.length ? ['<tbody>', ...rows.map((r) => row('td', r)), '</tbody>'] : [];
  return ['<table>', '<thead>', row('th', header), '</thead>', ...body, '</table>'].join('\n');
}

/** The table of a region: headings as words, cells as their inner HTML. */
export const renderTable = (header: readonly string[], rows: readonly (readonly string[])[]) => tableHtml(header.map(escapeHtml), rows);

/** One edit a run would not write, as the callout names it. */
export interface Failure {
  page: string;
  key: string;
  value: string | readonly string[];
  old: string;
  reason: string;
}

const code = (value: string) => `<code>${escapeHtml(value)}</code>`;
/** A message with its `quoted` parts as code. */
const prose = (text: string) => text.split('`').map((part, i) => (i % 2 ? code(part) : escapeHtml(part))).join('');

function failureLine({ page, key, value, old, reason }: Failure): string {
  const typed = typeof value === 'string' ? value : value.join(LIST_SEP);
  return `<p>${code(`[[${page}]]`)} ${code(key)}: your value ${code(typed)} was not written; the vault still holds ${code(old)} (${prose(reason)}). Fix the note and rerun <code>librarian tables</code>, or edit the cell back.</p>`;
}

/** A callout stamped with its own lines, so that a run knows one it wrote though git never held it. */
function sealed(lines: readonly string[]): string {
  const stamp = createHash('sha256').update(lines.join('\n'), 'utf8').digest('hex').slice(0, 8);
  return [`<blockquote data-callout="warning" data-stamp="${stamp}">`, ...lines, '</blockquote>'].join('\n');
}

/** Whether what stands under a table is a callout with every character as a run wrote it. */
export const isAsWritten = (under: string) => under.trim() === sealed(under.trim().split('\n').slice(1, -1));

/** The callout under a table for what was refused; '' for nothing. Display only. */
export function renderCallout(messages: readonly string[], failures: readonly Failure[]): string {
  if (!messages.length && !failures.length) return '';
  return sealed([`<p class="callout-title">${CALLOUT_TITLE}</p>`, ...messages.map((m) => `<p>${prose(m)}</p>`), ...failures.map(failureLine)]);
}

/** How the reason starts for a cell no earlier write could say anything about. */
export const UNATTRIBUTED = 'UNCLASSIFIABLE: no earlier write';

const FAILURE = new RegExp(String.raw`<p><code>\[\[([^\]<]*)\]\]</code> <code>([^<]*)</code>: your value <code>([^<]*)</code> was not written; the vault still holds <code>([^<]*)</code> \((${UNATTRIBUTED})?`, 'g');

/**
 * What a callout recorded of each refused cell: the value left in it, the vault's value, and
 * whether the run that left it had nothing to judge it by. Read only from the block git
 * recovers, never from the live one, which the writer may delete.
 */
export function parseCallout(block: string): { target: string; key: string; value: string; old: string; unattributed: boolean }[] {
  return [...block.matchAll(FAILURE)].map((m) => ({ target: decode(m[1]!), key: decode(m[2]!), value: decode(m[3]!), old: decode(m[4]!), unattributed: m[5] !== undefined }));
}
