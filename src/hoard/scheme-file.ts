// The library's own scheme file, where it says what its notes may carry: one place for its
// name, which the commit gate judges by, and for a reader that must have an answer.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_SCHEME, schemeFrom, type Scheme } from '../librarian/scheme.ts';

/** From the library's folder. */
export const SCHEME_FILE = '.neo/scheme.json';

/** The library's scheme, or the neutral one where it has none or one that will not load, which `warn` is told of. */
export async function libraryScheme(library: string, warn: (why: string) => void): Promise<Scheme> {
  try {
    return schemeFrom(JSON.parse(await readFile(path.join(library, SCHEME_FILE), 'utf8')), SCHEME_FILE);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') warn(String(err));
    return DEFAULT_SCHEME;
  }
}
