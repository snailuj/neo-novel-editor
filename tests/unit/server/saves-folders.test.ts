// Rule: a merged or repeated save keeps to what the server serves. An id is known only for the
// file it was sent for, a clash writes its cards nowhere a new file may not go, and a card is
// closed over no chapter that is reached by a link. Each refusal has its twin that goes through.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { listFolders } from '../../../server/folders.ts';
import { createServer } from '../../../server/http.ts';
import { openOps } from '../../../server/ops.ts';
import type { Mark } from '../../../src/generated/hoard-marks-v1.js';
import { anchorAt } from '../../../src/hoard/marks/anchor.ts';
import { newMark, transition } from '../../../src/hoard/marks/model.ts';
import { git, openWithHistory } from './history-support.ts';
import { captureLog, tempHoard, type Hoard } from './hoard.ts';
import { opDone } from './ops-support.ts';
import { clientFor } from './support.ts';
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

/** Another device's words are in, on the same paragraph, so the next save on `base` clashes. */
async function beforeClash(l: Lib): Promise<string> {
  const base = l.tree.version(P)!;
  await l.tree.put(P, Buffer.from(page('one two LAPTOP four', 'five six seven eight')), { ifMatch: base, device: 'laptop', saveId: 'l1' });
  return base;
}
for (const other of [false, true]) {
  test(`a clash ${other ? 'is refused, with no card or report made, once the clone\'s top holds .neo in another case' : 'makes its card where the clone\'s top holds no other .neo'}`, async (t) => {
    const h = cloneOf(t, '', { [P]: WAS });
    const l = await serving(t, h, ['lore']);
    const base = await beforeClash(l);
    assert.equal(existsSync(path.join(h.repo, '.neo')), false, 'the case is reached: nothing is kept there yet');
    if (other) write(h.repo, '.NEO/theirs.txt', 'theirs\n');
    const out = await put(l, MINE, base, 's1').then(() => 'in', (e: { code: string }) => e.code);
    assert.deepEqual([out, l.tree.version(MARKS) !== null, l.tree.version('.neo/sync-report.json') !== null], other ? ['stale', false, false] : ['in', true, true]);
    assert.ok((await wordsOf(l, P)).includes('LAPTOP'));
  });
}

const CHAPTER = 'book-1/chapters/c1.html';
const SIDE = '.neo/book-1/chapters/c1.json';
const [ASKS, HAS] = [page('Two, mine.'), page('Two.')];
const card: Mark = {
  ...newMark({ id: 'm-card1', kind: 'substitution', anchor: anchorAt(['Two.'], { pIdx: 0, off: 0, len: 0 }), proposed: 'Two, mine.', who: 'author', at: '2026-12-24T00:00:00.000Z' }),
  swap: { page: ['<p>Two.</p>'], card: ['<p>Two, mine.</p>'] },
};
const sidecar = (mark: Mark) => `${JSON.stringify({ version: 1, marks: [mark] })}\n`;

/** A book whose chapter reads as its card asks: as a plain file, or behind a link to a file that is not served. */
async function withChapter(t: T, linked: boolean): Promise<{ h: Hoard; l: Lib }> {
  const h = cloneOf(t, '', { 'book-1/book.json': '{"id":"book-1","chapters":["c1"]}', [CHAPTER]: linked ? HAS : ASKS, [SIDE]: sidecar(card), '_deprecated/hidden/c1.html': ASKS });
  const l = await serving(t, h, ['lore']);
  if (linked) {
    const dir = path.join(h.repo, 'book-1', 'chapters');
    rmSync(dir, { recursive: true });
    symlinkSync(path.join(h.repo, '_deprecated', 'hidden'), dir, 'junction');
    assert.equal(readFileSync(path.join(h.repo, CHAPTER), 'utf8'), ASKS, 'the case is reached: the link leads to the words');
  }
  return { h, l };
}
for (const linked of [false, true]) {
  const what = linked ? 'stays open while its chapter is reached by a link' : 'is closed over a chapter that has its words';
  test(`a card ${what}, sent in the marks file`, async (t) => {
    const { l } = await withChapter(t, linked);
    const closed = transition(card, 'accepted', 'author', '2026-12-25T00:00:00.000Z', 'c1');
    await l.tree.put(SIDE, Buffer.from(sidecar(closed)), { ifMatch: l.tree.version(SIDE)!, device: 'phone', saveId: 's1' });
    assert.equal(JSON.parse(await wordsOf(l, SIDE)).marks[0].state, linked ? 'open' : 'accepted');
  });
  test(`a card ${what}, asked of the librarian`, async (t) => {
    const { h, l } = await withChapter(t, linked);
    const { log } = captureLog();
    const ops = await openOps(l, { log, state: h.state });
    const server = createServer(l.tree, { log, ops, gate: l.history.gate, history: l.history, signIn: 'open-for-tests' });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(async () => { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await ops.close(); });
    const { status, json } = await opDone(clientFor(server, 'phone'), 'marks.state', { bookId: 'book-1', chId: 'c1', markId: 'm-card1', state: 'accepted', on: 'c1' });
    assert.deepEqual([status, json.result?.unread ?? false, json.result?.marks[0].state], [200, linked, linked ? 'open' : 'accepted'], JSON.stringify(json));
  });
}
