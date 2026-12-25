// Small rules the store's modules share. Pure, so they run anywhere.

/** `hasWords` and `chapterDiverged` are copies of the rule in src/store/fs-store.ts (chapterDiverged). */
export const hasWords = (html: string): boolean => String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').trim() !== '';

/** The server's words are not what the page last knew, not what it is writing, and are words. */
export const chapterDiverged = (current: string, expected: string, html: string): boolean =>
  current !== expected && current !== html && hasWords(current);

/** A time that can be part of a file name. */
export const stamp = (at: number): string => new Date(at).toISOString().replace(/[:.]/g, '-');

export const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
// a byte order mark is kept: what is compared must be what the file holds
export const decode = (bytes: Uint8Array): string => new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);

/** As `newBookId` in src/store/fs-store.ts: a folder name that reads like the title. */
export function newBookId(title: unknown): string {
  const slug = String(title || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
  return 'book-' + (slug ? slug + '-' : '') + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
}

/** In pieces: a large picture handed over whole overflows the stack. */
export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
