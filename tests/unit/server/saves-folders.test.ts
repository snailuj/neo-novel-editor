// Rule: a merged or repeated save keeps to what the server serves. An id is known only for the
// file it was sent for, a clash writes its cards nowhere a new file may not go, and a card is
// closed over no chapter that is reached by a link. Each refusal has its twin that goes through.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { git, openWithHistory } from './history-support.ts';
import { tempHoard, type Hoard } from './hoard.ts';
import { write } from './vault.ts';

const P = 'lore/q.html';
const MARKS = `.neo/marks/${P}.json`;
const page = (...words: string[]) => `<!doctype html>\n<title>Q</title>\n<body>\n${words.map((w) => `<p>${w}</p>\n`).join('')}</body>\n`;
const WAS = page('one two three four', 'five six seven eight');
const MINE = page('one two PHONE four', 'five six seven eight');

type T = Parameters<typeof tempHoard>[0];
type Lib = Awaited<ReturnType<typeof openWithHistory>>;

/** A clone holding `files`, committed: in its folder `library`, or at its top where that is ''. */
function cloneOf(t: T, library: string, files: Record<string, string>): Hoard {
  const h = tempHoard(t, library);
  for (const [rel, text] of Object.entries(files)) write(path.join(h.repo, library), rel, text);
  git(h.repo, 'add', '-A');
  git(h.repo, 'commit', '-q', '-m', 'seed');
  return h;
}
const serving = (t: T, h: Hoard, folders?: string[]) => openWithHistory(t, h, folders ? { library: '', folders: listFolders(folders) } : {});

const put = (l: Lib, text: string, base: string, id: string) => l.tree.put(P, Buffer.from(text), { ifMatch: base, device: 'phone', saveId: id });
const wordsOf = async (l: Lib, p: string) => (l.tree.version(p) === null ? '' : (await l.tree.read(p)).bytes.toString());

/** Where a save sent again meets the server started anew: what it serves now, and what its own `lore/q.html` holds. */
const RESTARTS: { name: string; from?: string[]; folders: string[]; top: string | null; known: boolean }[] = [
  { name: 'one folder, then a list with another file there', folders: ['lore'], top: page('quite', 'other words'), known: false },
  { name: 'one folder, then a list with no file there', folders: ['lore'], top: null, known: false },
  { name: 'a list, then a longer one', from: ['lore'], folders: ['lore', 'inbox'], top: null, known: true },
];
for (const { name, from, folders, top, known } of RESTARTS) {
  test(`a save sent again after a restart is known only for the file it was sent for: ${name}`, async (t) => {
    const h = cloneOf(t, from ? '' : 'library', { [P]: WAS });
    if (top !== null) write(h.repo, P, top);
    const first = await serving(t, h, from);
    const base = first.tree.version(P)!;
    await put(first, MINE, base, 's1');
    await first.close();
    const next = await serving(t, h, folders);
    const seq = next.tree.currentSeq();
    const again = await put(next, MINE, base, 's1').catch((e: { code: string }) => e.code);
    if (known) {
      assert.deepEqual([typeof again === 'object' && again.version, next.tree.currentSeq()], [next.tree.version(P), seq], 'nothing is written twice');
      return;
    }
    // told that the save is in, a device puts the server's file in place of its own, or deletes it
    const held = `${await wordsOf(next, P)}${await wordsOf(next, MARKS)}`;
    assert.ok(again === 'stale' || held.includes('PHONE'), `the words are refused or here: ${JSON.stringify(again)}`);
  });
}
