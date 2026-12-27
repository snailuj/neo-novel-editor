// One served page says how many copies wait in the folder for clashes of files that no device
// gets (settle.ts). Without it nobody would look there: no device is served the folder, and a
// notes app does not show the copies. It gives their number alone, since a name could tell a
// device of a file it is not served.
import type { Git } from './history/runner.ts';
import type { Log } from './log.ts';
import { ASIDE, ASIDE_EXT } from './settle.ts';
import type { Tree } from './tree.ts';

export const NOTICE = 'Conflicts/Copies waiting in the clone.html';

const noticeOf = (count: number) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Copies waiting in the clone</title>
</head>
<body>
<h1>Copies waiting in the clone</h1>
<p>${count === 1 ? '1 copy waits' : `${count} copies wait`} in the folder <code>${ASIDE}</code> at the top of the vault's git clone. Each is GitHub's version of a file that your devices are not served, saved when the server and GitHub had both changed it. The server's version is in the file's own place.</p>
<p>The folder is in every clone of the vault. The names there end in <code>${ASIDE_EXT}</code>, which Obsidian does not show, so open them in a text editor. Do it in a clone other than the server's: take what you want from a copy, delete it, commit and push.</p>
<p>The server keeps the number up to date, and takes this page away when the last copy is gone.</p>
</body>
</html>
`;

/** Whether the server wrote this. A notice that a person has written in is theirs. */
function isOwn(text: string): boolean {
  const count = Number(/<p>(\d+) cop/.exec(text)?.[1]);
  return text.replaceAll('\r\n', '\n') === noticeOf(count);
}

/** Makes the notice say how many copies git tracks, and answers whether it changed. It is not worth stopping a sync for, so what stands in its way is only logged. */
export async function keepNotice({ git, top, tree, log }: { git: Git; top: string; tree: Tree; log: Log }): Promise<boolean> {
  const count = (await git.run(top, ['ls-files', '-z', '--', ASIDE])).stdout.split('\0').filter((name) => name.endsWith(ASIDE_EXT)).length;
  const version = tree.version(NOTICE);
  if (!count && version === null) return false;
  try {
    const now = version === null ? null : (await tree.read(NOTICE)).bytes.toString();
    if (now !== null && (!isOwn(now) || now.replaceAll('\r\n', '\n') === noticeOf(count))) return false;
    if (count) await tree.put(NOTICE, Buffer.from(noticeOf(count)), version === null ? { ifNoneMatch: '*' } : { ifMatch: version });
    else await tree.remove(NOTICE, version!);
    log('info', 'sync.notice: the page that says how many copies wait is up to date', { count });
    return true;
  } catch (err) {
    log('warn', 'sync.notice: the page that says how many copies wait could not be brought up to date', { count, message: err instanceof Error ? err.message : String(err) });
    return false;
  }
}
