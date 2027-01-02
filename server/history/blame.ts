// Who wrote each paragraph of a chapter, from git blame. The chapter driver is passed on
// the command line, with an attributes file that names it, so blame reads the chapter a
// paragraph per line on any machine, set up or not; textconv's cache keeps the second
// blame of a chapter fast.
import { afterConversion, type BlameLine, parseLinePorcelain } from '../../src/librarian/blame-text.ts';
import { parseId } from '../../src/hoard/pages/identity.ts';
import { convertedBy } from './converted.ts';
import type { Git } from './runner.ts';

export type { BlameLine };

export interface BlameOptions {
  librarian: { email: string };
  /** A file holding the chapter attributes line, used as git's attributes file. */
  attributesFile: string;
  textconv: { command: string; env?: Record<string, string> };
  /**
   * The repository's top, where the record of a Markdown conversion is and which its paths
   * start from, as blame's do. Default the library, for one that is a repository of its own.
   */
  top?: string;
}

// textconv's cache is a commit under refs/notes/textconv; it is NEO's, not the writer's,
// and must not fail blame on a machine with no git identity.
const CACHE_IDENTITY = {
  GIT_AUTHOR_NAME: 'NEO', GIT_AUTHOR_EMAIL: 'textconv-cache@neo-hoard.invalid',
  GIT_COMMITTER_NAME: 'NEO', GIT_COMMITTER_EMAIL: 'textconv-cache@neo-hoard.invalid',
};

/** git runs textconv through a shell: quote both paths, and give Windows' forward slashes. */
export function textconvCommand(program: string, script: string, env?: Record<string, string>) {
  const quote = (p: string) => `"${process.platform === 'win32' ? p.replace(/\\/g, '/') : p}"`;
  return { command: `${quote(program)} ${quote(script)}`, env };
}

/** The same rule as main.js's libName: one path segment, never `.` or `..`. */
function oneName(name: unknown, what: string): string {
  if (typeof name !== 'string' || !name || name === '.' || name === '..' || /[\\/\0]/.test(name)) {
    throw new TypeError(`${what} must be one name inside the library`);
  }
  return name;
}

export async function blameChapter(
  git: Git,
  library: string,
  ids: { bookId: unknown; chId: unknown },
  options: BlameOptions,
): Promise<BlameLine[]> {
  return blameFile(git, library, `${oneName(ids.bookId, 'bookId')}/chapters/${oneName(ids.chId, 'chId')}.html`, options);
}

/** A page's blame; its file is the page id itself. Throws PageRefused for an id that is not a safe page id. */
export async function blamePage(git: Git, library: string, page: unknown, options: BlameOptions): Promise<BlameLine[]> {
  parseId(page);
  return blameFile(git, library, page as string, options);
}

/** Empty for a file written since the last commit, which has no history to give. */
async function blameFile(git: Git, library: string, file: string, options: BlameOptions): Promise<BlameLine[]> {
  const { stdout: committed } = await git.run(library, ['ls-tree', '--name-only', 'HEAD', '--', file]);
  if (!committed) return [];
  const { stdout } = await git.run(library, [
    // a name with a letter outside ASCII is given as it is, not in quotes
    '-c', 'core.quotePath=false',
    '-c', `core.attributesFile=${options.attributesFile}`,
    '-c', `diff.neochapter.textconv=${options.textconv.command}`,
    '-c', 'diff.neochapter.cachetextconv=true',
    'blame', '--line-porcelain', '--', file,
  ], { env: { ...CACHE_IDENTITY, ...options.textconv.env } });
  const lines = parseLinePorcelain(stdout, options.librarian.email);
  return afterConversion(lines, await convertedBy(git, options.top ?? library, new Set(lines.map((l) => l.commit))));
}
