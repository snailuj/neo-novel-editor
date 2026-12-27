// Turns what was typed into the page that is saved: its title, its file name and its HTML.
// `server/paths.ts` decides which names the server takes; the test holds this file to it.

export interface Capture { title: string; name: string; html: string }

const LONGEST = 60;
/** `- `, `* `, a bullet, `[ ]` or `[x]` at the start of a line, one after the other or alone. */
const MARKER = /^(?:[-*\u2022](?:\s+|$))?(?:\[([ xX]?)\](?:\s+|$))?/;
/** Characters with no shape, or that turn the text around them. The two joiners stay: they hold emoji and some scripts together. */
const UNSEEN = /[\p{Cc}\p{Cs}]|(?![\u200c\u200d])\p{Cf}/gu;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$/i;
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

/** At most 60 characters, cut between words where there is a space to cut at. */
function clip(text: string): string {
  const characters = [...text];
  if (characters.length <= LONGEST) return text;
  const head = characters.slice(0, LONGEST).join('');
  const space = characters[LONGEST] === ' ' ? head.length : head.lastIndexOf(' ');
  return space > 0 ? head.slice(0, space).trimEnd() : head;
}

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

export function fileName(title: string, now: Date): string {
  const kept = title.normalize('NFC').replace(/\s+/g, ' ').replace(UNSEEN, '').replace(/[\\/:*?"<>|]/g, '')
    .replace(/~+(?=\d)/g, '') // `~1` reads as a Windows short name
    .normalize('NFC').replace(/\s+/g, ' ').replace(/^[. ]+/, '');
  const name = clip(kept).replace(/[. ]+$/, '');
  if (!/[^\s\u200c\u200d]/.test(name)) return `Note ${isoDay(now)} ${two(now.getHours())}.${two(now.getMinutes())}`;
  return WINDOWS_DEVICE.test(name.split('.')[0].trimEnd()) ? `Note ${name}` : name;
}

/** The first page of a name has no number; the next is 2. */
export const numbered = (name: string, n: number) => `inbox/${name}${n === 1 ? '' : ` ${n}`}.html`;
