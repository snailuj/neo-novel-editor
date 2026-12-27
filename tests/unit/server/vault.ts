// A clone laid out as a notes vault, for the tests of a server given a list (--folders):
// served folders and files beside ones it must never touch.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tempHoard, type Hoard } from './hoard.ts';

export const LIST = ['inbox', 'lore', 'projects', 'sources', 'writing', 'INDEX.html'];
export const SERVED: Record<string, string> = {
  'INDEX.html': '<p>index</p>', 'library.json': '{}', 'book-1/book.json': '{"id":"book-1"}', '.neo/pages/lore/b.json': '{}',
  'inbox/a.html': '<p>a</p>', 'lore/b.html': '<p>b</p>',
};
export const UNSERVED: Record<string, string> = {
  '_meta/tool.py': 'print(1)\n', '.claude/x': 'x\n', '_deprecated/old.html': '<p>old</p>', 'secret.txt': 'secret\n',
};

export function write(top: string, rel: string, text: string): void {
  const file = path.join(top, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** The served files alone, below `top`. */
export function seedVault(top: string): void {
  for (const [rel, text] of Object.entries(SERVED)) write(top, rel, text);
}

export function vault(t: Parameters<typeof tempHoard>[0]): Hoard {
  const h = tempHoard(t, '');
  seedVault(h.repo);
  for (const [rel, text] of Object.entries(UNSERVED)) write(h.repo, rel, text);
  return h;
}
