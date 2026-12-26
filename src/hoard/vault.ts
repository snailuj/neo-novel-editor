// The name words not saved yet are kept under in the window (keptWords, wiki/note-edit.ts), so that those of
// one library's page are never offered in another library that has a page of the same id. This computer's
// alone: it is told from the folder, and nothing is written in the library.
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { writeWhole } from './files.ts';

interface Vaults { last: string; names: Record<string, string> }

/** The library's name, kept in `file`. One opened when the last one's folder has gone is that one, moved. */
export function vaultName(file: string, library: string): string {
  const { last, names }: Vaults = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Vaults : { last: library, names: {} };
  const name = names[library] ?? (existsSync(last) ? undefined : names[last]) ?? randomUUID();
  if (last !== library || names[library] !== name) writeWhole(file, JSON.stringify({ last: library, names: { ...names, [library]: name } }));
  return name;
}
