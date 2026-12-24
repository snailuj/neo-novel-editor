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
