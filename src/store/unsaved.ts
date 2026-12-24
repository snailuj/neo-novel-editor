import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeFileDurable } from './durable.ts';
import { libName } from './names.ts';

export type Unsaved = {
  /** Writes the words to a new file in the folder and answers its path. */
  keep(bookId: string, chapterId: string, html: string): string;
  /** The chapter's save landed with these words: a copy of exactly them goes, as it holds nothing the chapter lacks. */
  landed(bookId: string, chapterId: string, html: string): void;
  /** Removes a copy `keep` made in this process; false for any other file, which stays. */
  drop(file: string): boolean;
};

// Words a window could not confirm as saved when the writer left: the library's Unsaved
// folder (fs-store), or the app's own when the library refuses that too (main.js). A new
// file each time, named for its book and chapter, so no keep replaces another.
export function createUnsaved(options: { dir: string; log: (source: string, detail: string) => void }): Unsaved {
  const { dir, log } = options;
  const kept = new Map<string, { file: string; sum: string }[]>();
  const sum = (html: string) => createHash('sha256').update(html).digest('hex');
  return {
    keep(bookId, chapterId, html) {
      const name = `${libName(bookId)}-${libName(chapterId)}-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      fs.mkdirSync(dir, { recursive: true });
      let file = path.join(dir, name + '.html');
      for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `${name}-${n}.html`);
      writeFileDurable(file, html);
      const key = bookId + '/' + chapterId;
      kept.set(key, [...(kept.get(key) ?? []), { file, sum: sum(html) }]);
      log('kept unsaved', `${key} -> ${file}`);
      return file;
    },
    landed(bookId, chapterId, html) {
      const key = bookId + '/' + chapterId;
      const copies = kept.get(key);
      if (!copies) return;
      const s = sum(html);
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
