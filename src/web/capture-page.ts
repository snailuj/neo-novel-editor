// Turns what was typed into the page that is saved: its title, its file name and its HTML.
// `server/paths.ts` decides which names the server takes; the test holds this file to it.
import { clip, fileWords } from '../hoard/pages/file-name.ts';

export interface Capture { title: string; name: string; html: string }

/** `- `, `* `, a bullet, `[ ]` or `[x]` at the start of a line, one after the other or alone. */
const MARKER = /^(?:[-*\u2022](?:\s+|$))?(?:\[([ xX]?)\](?:\s+|$))?/;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const two = (n: number) => String(n).padStart(2, '0');
const isoDay = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

export const escapeText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const linesOf = (text: string) => text.split(/\r\n?|[\n\u2028\u2029]/).map((line) => line.trim());

/** One line of a list: its words without the marker, and whether the marker was a ticked box. */
export function item(line: string): { text: string; on: boolean } {
  const marker = MARKER.exec(line)!;
  return { text: line.slice(marker[0].length).trim(), on: /x/i.test(marker[1] ?? '') };
}

export const itemLine = (text: string, on: boolean) => `<li><input type="checkbox"${on ? ' checked' : ''}> ${escapeText(text)}</li>`;

export interface Reading { title: string; lines: string[]; items: { text: string; on: boolean }[] }

/** How the text would be saved, or null when it holds no words. A list's first line names it when it ends in a colon. */
export function read(text: string, asList: boolean, now: Date): Reading | null {
  const lines = linesOf(text).filter(Boolean);
  if (!asList) return lines.length === 0 ? null : { title: clip(lines[0].replace(/\s+/g, ' ')), lines, items: [] };
  const items = lines.map(item).filter((i) => i.text !== '');
  if (items.length === 0) return null;
  const named = /^(.*?)\s*[:\uff1a]$/.exec(items[0].text);
  if (named) items.shift();
  const day = `List ${WEEKDAYS[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]}`;
  return { title: clip((named?.[1] ?? '').replace(/\s+/g, ' ')) || day, lines: [], items };
}

export function page(title: string, body: string[], now: Date): string {
  return ['<!doctype html>', '<meta charset="utf-8">', `<title>${escapeText(title)}</title>`, `<meta name="created" content="${isoDay(now)}">`, '<body>', ...body, ''].join('\n');
}

/**
 * Tells this capture from every other page, whatever is changed in either. A comment, because the
 * desktop reads each meta tag as a property of the note, and the vault allows only the ones it knows.
 */
export const marker = (id: string) => `<!-- capture ${id} -->`;
export const stamped = (html: string, id: string) => `${html}${marker(id)}\n`;

export const listBody = (items: { text: string; on: boolean }[]) => ['<ul>', ...items.map((i) => itemLine(i.text, i.on)), '</ul>'];

export function compose(text: string, asList: boolean, now: Date): Capture | null {
  const reading = read(text, asList, now);
  if (reading === null) return null;
  const { title, lines, items } = reading;
  const body = asList ? listBody(items) : lines.map((line) => `<p>${escapeText(line)}</p>`);
  return { title, name: fileName(title, now), html: page(title, body, now) };
}

export const fileName = (title: string, now: Date): string =>
  fileWords(title) || `Note ${isoDay(now)} ${two(now.getHours())}.${two(now.getMinutes())}`;

/** The first page of a name has no number; the next is 2. */
export const numbered = (name: string, n: number) => `inbox/${name}${n === 1 ? '' : ` ${n}`}.html`;
