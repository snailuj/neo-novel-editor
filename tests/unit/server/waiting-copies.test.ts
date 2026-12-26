// Rule Waiting-Copies-Are-Told: while the clone keeps copies in _conflicts/, where no device and no
// notes app shows them, one served page says how many there are and names none; it goes with them.
import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { NOTICE } from '../../../server/waiting-copies.ts';
import { clash, clone, files, head, logged, SECRET, text, type Clone, type Lib } from './clone.ts';
import { git, pushFrom } from './history-support.ts';

const page = async (l: Lib) => (l.tree.version(NOTICE) === null ? null : (await l.tree.read(NOTICE)).bytes.toString());
/** Another clone deletes the copies it has read, all but `keep`. */
function readThem(h: Clone, keep: number): void {
  git(h.other, 'pull', '-q', '--rebase', 'origin', 'main');
  const copies = git(h.other, '-c', 'core.quotePath=false', 'ls-files', '-z', '_conflicts').split('\0').filter((p) => p.endsWith('.clash'));
  pushFrom(h.other, Object.fromEntries(copies.slice(keep).map((p) => [p, null])));
}

for (const mode of ['a list', 'a library folder'] as const) {
  test(`with ${mode}, one page says how many copies wait, without a name or a word of theirs, and goes when the last does`, async (t) => {
    const { h, at, open } = clone(t, mode);
    pushFrom(h.other, { '_conflicts/read me.txt': 'a person put this here' });
    git(h.repo, 'pull', '-q', 'origin', 'main');
    const l = await open();
    assert.equal((await l.sync.runOnce()).state, 'ok');
    assert.equal(await page(l), null, 'the baseline: a file there that is no copy is not counted');
    const { seq } = await l.tree.state();

    clash(h, '_meta/tool.py');
    assert.equal((await l.sync.runOnce()).state, 'ok');
    const one = await page(l);
    assert.match(one!, /<p>1 copy waits in the folder <code>_conflicts<\/code>/);
    assert.doesNotMatch(one!, new RegExp(`tool|_meta|${SECRET}`));
    assert.ok(l.tree.changes(seq, 500).changes.some((c) => c.path === NOTICE), 'devices hear of it in the same cycle');
    assert.equal(git(h.remote, 'show', `main:${at}${NOTICE}`), one, 'and so does GitHub');

    clash(h, '.claude/x');
    assert.equal((await l.sync.runOnce()).state, 'ok');
    assert.match((await page(l))!, /<p>2 copies wait in/);
    const from = head(h.repo);
    assert.equal((await l.sync.runOnce()).state, 'ok');
    assert.equal(head(h.repo), from, 'no commit while the number is the same');

    readThem(h, 1);
    assert.equal((await l.sync.runOnce()).state, 'ok');
    assert.equal(await page(l), one);
    readThem(h, 0);
    assert.equal((await l.sync.runOnce()).state, 'ok');
    assert.deepEqual([await page(l), files(h, `${at}Conflicts`), git(h.repo, 'status', '--porcelain'), head(h.remote, 'main')], [null, [], '', head(h.repo)]);
  });
}

test('a notice that a person wrote in is theirs: it is neither changed nor deleted', async (t) => {
  const { h, open } = clone(t, 'a list');
  const l = await open();
  clash(h, '_meta/tool.py');
  await l.sync.runOnce();
  const mine = (await page(l))!.replace('</body>', '<p>ask about this</p>\n</body>');
  await l.tree.put(NOTICE, Buffer.from(mine), { ifMatch: l.tree.version(NOTICE)!, device: 'phone' });
  clash(h, '.claude/x');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(await page(l), mine);
  readThem(h, 0);
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.equal(await page(l), mine);
});

test('a notice that cannot be written holds nothing up, and nothing is written beyond a link in its folder\'s place', async (t) => {
  const { h, open } = clone(t, 'a list');
  const elsewhere = path.join(h.root, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, path.join(h.repo, 'Conflicts'), 'junction');
  const l = await open();
  clash(h, '_meta/tool.py');
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.match(logged(l, 'sync.notice'), /warn/);
  assert.deepEqual([readdirSync(elsewhere), head(h.remote, 'main')], [[], head(h.repo)]);
  rmSync(path.join(h.repo, 'Conflicts'));
  assert.equal((await l.sync.runOnce()).state, 'ok');
  assert.match(text(h, NOTICE), /1 copy waits/, 'the twin: with the link gone');
});
