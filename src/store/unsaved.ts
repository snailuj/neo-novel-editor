import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileDurable } from './durable.ts';
import { libName } from './names.ts';

export type Unsaved = {
  /** Puts the words in a file in the folder and answers its path: the one already made for them, if it is still there, or a new one. `name` is a chapter's id or a list's name; `identity` is what a save of them writes. */
  keep(bookId: string, name: string, html: string, identity?: string): string;
  /** The save landed: a copy made for exactly `identity` goes, as it holds nothing the file lacks. */
  landed(bookId: string, name: string, identity: string): void;
  /** Removes a copy `keep` made in this process; false for any other file, which stays. */
  drop(file: string): boolean;
};

type ListEntry = { id?: unknown; html?: unknown; text?: unknown; chapterLabel?: unknown };

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// what an entry says, whatever else about it changed
const said = (e: ListEntry) => JSON.stringify([e.html, e.text]);

/**
 * A readable page of a list's entries (Darlings, the sticky notes) whose words the list
 * on disk lacks: all of them when `onDisk` is not a list. Null when there are none.
 */
export function listPage(data: unknown, onDisk: unknown): string | null {
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((e): e is ListEntry => !!e && typeof e === 'object') : []);
  const had = new Map(list(onDisk).map((e) => [e.id, said(e)]));
  const blocks = list(data)
    .filter((e) => String(e.html || e.text || '').trim() && had.get(e.id) !== said(e))
    .map((e) => {
      const label = e.chapterLabel ? `<p>${escapeHtml(String(e.chapterLabel))}</p>\n` : '';
      const body = e.html ? String(e.html) : `<p style="white-space: pre-wrap">${escapeHtml(String(e.text))}</p>`;
      return `<div>\n${label}${body}\n</div>`;
    });
  return blocks.length ? `<!DOCTYPE html>\n<meta charset="utf-8">\n${blocks.join('\n<hr>\n')}\n` : null;
}

// Words a window could not confirm as saved when the writer left: the library's Unsaved
// folder (fs-store), or the app's own when the library refuses that too (main.js). Other
// words are a new file, named for its book and chapter or list, so no keep replaces another.
export function createUnsaved(options: { dir: string; log: (source: string, detail: string) => void }): Unsaved {
  const { dir, log } = options;
  const kept = new Map<string, { file: string; sum: string; page: string }[]>();
  const sum = (html: string) => createHash('sha256').update(html).digest('hex');
  return {
    keep(bookId, chapterId, html, identity = html) {
      const key = bookId + '/' + chapterId;
      // (a list's page also depends on what its file held, so the page has to match too)
      const copy = { sum: sum(identity), page: sum(html) };
      const made = (kept.get(key) ?? []).find((c) => c.sum === copy.sum && c.page === copy.page && fs.existsSync(c.file));
      if (made) return made.file;
      const name = `${libName(bookId)}-${libName(chapterId)}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      fs.mkdirSync(dir, { recursive: true });
      let file = path.join(dir, name + '.html');
      for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${name}-${n}.html`);
      writeFileDurable(file, html);
      kept.set(key, [...(kept.get(key) ?? []), { file, ...copy }]);
      log('kept unsaved', `${key} -> ${file}`);
      return file;
    },
    landed(bookId, chapterId, identity) {
      const key = bookId + '/' + chapterId;
      const copies = kept.get(key);
      if (!copies) return;
      const s = sum(identity);
      for (const c of copies.filter((k) => k.sum === s)) {
        try { fs.rmSync(c.file, { force: true }); log('unsaved copy removed, its words saved', c.file); } catch (err) { log('unsaved copy not removed', `${c.file}: ${String(err)}`); }
      }
      const left = copies.filter((k) => k.sum !== s);
      if (left.length) kept.set(key, left);
      else kept.delete(key);
    },
    drop(file) {
      for (const [key, copies] of kept) {
        if (!copies.some((c) => c.file === file)) continue;
        try { fs.rmSync(file, { force: true }); log('unsaved copy removed, a newer one stands for it', file); } catch (err) { log('unsaved copy not removed', `${file}: ${String(err)}`); return false; }
        const left = copies.filter((c) => c.file !== file);
        if (left.length) kept.set(key, left);
        else kept.delete(key);
        return true;
      }
      return !fs.existsSync(file); // already gone, a save of its words having landed
    },
  };
}
