// The name of a note's file, made from words typed for it: a [[link]]'s, a heading's, or the first
// line of a Quick note in the phone's browser (src/web/capture-page.ts). Pure, and one rule for all
// of them, as server/paths.ts holds them all to the same.
import { titleOf, UNLINKABLE, VAULT_TREES, type Tree } from './identity.ts';

const LONGEST = 60;
/** What a disk takes in one name is 255 bytes; this leaves room for a number and .html. */
const ROOM = 240;
/** Characters with no shape, or that turn the text around them. The two joiners stay: they hold emoji and some scripts together. */
const UNSEEN = /[\p{Cc}\p{Cs}]|(?![\u200c\u200d])\p{Cf}/gu;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|conin\$|conout\$|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$/i;
const MEDIA = /\.(?:aac|aiff?|avi|avif|bmp|flac|gif|heic|jpe?g|m4a|m4v|mkv|mov|mp3|mp4|oga|ogg|ogv|opus|pdf|png|svg|tiff?|wav|webm|webp)$/i;

/** The name a link asks for, without a page's extension. */
export const askedName = (name: string): string => name.replace(/\.(?:html|md)$/i, '');

/** Whether a link's name is a picture's, a PDF's, a sound's or a film's, and no note's. */
export const namesFile = (name: string): boolean => MEDIA.test(name);

/** At most 60 characters, cut between words where there is a space to cut at. */
export function clip(text: string): string {
  const characters = [...text];
  if (characters.length <= LONGEST) return text;
  const head = characters.slice(0, LONGEST).join('');
  const space = characters[LONGEST] === ' ' ? head.length : head.lastIndexOf(' ');
  return space > 0 ? head.slice(0, space).trimEnd() : head;
}

/** What of some words a file can be called, or '' when that leaves none. `short` cuts what is too long. */
export function fileWords(words: string, short: (text: string) => string = clip): string {
  const kept = words.normalize('NFC').replace(/\s+/g, ' ').replace(UNSEEN, '').replace(/[\\/:*?"<>|]/g, '')
    .replace(/~+(?=\d)/g, '') // `~1` reads as a Windows short name
    .normalize('NFC').replace(/\s+/g, ' ').replace(/^[. ]+/, '');
  const name = short(kept).replace(/[. ]+$/, '');
  if (!/[^\s\u200c\u200d]/.test(name)) return '';
  return WINDOWS_DEVICE.test(name.split('.')[0]!.trimEnd()) ? `Note ${name}` : name;
}

/** The same for a note that a [[link]] is to reach: without what ends a link's name, and cut only when no disk could hold it. */
export const linkedName = (words: string): string => fileWords(
  words.replace(/\s+/g, ' ').replace(new RegExp(UNLINKABLE, 'gu'), ''),
  (text) => (new TextEncoder().encode(text).length <= ROOM ? text : clip(text)),
);

/** The folder that a note asked for at an address begins in; null where none begun there would answer the address. */
export function folderFor(id: string): string | null {
  const folder = id.slice(0, id.lastIndexOf('/'));
  const steps = folder.split('/');
  return VAULT_TREES.has(steps[0] as Tree) && id.endsWith('.html') && [...steps, titleOf(id)].every((step) => linkedName(step) === step) ? folder : null;
}

const two = (n: number) => String(n).padStart(2, '0');
export const isoDay = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
/** What a note is called when its words name nothing. */
export const datedName = (now: Date): string => `Note ${isoDay(now)} ${two(now.getHours())}.${two(now.getMinutes())}`;
