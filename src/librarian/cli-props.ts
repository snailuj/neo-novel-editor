// `librarian setkey PATH KEY VALUE`: one property of one HTML note, written over the same
// code the status tables use. `--append` adds a value to a list and keeps the rest.
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { Command, Context } from './command.ts';
import { getLogger } from './log.ts';
import { type WriteOptions, appendProperty, setProperty } from './note-props.ts';
import { type Find, pageFinder } from './relink-html.ts';
import { OutsideVault, inVault, readExact, readVault, writeAtomic } from './vault-fs.ts';

const log = getLogger('librarian.setkey');

/** What a write to the note at `rel` needs to know of the library. */
export function writeOptions({ root, layout, scheme }: Pick<Context, 'root' | 'layout' | 'scheme'>, rel: string, now = new Date()): WriteOptions {
  let finder: Find | null = null;
  return {
    today: now.toISOString().slice(0, 10), vocabulary: scheme.vocabulary, path: rel, topKeysOnly: true,
    find: (name) => {
      if (!finder) {
        const { notes, attachments } = readVault(root, layout);
        finder = pageFinder(notes, attachments, layout);
      }
      const got = finder(name);
      // a link to either would look right, so none is made
      if (got.why === 'contested') log.warning(`${rel}: [[${name}]] names more than one page, so it is written as a name and not a link; to link one, give its folder too, as [[folder/${name}]]`);
      return got.page ?? null;
    },
  };
}

/** The path of a file in the library, from the library's folder; null for one outside it. */
export function within(root: string, file: string): string | null {
  const rel = path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
  return !rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel) ? null : rel;
}

function setkey(context: Context): number {
  const { args, root, print } = context;
  const [given, key, value] = args.positional as [string, string, string];
  const rel = within(root, given);
  if (rel === null || !existsSync(path.join(root, rel))) {
    print(`Not written: ${given} is no file in the library.`);
    return 1;
  }
  try {
    inVault(root, rel);
  } catch (err) {
    if (!(err instanceof OutsideVault)) throw err;
    print(`Not written: ${err.message}.`);
    return 1;
  }
  const write = args.flags.has('--append') ? appendProperty : setProperty;
  const got = write(readExact(path.join(root, rel)), key, value, writeOptions(context, rel));
  if (got.refused !== null) {
    print(got.refused);
    return 1;
  }
  if (got.wrote) writeAtomic(root, rel, got.html);
  else log.info(`${rel}: ${key} holds that value already; nothing written`);
  print(`${rel}: ${key} = ${value}`);
  return 0;
}

export const propertyCommands: Record<string, Command> = {
  setkey: { spec: { positional: ['PATH', 'KEY', 'VALUE'], flags: ['--append'] }, run: setkey },
};
